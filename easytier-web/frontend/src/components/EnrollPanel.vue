<script setup lang="ts">
import { computed } from 'vue';
import { Button, useToast } from 'primevue';
import { useI18n } from 'vue-i18n';
import { QrCodeBox } from 'easytier-frontend-lib';
import type { ConsoleInfo } from '../modules/api';
import { copyToClipboard } from '../modules/clipboard';
import { resolveLinuxInstallScriptUrl } from '../modules/downloads';
import { enrollCommand, enrollQrUri, enrollUrl, linuxInstallCommand } from '../modules/enroll';

const props = withDefaults(defineProps<{
    consoleInfo: ConsoleInfo | null;
    loading?: boolean;
    downloadsBaseUrl?: string | null;
    compact?: boolean;
    showDownloadsLink?: boolean;
}>(), {
    loading: false,
    downloadsBaseUrl: null,
    compact: false,
    showDownloadsLink: true,
});

const emit = defineEmits<{
    (e: 'navigateDownloads'): void;
}>();

const { t } = useI18n();
const toast = useToast();

const serverUrl = computed(() => (props.consoleInfo ? enrollUrl(props.consoleInfo) : ''));
const cliCommand = computed(() => (props.consoleInfo ? enrollCommand(props.consoleInfo) : ''));
const qrUri = computed(() => (props.consoleInfo ? enrollQrUri(props.consoleInfo, true) : ''));
const linuxCommand = computed(() => {
    if (!props.consoleInfo) return '';
    const origin = typeof window !== 'undefined' ? window.location.origin : undefined;
    const scriptUrl = resolveLinuxInstallScriptUrl(null, props.downloadsBaseUrl, origin);
    return linuxInstallCommand(scriptUrl, serverUrl.value, 'latest');
});

const copyValue = async (text: string, summary: string) => {
    const ok = await copyToClipboard(text);
    if (ok) {
        toast.add({ severity: 'success', summary, detail: t('web.console.enroll_copied'), life: 1800 });
    } else {
        toast.add({ severity: 'error', summary, detail: t('web.network_detail.copy_failed'), life: 3500 });
    }
};
</script>

<template>
    <div class="enroll-panel" :class="{ 'is-compact': compact }">
        <div v-if="loading" class="text-sm muted py-2">{{ t('web.common.loading') }}</div>
        <template v-else-if="consoleInfo">
            <div class="enroll-panel-grid">
                <div class="enroll-qr-column">
                    <QrCodeBox
                        :value="qrUri"
                        :size="compact ? 148 : 168"
                        :alt="t('web.console.enroll_qr_title')"
                    />
                    <div class="enroll-qr-caption">
                        <strong>{{ t('web.console.enroll_qr_title') }}</strong>
                        <span>{{ t('web.console.enroll_qr_hint') }}</span>
                    </div>
                </div>

                <div class="enroll-commands-column">
                    <div class="enroll-field">
                        <div class="enroll-field-label">{{ t('web.console.enroll_server_url') }}</div>
                        <div class="enroll-code-row">
                            <code class="mono-value enroll-code">{{ serverUrl }}</code>
                            <Button
                                icon="pi pi-copy"
                                severity="secondary"
                                outlined
                                size="small"
                                :aria-label="t('web.console.enroll_copy_url')"
                                @click="copyValue(serverUrl, t('web.console.enroll_server_url'))"
                            />
                        </div>
                    </div>

                    <div class="enroll-field">
                        <div class="enroll-field-label">{{ t('web.console.enroll_cli_command') }}</div>
                        <div class="enroll-code-row">
                            <code class="mono-value enroll-code">{{ cliCommand }}</code>
                            <Button
                                icon="pi pi-copy"
                                severity="secondary"
                                outlined
                                size="small"
                                :aria-label="t('web.console.enroll_copy')"
                                @click="copyValue(cliCommand, t('web.console.enroll_cli_command'))"
                            />
                        </div>
                    </div>

                    <div class="enroll-field">
                        <div class="enroll-field-label">{{ t('web.console.enroll_linux_install') }}</div>
                        <div class="enroll-code-row">
                            <code class="mono-value enroll-code">{{ linuxCommand }}</code>
                            <Button
                                icon="pi pi-copy"
                                severity="secondary"
                                outlined
                                size="small"
                                :aria-label="t('web.console.enroll_copy_linux')"
                                @click="copyValue(linuxCommand, t('web.console.enroll_linux_install'))"
                            />
                        </div>
                    </div>

                    <p class="text-xs muted m-0">
                        {{ consoleInfo.webhook_auth ? t('web.console.enroll_webhook_note') : t('web.console.enroll_token_note') }}
                    </p>

                    <div v-if="showDownloadsLink" class="enroll-footer">
                        <RouterLink
                            :to="{ name: 'downloads' }"
                            class="entity-link text-xs"
                            @click="emit('navigateDownloads')"
                        >
                            <i class="pi pi-download" aria-hidden="true"></i>
                            {{ t('web.console.enroll_downloads_cta') }}
                            <i class="pi pi-arrow-right" aria-hidden="true"></i>
                        </RouterLink>
                    </div>
                </div>
            </div>
        </template>
    </div>
</template>
