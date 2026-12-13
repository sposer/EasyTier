<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { Button, Dialog, Message, Select, Tag } from 'primevue';
import { useI18n } from 'vue-i18n';
import type { CreateShareRequest, ShareSummary } from '../modules/api';
import {
    MAX_INLINE_CONFIG_QR_LENGTH,
    buildInlineConfigQrUri,
    buildShareImportQrUri,
    buildShareRedeemUrl,
    shellQuote,
} from '../modules/shareUri';
import QrCodeBox from './QrCodeBox.vue';

const props = withDefaults(defineProps<{
    tomlConfig: string;
    name?: string;
    createShare?: (req: CreateShareRequest) => Promise<ShareSummary>;
    revokeShare?: (code: string) => Promise<void>;
    shareBaseUrl?: string;
    linuxInstallScriptUrl?: string;
}>(), {
    linuxInstallScriptUrl: '',
    name: '',
    shareBaseUrl: '',
});

const visible = defineModel<boolean>('visible', { default: false });

const { t } = useI18n();

const ttlOptions = computed(() => [
    { label: t('share_qr_ttl_5m'), value: 300 },
    { label: t('share_qr_ttl_10m'), value: 600 },
    { label: t('share_qr_ttl_1h'), value: 3600 },
    { label: t('share_qr_ttl_24h'), value: 86400 },
]);

const maxUsesOptions = computed(() => [
    { label: t('share_qr_uses_count', { count: 1 }), value: 1 },
    { label: t('share_qr_uses_count', { count: 5 }), value: 5 },
    { label: t('share_qr_uses_count', { count: 10 }), value: 10 },
    { label: t('share_qr_uses_count', { count: 20 }), value: 20 },
]);

const ttlSeconds = ref(600);
const maxUses = ref(5);
const share = ref<ShareSummary | null>(null);
const creating = ref(false);
const revoking = ref(false);
const revoked = ref(false);
const errorMessage = ref('');
const copied = ref('');
const useOfflineFallback = ref(false);
const qrZoomVisible = ref(false);
let requestSeq = 0;

const supportsServerShare = computed(() => typeof props.createShare === 'function');
const isServerMode = computed(() => supportsServerShare.value && !useOfflineFallback.value);

const inlineUri = computed(() => props.tomlConfig ? buildInlineConfigQrUri(props.tomlConfig) : '');
const inlineTooLarge = computed(() => inlineUri.value.length > MAX_INLINE_CONFIG_QR_LENGTH);

const redeemUrl = computed(() => isServerMode.value && share.value
    ? buildShareRedeemUrl(props.shareBaseUrl, share.value.code) : '');
const linuxJoinCommand = computed(() => {
    const scriptUrl = props.linuxInstallScriptUrl.trim();
    if (creating.value || !redeemUrl.value || !scriptUrl) return '';
    return `curl -fsSL ${shellQuote(scriptUrl)} | sudo bash -s -- --version latest --share ${shellQuote(redeemUrl.value)}`;
});

const activeQrUri = computed(() => {
    if (isServerMode.value) {
        return redeemUrl.value ? buildShareImportQrUri(redeemUrl.value) : '';
    }
    if (!props.tomlConfig || inlineTooLarge.value) return '';
    return inlineUri.value;
});

// decision: scale QR size up and lower error correction to L for long inline URIs; not fixed 216px ECL M because dense offline configs drop below 2px per module and fail phone scanning in dark mode.
const qrErrorCorrectionLevel = computed<'L' | 'M'>(() => (
    activeQrUri.value.length > 260 ? 'L' : 'M'
));

const qrDisplaySize = computed(() => {
    const length = activeQrUri.value.length;
    if (length > 700) return 336;
    if (length > 260) return 296;
    return 256;
});

const formattedExpiry = computed(() => {
    if (!share.value?.expires_at) return '';
    const date = new Date(share.value.expires_at);
    if (Number.isNaN(date.getTime())) return share.value.expires_at;
    return date.toLocaleString();
});

