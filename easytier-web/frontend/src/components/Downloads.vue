<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { Button, Skeleton, Tag, useToast } from 'primevue';
import Tooltip from 'primevue/tooltip';
import { useI18n } from 'vue-i18n';
import { I18nUtils, QrCodeBox } from 'easytier-frontend-lib';
import Icon from '../assets/easytier.png';
import ApiClient, { type ConsoleInfo, type PublicInfo } from '../modules/api';
import { getApiBase } from '../modules/api-host';
import { copyToClipboard } from '../modules/clipboard';
import {
    browseReleasesUrlFor,
    detectPlatform,
    formatBytes,
    isValidManifest,
    manifestUrlFor,
    normalizeDownloadsBase,
    resolveLinuxInstallScriptUrl,
    resolveReleaseAssetUrl,
    type DetectedPlatform,
    type DownloadPlatform,
    type ReleaseArtifact,
    type ReleaseManifest,
} from '../modules/downloads';
import { enrollUrl, linuxInstallCommand } from '../modules/enroll';
import { useLiveStore } from '../modules/live-store';
import { applyThemeMode, storedThemeMode, type ThemeMode } from '../modules/theme';

const vTooltip = Tooltip;

const props = withDefaults(defineProps<{
    api?: ApiClient;
    publicView?: boolean;
}>(), {
    publicView: false,
});

const { t } = useI18n();
const toast = useToast();
const liveStore = useLiveStore();

// Public /downloads must never trigger a 401 redirect to /auth.
const client = computed(() => props.api ?? new ApiClient(getApiBase()));

const themeMode = ref<ThemeMode>(storedThemeMode());
const themeCycle: Array<{ mode: ThemeMode; icon: string }> = [
    { mode: 'system', icon: 'pi pi-desktop' },
    { mode: 'light', icon: 'pi pi-sun' },
    { mode: 'dark', icon: 'pi pi-moon' },
];
const themeIcon = computed(() => themeCycle.find((entry) => entry.mode === themeMode.value)?.icon ?? 'pi pi-desktop');
const cycleThemeMode = () => {
    const index = themeCycle.findIndex((entry) => entry.mode === themeMode.value);
    const next = themeCycle[(index + 1) % themeCycle.length].mode;
    themeMode.value = next;
    applyThemeMode(next);
};

const loading = ref(true);
const manifest = ref<ReleaseManifest | null>(null);
const manifestFailed = ref(false);
const publicInfo = ref<PublicInfo | null>(null);
const publicConsoleInfo = ref<ConsoleInfo | null>(null);
const loggedIn = ref(false);
const detectedOs = ref<DetectedPlatform>(detectPlatform());

const activeConsoleInfo = computed<ConsoleInfo | null>(() =>
    liveStore?.consoleInfo.value ?? publicConsoleInfo.value,
);

const downloadsBase = computed(() =>
    normalizeDownloadsBase(publicInfo.value?.downloads_base_url ?? liveStore?.publicInfo.value?.downloads_base_url),
);

const browseReleasesUrl = computed(() => browseReleasesUrlFor(downloadsBase.value));

const originUrl = computed(() => (typeof window !== 'undefined' ? window.location.origin : undefined));

const loadCatalog = async () => {
    loading.value = true;
    manifestFailed.value = false;

    try {
        if (liveStore?.publicInfo.value) {
            publicInfo.value = liveStore.publicInfo.value;
        } else {
            try {
                publicInfo.value = await client.value.get_public_info();
            } catch {
                publicInfo.value = null;
            }
        }

        if (props.publicView) {
            const authed = await client.value.check_login_status();
            loggedIn.value = authed;
            if (authed) {
                try {
                    publicConsoleInfo.value = await client.value.get_console_info();
                } catch {
                    publicConsoleInfo.value = null;
                }
            }
        }

        const response = await fetch(manifestUrlFor(downloadsBase.value), { cache: 'no-cache' });
        if (!response.ok) {
            throw new Error(`HTTP ${response.status}`);
        }
        const data = await response.json();
        if (!isValidManifest(data)) {
            throw new Error('Invalid manifest schema');
        }
        manifest.value = data;
    } catch {
        manifest.value = null;
        manifestFailed.value = true;
    } finally {
        loading.value = false;
    }
};

onMounted(() => {
    void loadCatalog();
});

