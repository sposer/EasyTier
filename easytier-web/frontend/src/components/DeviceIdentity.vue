<script setup lang="ts">
import type { Utils } from 'easytier-frontend-lib';
import { deviceDisplayName } from '../modules/device-display';

withDefaults(defineProps<{
    device: Utils.DeviceInfo;
    showSecondaryHostname?: boolean;
}>(), {
    showSecondaryHostname: true,
});
</script>

<template>
    <span class="device-identity">
        <span class="status-dot" :class="device.online ? 'online' : 'offline'" aria-hidden="true"></span>
        <span class="device-identity-text">
            <span class="preview-name">{{ deviceDisplayName(device) }}</span>
            <span v-if="showSecondaryHostname && device.alias && device.hostname" class="preview-secondary mono-value">
                {{ device.hostname }}
            </span>
        </span>
    </span>
</template>

<style scoped>
.device-identity {
    display: inline-flex;
    align-items: center;
    gap: 10px;
    min-width: 0;
    max-width: 100%;
}

.device-identity-text {
    display: flex;
    flex-direction: column;
    min-width: 0;
}
</style>