async function generateServerShare() {
    if (!props.createShare || !props.tomlConfig.trim()) return;
    const seq = ++requestSeq;
    creating.value = true;
    errorMessage.value = '';
    revoked.value = false;
    copied.value = '';
    try {
        const previousCode = share.value?.code;
        const created = await props.createShare({
            kind: 'config',
            name: props.name?.trim() || undefined,
            toml_config: props.tomlConfig,
            ttl_seconds: ttlSeconds.value,
            max_uses: maxUses.value,
        });
        if (seq !== requestSeq) return;
        share.value = created;
        if (previousCode && previousCode !== created.code && props.revokeShare) {
            props.revokeShare(previousCode).catch(() => {});
        }
    } catch (err: any) {
        if (seq !== requestSeq) return;
        errorMessage.value = err?.response?.data?.message ?? err?.message ?? String(err);
    } finally {
        if (seq === requestSeq) creating.value = false;
    }
}

async function handleRevoke() {
    if (!share.value || !props.revokeShare) return;
    revoking.value = true;
    errorMessage.value = '';
    try {
        await props.revokeShare(share.value.code);
        share.value = null;
        revoked.value = true;
        copied.value = '';
        qrZoomVisible.value = false;
    } catch (err: any) {
        errorMessage.value = err?.response?.data?.message ?? err?.message ?? String(err);
    } finally {
        revoking.value = false;
    }
}

function switchToOfflineMode() {
    useOfflineFallback.value = true;
    errorMessage.value = '';
    copied.value = '';
}

function switchToServerMode() {
    useOfflineFallback.value = false;
    errorMessage.value = '';
    copied.value = '';
    if (!share.value) {
        void generateServerShare();
    }
}

async function copyText(uri: string) {
    if (!uri) return;
    let ok = false;
    if (navigator.clipboard?.writeText) {
        try {
            await navigator.clipboard.writeText(uri);
            ok = true;
        } catch {
            // Fall through to legacy textarea copy.
        }
    }
    if (!ok) {
        const textarea = document.createElement('textarea');
        textarea.value = uri;
        textarea.setAttribute('readonly', '');
        textarea.style.position = 'fixed';
        textarea.style.opacity = '0';
        document.body.appendChild(textarea);
        textarea.select();
        try {
            ok = document.execCommand('copy');
        } catch {
            ok = false;
        }
        textarea.remove();
    }
    if (ok) {
        copied.value = uri;
    } else {
        errorMessage.value = t('share_qr_copy_failed');
    }
}

watch(visible, (open) => {
    if (open) {
        share.value = null;
        revoked.value = false;
        errorMessage.value = '';
        copied.value = '';
        qrZoomVisible.value = false;
        useOfflineFallback.value = !supportsServerShare.value;
        if (supportsServerShare.value && props.tomlConfig.trim()) {
            void generateServerShare();
        }
    } else {
        requestSeq++;
        qrZoomVisible.value = false;
    }
});

watch(() => props.tomlConfig, (next) => {
    if (visible.value && supportsServerShare.value && !useOfflineFallback.value && next.trim() && !share.value && !creating.value) {
        void generateServerShare();
    }
});
</script>