const artifactDownloadUrl = (artifact: ReleaseArtifact, absolute = false): string =>
    resolveReleaseAssetUrl(artifact.path, downloadsBase.value, absolute ? originUrl.value : undefined);

const artifactsByPlatform = (platform: DownloadPlatform): ReleaseArtifact[] => {
    const items = (manifest.value?.artifacts ?? []).filter((item) => item.platform === platform);
    return [...items].sort((a, b) => Number(b.recommended) - Number(a.recommended));
};

const windowsArtifacts = computed(() => artifactsByPlatform('windows'));
const androidArtifacts = computed(() => artifactsByPlatform('android'));
const linuxArtifacts = computed(() => artifactsByPlatform('linux'));

const primaryAndroidArtifact = computed(() => androidArtifacts.value[0] ?? null);
const androidApkQrUrl = computed(() =>
    primaryAndroidArtifact.value ? artifactDownloadUrl(primaryAndroidArtifact.value, true) : '',
);

const recommendedArtifact = computed<ReleaseArtifact | null>(() => {
    if (!manifest.value || detectedOs.value === 'other') return null;
    const platformItems = artifactsByPlatform(detectedOs.value);
    return platformItems.find((item) => item.recommended) ?? platformItems[0] ?? null;
});

const linuxScriptUrl = computed(() =>
    resolveLinuxInstallScriptUrl(manifest.value, downloadsBase.value, originUrl.value),
);

const enrollServerUrl = computed(() =>
    activeConsoleInfo.value ? enrollUrl(activeConsoleInfo.value) : null,
);

const linuxOneLiner = computed(() =>
    linuxInstallCommand(linuxScriptUrl.value, enrollServerUrl.value, manifest.value?.tag || 'latest'),
);

const platformLabel = (platform: DetectedPlatform): string => {
    if (platform === 'windows') return t('web.downloads.platform_windows');
    if (platform === 'android') return t('web.downloads.platform_android');
    if (platform === 'linux') return t('web.downloads.platform_linux');
    return t('web.downloads.all_platforms');
};

const kindLabel = (kind: string): string => {
    if (kind === 'gui') return t('web.downloads.kind_gui');
    if (kind === 'cli') return t('web.downloads.kind_cli');
    if (kind === 'apk') return t('web.downloads.kind_apk');
    return kind.toUpperCase();
};

const formattedBuiltAt = computed(() => {
    const raw = manifest.value?.built_at;
    if (!raw) return '';
    const date = new Date(raw);
    if (Number.isNaN(date.getTime())) return raw;
    return date.toLocaleString();
});

const copyHash = async (artifact: ReleaseArtifact) => {
    const ok = await copyToClipboard(artifact.sha256);
    if (ok) {
        toast.add({ severity: 'success', summary: artifact.filename, detail: t('web.downloads.sha256_copied'), life: 1800 });
    } else {
        toast.add({ severity: 'error', summary: artifact.filename, detail: t('web.network_detail.copy_failed'), life: 3500 });
    }
};

const copyLinuxScript = async () => {
    const ok = await copyToClipboard(linuxOneLiner.value);
    if (ok) {
        toast.add({ severity: 'success', summary: t('web.downloads.linux_script_title'), detail: t('web.downloads.script_copied'), life: 1800 });
    } else {
        toast.add({ severity: 'error', summary: t('web.downloads.linux_script_title'), detail: t('web.network_detail.copy_failed'), life: 3500 });
    }
};
</script>

