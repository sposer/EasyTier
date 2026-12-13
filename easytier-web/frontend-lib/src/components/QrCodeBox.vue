<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import QRCode from 'qrcode';
import { useI18n } from 'vue-i18n';

const props = withDefaults(defineProps<{
    value: string;
    size?: number;
    margin?: number;
    alt?: string;
    caption?: string;
    errorCorrectionLevel?: 'L' | 'M' | 'Q' | 'H';
    loading?: boolean;
}>(), {
    size: 200,
    margin: 4,
    alt: 'QR code',
    caption: '',
    errorCorrectionLevel: 'M',
    loading: false,
});

const { t } = useI18n();
const dataUrl = ref('');
const renderError = ref('');

const boxStyle = computed(() => ({
    width: `${props.size}px`,
}));

watch(
    [() => props.value, () => props.errorCorrectionLevel, () => props.margin],
    async ([nextValue, level, qrMargin], _, onCleanup) => {
        let active = true;
        onCleanup(() => { active = false; });
        dataUrl.value = '';
        renderError.value = '';
        const trimmed = nextValue?.trim();
        if (!trimmed) return;
        try {
            const svg = await QRCode.toString(trimmed, {
                type: 'svg',
                errorCorrectionLevel: level,
                margin: qrMargin,
                color: {
                    dark: '#000000',
                    light: '#ffffff',
                },
            });
            if (active) {
                dataUrl.value = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
            }
        } catch {
            if (active) {
                renderError.value = t('share_qr_render_failed');
            }
        }
    },
    { immediate: true },
);
</script>

<template>
    <div class="et-qr-wrapper">
        <div class="et-qr-frame" :style="boxStyle" role="img" :aria-label="alt">
            <div v-if="loading" class="et-qr-placeholder">
                <i class="pi pi-spin pi-spinner" aria-hidden="true"></i>
            </div>
            <img v-else-if="dataUrl" :src="dataUrl" :alt="alt" class="et-qr-image" />
            <div v-else-if="renderError" class="et-qr-error" role="alert">
                <i class="pi pi-exclamation-triangle" aria-hidden="true"></i>
                <span>{{ renderError }}</span>
            </div>
            <div v-else class="et-qr-placeholder">
                <i class="pi pi-qrcode" aria-hidden="true"></i>
            </div>
        </div>
        <p v-if="caption" class="et-qr-caption">{{ caption }}</p>
    </div>
</template>

<style scoped>
.et-qr-wrapper {
    display: inline-flex;
    flex-direction: column;
    align-items: center;
    gap: 0.5rem;
    max-width: 100%;
    min-width: 0;
}

.et-qr-frame {
    display: flex;
    align-items: center;
    justify-content: center;
    max-width: 100%;
    aspect-ratio: 1 / 1;
    height: auto;
    padding: 0.5rem;
    background: #ffffff;
    border: 1px solid rgba(15, 23, 42, 0.14);
    border-radius: 0.75rem;
    box-shadow: 0 2px 10px rgba(15, 23, 42, 0.08);
    box-sizing: border-box;
    overflow: hidden;
}

:global(html.app-dark) .et-qr-frame {
    border-color: rgba(255, 255, 255, 0.22);
    box-shadow: 0 6px 24px rgba(0, 0, 0, 0.45);
}

.et-qr-image {
    width: 100%;
    height: 100%;
    display: block;
    image-rendering: crisp-edges;
    image-rendering: pixelated;
}

.et-qr-placeholder,
.et-qr-error {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 0.4rem;
    text-align: center;
    padding: 0.75rem;
    color: #475569;
    font-size: 0.75rem;
    line-height: 1.4;
}

.et-qr-placeholder .pi,
.et-qr-error .pi {
    font-size: 1.5rem;
}

.et-qr-error {
    color: #b91c1c;
}

.et-qr-caption {
    margin: 0;
    font-size: 0.75rem;
    color: var(--p-text-muted-color, var(--text-color-secondary, #64748b));
    text-align: center;
    max-width: 18rem;
}
</style>