<template>
    <Dialog
        v-model:visible="visible"
        modal
        :header="name ? `${t('share_qr_title')} · ${name}` : t('share_qr_title')"
        :style="{ width: 'min(520px, 94vw)' }"
        class="share-config-dialog"
    >
        <div class="share-dialog-body">
            <p class="share-dialog-lead">
                {{ isServerMode ? t('share_qr_server_hint') : t('share_qr_offline_hint') }}
            </p>

            <div v-if="isServerMode" class="share-controls-row">
                <div class="share-control">
                    <label for="share-ttl">{{ t('share_qr_ttl') }}</label>
                    <Select
                        id="share-ttl"
                        v-model="ttlSeconds"
                        :options="ttlOptions"
                        optionLabel="label"
                        optionValue="value"
                        :disabled="creating"
                    />
                </div>
                <div class="share-control">
                    <label for="share-max-uses">{{ t('share_qr_max_uses') }}</label>
                    <Select
                        id="share-max-uses"
                        v-model="maxUses"
                        :options="maxUsesOptions"
                        optionLabel="label"
                        optionValue="value"
                        :disabled="creating"
                    />
                </div>
                <Button
                    :label="t('share_qr_regenerate')"
                    icon="pi pi-refresh"
                    severity="secondary"
                    outlined
                    :loading="creating"
                    :disabled="!tomlConfig.trim()"
                    @click="generateServerShare"
                />
            </div>

            <Message v-if="errorMessage" severity="error" :closable="false">
                <div class="share-error-box">
                    <span>{{ errorMessage }}</span>
                    <Button
                        v-if="isServerMode && !inlineTooLarge && tomlConfig.trim()"
                        :label="t('share_qr_use_offline')"
                        size="small"
                        text
                        @click="switchToOfflineMode"
                    />
                </div>
            </Message>

            <Message v-if="revoked" severity="info" :closable="false">
                {{ t('share_qr_revoked') }}
            </Message>

            <Message v-if="!isServerMode && inlineTooLarge" severity="warn" :closable="false">
                {{ t('share_qr_too_large') }}
            </Message>

            <div v-if="!revoked && (creating || activeQrUri)" class="share-qr-stage">
                <QrCodeBox
                    :value="activeQrUri"
                    :loading="creating"
                    :size="qrDisplaySize"
                    :margin="4"
                    :error-correction-level="qrErrorCorrectionLevel"
                    :alt="t('share_qr_alt')"
                />

                <div v-if="(activeQrUri && !creating) || (isServerMode && share)" class="share-meta-row">
                    <Tag v-if="isServerMode && share" severity="secondary" :value="t('share_qr_expires', { time: formattedExpiry })" />
                    <Tag v-if="isServerMode && share" severity="info" :value="t('share_qr_remaining', { remaining: share.remaining_uses, max: share.max_uses })" />
                    <Button
                        v-if="activeQrUri && !creating"
                        :label="t('share_qr_enlarge')"
                        icon="pi pi-search-plus"
                        severity="secondary"
                        text
                        size="small"
                        @click="qrZoomVisible = true"
                    />
                </div>
            </div>

            <div v-if="activeQrUri && !creating" class="share-uri-box">
                <code class="share-uri-code">{{ activeQrUri }}</code>
                <Button
                    :icon="copied === activeQrUri ? 'pi pi-check' : 'pi pi-copy'"
                    :label="copied === activeQrUri ? t('config_copied') : t('share_qr_copy_link')"
                    severity="secondary"
                    outlined
                    size="small"
                    class="share-copy-btn"
                    @click="copyText(activeQrUri)"
                />
            </div>

            <section v-if="linuxJoinCommand" class="share-command-section">
                <h3 class="share-section-title">{{ t('share_linux_join') }}</h3>
                <div class="share-uri-box">
                    <code class="share-uri-code linux-command">{{ linuxJoinCommand }}</code>
                    <Button
                        :icon="copied === linuxJoinCommand ? 'pi pi-check' : 'pi pi-copy'"
                        :label="copied === linuxJoinCommand ? t('config_copied') : t('share_copy_command')"
                        severity="secondary"
                        outlined
                        size="small"
                        class="share-copy-btn"
                        @click="copyText(linuxJoinCommand)"
                    />
                </div>
            </section>

            <div v-if="supportsServerShare && useOfflineFallback" class="share-mode-switch">
                <Button
                    :label="t('share_qr_use_server')"
                    icon="pi pi-cloud"
                    text
                    size="small"
                    @click="switchToServerMode"
                />
            </div>
        </div>

        <template #footer>
            <div class="share-dialog-footer">
                <Button
                    v-if="isServerMode && share && revokeShare"
                    :label="t('share_qr_revoke')"
                    icon="pi pi-ban"
                    severity="danger"
                    outlined
                    :loading="revoking"
                    @click="handleRevoke"
                />
                <span class="share-footer-spacer"></span>
                <Button
                    :label="t('web.common.cancel')"
                    severity="secondary"
                    text
                    @click="visible = false"
                />
            </div>
        </template>
    </Dialog>

    <Dialog
        v-if="qrZoomVisible && activeQrUri && !revoked"
        v-model:visible="qrZoomVisible"
        modal
        dismissableMask
        :header="t('share_qr_zoom_title')"
        :style="{ width: 'min(520px, 96vw)' }"
        class="share-qr-zoom-dialog"
    >
        <div class="share-qr-zoom-body">
            <QrCodeBox
                :value="activeQrUri"
                :size="440"
                :margin="4"
                :error-correction-level="qrErrorCorrectionLevel"
                :alt="t('share_qr_alt')"
            />
        </div>
    </Dialog>