<template>
    <div :class="publicView ? 'web-console public-downloads-shell' : ''">
        <header v-if="publicView" class="public-topbar">
            <div class="public-topbar-inner">
                <RouterLink :to="loggedIn ? { name: 'dashboard' } : { name: 'login' }" class="public-brand">
                    <img :src="Icon" alt="" />
                    <span>EasyTier<span class="brand-caption">{{ t('web.downloads.title') }}</span></span>
                </RouterLink>
                <div class="flex items-center gap-2">
                    <Button
                        :icon="themeIcon"
                        text
                        severity="secondary"
                        :aria-label="t('web.console.theme_mode')"
                        v-tooltip.bottom="t('web.console.theme_mode')"
                        @click="cycleThemeMode"
                    />
                    <Button
                        icon="pi pi-language"
                        text
                        severity="secondary"
                        :aria-label="t('web.console.language')"
                        v-tooltip.bottom="t('web.console.language')"
                        @click="I18nUtils.toggleLanguage"
                    />
                    <RouterLink :to="loggedIn ? { name: 'dashboard' } : { name: 'login' }" custom v-slot="{ navigate }">
                        <Button
                            :label="loggedIn ? t('web.downloads.back_to_console') : t('web.downloads.back_to_login')"
                            :icon="loggedIn ? 'pi pi-th-large' : 'pi pi-sign-in'"
                            size="small"
                            severity="secondary"
                            outlined
                            @click="navigate"
                        />
                    </RouterLink>
                </div>
            </div>
        </header>

        <div :class="publicView ? 'public-downloads-main' : ''">
            <div class="console-page downloads-page">
                <header class="page-heading downloads-heading">
                    <div>
                        <h1>{{ t('web.downloads.title') }}</h1>
                        <p class="page-description">{{ t('web.downloads.subtitle') }}</p>
                    </div>
                    <div class="flex items-center gap-2 flex-wrap">
                        <Tag v-if="manifest" :value="t('web.downloads.version_label', { version: manifest.version })" severity="success" />
                        <Button
                            icon="pi pi-refresh"
                            :label="t('web.console.refresh')"
                            severity="secondary"
                            outlined
                            size="small"
                            :loading="loading"
                            @click="loadCatalog"
                        />
                    </div>
                </header>

                <!-- Loading skeleton -->
                <template v-if="loading">
                    <section class="console-panel downloads-hero">
                        <div class="flex flex-col gap-3 w-full">
                            <Skeleton width="10rem" height="1.25rem" />
                            <Skeleton width="18rem" height="2rem" />
                            <Skeleton width="60%" height="1rem" />
                            <div class="flex gap-2 mt-2">
                                <Skeleton width="9rem" height="2.4rem" />
                                <Skeleton width="9rem" height="2.4rem" />
                            </div>
                        </div>
                    </section>
                    <div class="downloads-grid">
                        <section v-for="i in 3" :key="i" class="console-panel downloads-card">
                            <Skeleton width="8rem" height="1.5rem" />
                            <Skeleton width="100%" height="1rem" />
                            <Skeleton width="100%" height="3.5rem" />
                        </section>
                    </div>
                </template>

                <!-- Unavailable fallback -->
                <section v-else-if="manifestFailed || !manifest" class="console-panel console-empty-state">
                    <i class="pi pi-cloud-download" aria-hidden="true"></i>
                    <h2>{{ t('web.downloads.manifest_unavailable') }}</h2>
                    <p>{{ t('web.downloads.manifest_unavailable_hint') }}</p>
                    <div class="flex items-center justify-center gap-3 mt-2 flex-wrap">
                        <Button :label="t('web.console.retry')" icon="pi pi-refresh" @click="loadCatalog" />
                        <a
                            :href="browseReleasesUrl"
                            target="_blank"
                            rel="noopener noreferrer"
                            class="p-button p-component p-button-secondary p-button-outlined"
                        >
                            <i class="pi pi-folder-open" aria-hidden="true"></i>
                            <span class="p-button-label">{{ t('web.downloads.browse_releases') }}</span>
                        </a>
                    </div>
                </section>

                <!-- Loaded catalog -->
                <template v-else>
                    <!-- Recommended hero when client OS matches a published artifact -->
                    <section v-if="recommendedArtifact" class="console-panel downloads-hero">
                        <div class="downloads-hero-copy">
                            <div class="downloads-hero-badges">
                                <Tag :value="t('web.downloads.recommended_badge')" severity="success" />
                                <span class="downloads-os-pill">
                                    {{ t('web.downloads.detected_os', { os: platformLabel(detectedOs) }) }}
                                </span>
                            </div>
                            <h2 class="downloads-hero-title">
                                {{ platformLabel(detectedOs) }} · {{ kindLabel(recommendedArtifact.kind) }}
                            </h2>
                            <div class="downloads-hero-meta mono-value">
                                <span>{{ recommendedArtifact.filename }}</span>
                                <span>{{ recommendedArtifact.arch }}</span>
                                <span>{{ formatBytes(recommendedArtifact.size) }}</span>
                            </div>
                            <div class="downloads-hero-actions">
                                <a
                                    :href="artifactDownloadUrl(recommendedArtifact)"
                                    download
                                    class="p-button p-component downloads-primary-cta"
                                >
                                    <i class="pi pi-download" aria-hidden="true"></i>
                                    <span class="p-button-label">
                                        {{ recommendedArtifact.kind === 'apk' ? t('web.downloads.download_apk') : t('web.downloads.download_now') }}
                                    </span>
                                </a>
                                <Button
                                    icon="pi pi-copy"
                                    :label="t('web.downloads.copy_sha256')"
                                    severity="secondary"
                                    outlined
                                    @click="copyHash(recommendedArtifact)"
                                />
                            </div>
                            <div v-if="detectedOs === 'linux'" class="downloads-linux-hero-cmd">
                                <div class="enroll-field-label">
                                    {{ t('web.downloads.linux_script_title') }}
                                    <span class="muted font-normal">
                                        · {{ enrollServerUrl ? t('web.downloads.linux_script_prefilled') : t('web.downloads.linux_script_generic') }}
                                    </span>
                                </div>
                                <div class="enroll-code-row">
                                    <code class="mono-value enroll-code">{{ linuxOneLiner }}</code>
                                    <Button
                                        icon="pi pi-copy"
                                        severity="secondary"
                                        outlined
                                        size="small"
                                        :aria-label="t('web.downloads.copy_script')"
                                        @click="copyLinuxScript"
                                    />
                                </div>
                            </div>
                        </div>
                        <div v-if="detectedOs === 'android' && androidApkQrUrl" class="downloads-hero-qr">
                            <QrCodeBox
                                :value="androidApkQrUrl"
                                :size="148"
                                :alt="t('web.downloads.apk_qr_alt')"
                            />
                        </div>
                    </section>

                    <!-- Platform cards -->
                    <div class="downloads-grid">
                        <!-- Windows -->
                        <section class="console-panel downloads-card">
                            <header class="downloads-card-header">
                                <div class="downloads-card-icon"><i class="pi pi-microsoft" aria-hidden="true"></i></div>
                                <div>
                                    <h2>{{ t('web.downloads.platform_windows') }}</h2>
                                    <p>{{ t('web.downloads.platform_windows_desc') }}</p>
                                </div>
                            </header>
                            <div class="downloads-artifact-list">
                                <article v-for="item in windowsArtifacts" :key="item.id" class="downloads-artifact-item">
                                    <div class="downloads-artifact-top">
                                        <div class="flex items-center gap-2 flex-wrap">
                                            <strong>{{ kindLabel(item.kind) }}</strong>
                                            <Tag v-if="item.recommended" :value="t('web.downloads.recommended_tag')" severity="success" />
                                        </div>
                                        <span class="mono-value text-xs muted">{{ item.arch }} · {{ formatBytes(item.size) }}</span>
                                    </div>
                                    <div class="mono-value text-xs muted break-all">{{ item.filename }}</div>
                                    <div class="downloads-artifact-actions">
                                        <a
                                            :href="artifactDownloadUrl(item)"
                                            download
                                            class="p-button p-component p-button-sm"
                                            :class="item.recommended ? '' : 'p-button-secondary p-button-outlined'"
                                        >
                                            <i class="pi pi-download" aria-hidden="true"></i>
                                            <span class="p-button-label">{{ t('web.downloads.download_now') }}</span>
                                        </a>
                                        <Button
                                            icon="pi pi-copy"
                                            :label="t('web.downloads.copy_sha256')"
                                            size="small"
                                            text
                                            severity="secondary"
                                            @click="copyHash(item)"
                                        />
                                    </div>
                                </article>
                            </div>
                        </section>

                        <!-- Android -->
                        <section class="console-panel downloads-card">
                            <header class="downloads-card-header">
                                <div class="downloads-card-icon"><i class="pi pi-android" aria-hidden="true"></i></div>
                                <div>
                                    <h2>{{ t('web.downloads.platform_android') }}</h2>
                                    <p>{{ t('web.downloads.platform_android_desc') }}</p>
                                </div>
                            </header>
                            <div class="downloads-artifact-list">
                                <article v-for="item in androidArtifacts" :key="item.id" class="downloads-artifact-item">
                                    <div class="downloads-artifact-top">
                                        <div class="flex items-center gap-2 flex-wrap">
                                            <strong>{{ kindLabel(item.kind) }}</strong>
                                            <Tag v-if="item.recommended" :value="t('web.downloads.recommended_tag')" severity="success" />
                                        </div>
                                        <span class="mono-value text-xs muted">{{ item.arch }} · {{ formatBytes(item.size) }}</span>
                                    </div>
                                    <div class="mono-value text-xs muted break-all">{{ item.filename }}</div>
                                    <div class="downloads-artifact-actions">
                                        <a
                                            :href="artifactDownloadUrl(item)"
                                            download
                                            class="p-button p-component p-button-sm"
                                        >
                                            <i class="pi pi-download" aria-hidden="true"></i>
                                            <span class="p-button-label">{{ t('web.downloads.download_apk') }}</span>
                                        </a>
                                        <Button
                                            icon="pi pi-copy"
                                            :label="t('web.downloads.copy_sha256')"
                                            size="small"
                                            text
                                            severity="secondary"
                                            @click="copyHash(item)"
                                        />
                                    </div>
                                </article>
                                <div v-if="androidApkQrUrl" class="downloads-apk-qr">
                                    <QrCodeBox
                                        :value="androidApkQrUrl"
                                        :size="136"
                                        :alt="t('web.downloads.apk_qr_alt')"
                                    />
                                    <div class="downloads-apk-qr-text">
                                        <strong>{{ t('web.downloads.scan_apk_title') }}</strong>
                                        <span>{{ t('web.downloads.scan_apk_hint') }}</span>
                                    </div>
                                </div>
                            </div>
                        </section>

                        <!-- Linux -->
                        <section class="console-panel downloads-card">
                            <header class="downloads-card-header">
                                <div class="downloads-card-icon"><i class="pi pi-code" aria-hidden="true"></i></div>
                                <div>
                                    <h2>{{ t('web.downloads.platform_linux') }}</h2>
                                    <p>{{ t('web.downloads.platform_linux_desc') }}</p>
                                </div>
                            </header>
                            <div class="downloads-artifact-list">
                                <div class="downloads-script-box">
                                    <div class="downloads-script-header">
                                        <strong>{{ t('web.downloads.linux_script_title') }}</strong>
                                        <span class="text-xs muted">
                                            {{ enrollServerUrl ? t('web.downloads.linux_script_prefilled') : t('web.downloads.linux_script_generic') }}
                                        </span>
                                    </div>
                                    <div class="enroll-code-row">
                                        <code class="mono-value enroll-code">{{ linuxOneLiner }}</code>
                                        <Button
                                            icon="pi pi-copy"
                                            severity="secondary"
                                            outlined
                                            size="small"
                                            :aria-label="t('web.downloads.copy_script')"
                                            @click="copyLinuxScript"
                                        />
                                    </div>
                                </div>

                                <article v-for="item in linuxArtifacts" :key="item.id" class="downloads-artifact-item">
                                    <div class="downloads-artifact-top">
                                        <div class="flex items-center gap-2 flex-wrap">
                                            <strong>{{ kindLabel(item.kind) }}</strong>
                                            <Tag v-if="item.recommended" :value="t('web.downloads.recommended_tag')" severity="success" />
                                        </div>
                                        <span class="mono-value text-xs muted">{{ item.arch }} · {{ formatBytes(item.size) }}</span>
                                    </div>
                                    <div class="mono-value text-xs muted break-all">{{ item.filename }}</div>
                                    <div class="downloads-artifact-actions">
                                        <a
                                            :href="artifactDownloadUrl(item)"
                                            download
                                            class="p-button p-component p-button-sm p-button-secondary p-button-outlined"
                                        >
                                            <i class="pi pi-download" aria-hidden="true"></i>
                                            <span class="p-button-label">{{ t('web.downloads.download_now') }}</span>
                                        </a>
                                        <Button
                                            icon="pi pi-copy"
                                            :label="t('web.downloads.copy_sha256')"
                                            size="small"
                                            text
                                            severity="secondary"
                                            @click="copyHash(item)"
                                        />
                                    </div>
                                </article>
                            </div>
                        </section>
                    </div>

                    <p v-if="formattedBuiltAt" class="page-footnote">
                        <i class="pi pi-info-circle" aria-hidden="true"></i>
                        {{ t('web.downloads.version_label', { version: manifest.version }) }} · {{ t('web.downloads.built_at', { time: formattedBuiltAt }) }}
                    </p>
                </template>
            </div>
        </div>
    </div>
</template>