</template>

<style scoped>
.share-dialog-body {
    --share-muted: var(--p-text-muted-color, var(--text-color-secondary, #64748b));
    --share-code-bg: var(--p-form-field-filled-background, var(--p-content-hover-background, var(--surface-ground, #f8fafc)));
    --share-code-fg: var(--p-text-color, var(--p-form-field-color, var(--text-color, #0f172a)));
    --share-code-border: var(--p-content-border-color, var(--p-form-field-border-color, var(--surface-border, #cbd5e1)));
    display: flex;
    flex-direction: column;
    gap: 1rem;
}

:global(html.app-dark) .share-dialog-body {
    --share-muted: var(--p-text-muted-color, #a1a1aa);
    --share-code-bg: var(--p-form-field-filled-background, var(--p-content-hover-background, #27272a));
    --share-code-fg: var(--p-text-color, var(--p-form-field-color, #f8fafc));
    --share-code-border: var(--p-content-border-color, var(--p-form-field-border-color, #3f3f46));
}

.share-dialog-lead {
    margin: 0;
    font-size: max(0.875rem, 13px);
    color: var(--share-muted);
    line-height: 1.5;
}

.share-controls-row {
    display: grid;
    grid-template-columns: 1fr 1fr auto;
    gap: 0.75rem;
    align-items: end;
}

.share-control {
    display: flex;
    flex-direction: column;
    gap: 0.35rem;
    min-width: 0;
}

.share-control label {
    font-size: max(0.75rem, 12px);
    font-weight: 500;
    color: var(--share-muted);
}

.share-qr-stage {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 0.75rem;
    padding: 0.5rem 0;
}

.share-qr-zoom-body {
    display: flex;
    justify-content: center;
    padding: 0.5rem 0;
}

.share-meta-row {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: center;
    gap: 0.5rem;
}

.share-command-section {
    display: flex;
    flex-direction: column;
    gap: 0.5rem;
}

.share-section-title {
    margin: 0;
    font-size: max(0.875rem, 13px);
    font-weight: 600;
    color: var(--share-code-fg);
}

.share-uri-box {
    display: flex;
    align-items: center;
    gap: 0.625rem;
    padding: 0.625rem 0.75rem;
    border-radius: 0.5rem;
    background: var(--share-code-bg);
    color: var(--share-code-fg);
    border: 1px solid var(--share-code-border);
}

.share-uri-code {
    flex: 1;
    min-width: 0;
    max-height: 5.5rem;
    overflow-y: auto;
    overscroll-behavior: contain;
    font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
    font-size: max(0.8125rem, 12px);
    line-height: 1.5;
    color: var(--share-code-fg);
    white-space: normal;
    overflow-wrap: anywhere;
    word-break: break-all;
    user-select: all;
    cursor: text;
}

.share-copy-btn {
    flex-shrink: 0;
}

.share-error-box {
    display: flex;
    flex-direction: column;
    gap: 0.4rem;
    align-items: flex-start;
}

.share-mode-switch {
    display: flex;
    justify-content: center;
}

.share-dialog-footer {
    display: flex;
    align-items: center;
    width: 100%;
    gap: 0.5rem;
}

.share-footer-spacer {
    flex: 1;
}

@media (max-width: 560px) {
    .share-controls-row {
        grid-template-columns: 1fr 1fr;
    }

    .share-controls-row > :last-child {
        grid-column: 1 / -1;
    }

    .share-uri-box {
        flex-direction: column;
        align-items: stretch;
    }

    .share-copy-btn {
        align-self: flex-end;
    }
}
</style>
