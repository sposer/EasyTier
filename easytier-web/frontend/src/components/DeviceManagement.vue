<script setup lang="ts">
import { NetworkTypes, Utils, Api, RemoteManagement } from 'easytier-frontend-lib';
import { computed, ref, watch } from 'vue';
import { useLiveStore } from '../modules/live-store';
import { resolveLinuxInstallScriptUrl } from '../modules/downloads';
import { useRoute, useRouter } from 'vue-router';
import ApiClient from '../modules/api';


const props = defineProps<{
    api: ApiClient;
    deviceList: Array<Utils.DeviceInfo> | undefined;
}>();

const emits = defineEmits(['update']);

const route = useRoute();
const router = useRouter();

const deviceId = computed<string>(() => {
    return route.params.deviceId as string;
});

const instanceId = computed<string>(() => {
    return route.params.instanceId as string;
});

const deviceInfo = computed<Utils.DeviceInfo | undefined | null>(() => {
    return deviceId.value ? props.deviceList?.find((device) => device.machine_id === deviceId.value) : null;
});

const selectedInstanceId = computed({
    get() {
        return instanceId.value;
    },
    set(value: string) {
        console.log("selectedInstanceId", value);
        router.push({ name: 'deviceManagement', params: { deviceId: deviceId.value, instanceId: value } });
    }
});

const remoteClient = computed<Api.RemoteClient>(() => props.api.get_remote_client(deviceId.value));
const liveStore = useLiveStore();
const linuxInstallScriptUrl = computed(() => resolveLinuxInstallScriptUrl(
    null, liveStore?.publicInfo.value?.downloads_base_url ?? null, window.location.origin,
));

const joinOpen = ref(false);
const otherDevices = computed(() => (props.deviceList ?? [])
    .filter(dev => dev.machine_id !== deviceId.value && dev.running_network_instances?.length)
    .sort((a, b) => Number(a.online === false) - Number(b.online === false)));
const names = ref<Record<string, Record<string, Api.NetworkMeta>>>({});
const otherDeviceNetworks = computed<Api.JoinNetworkSource[]>(() => otherDevices.value.flatMap(dev =>
    (dev.running_network_instances ?? []).map(instanceId => ({
        deviceId: dev.machine_id,
        deviceLabel: dev.alias || dev.hostname || dev.machine_id.slice(0, 8),
        instanceId,
        networkName: names.value[dev.machine_id]?.[instanceId]?.network_name || instanceId.slice(0, 8),
        online: dev.online,
    })),
));

// Ignore heartbeat-only updates. Fetch one metadata batch per online device while joining.
const sourceRevision = computed(() => joinOpen.value && JSON.stringify(otherDevices.value.map(dev =>
    [dev.machine_id, dev.online, dev.running_network_instances],
)));
watch(sourceRevision, (revision, _, onCleanup) => {
    if (!revision) {
        names.value = {};
        return;
    }
    let stale = false;
    onCleanup(() => { stale = true; });
    for (const dev of otherDevices.value) {
        if (dev.online === false) continue;
        props.api.get_remote_client(dev.machine_id).get_network_metas(dev.running_network_instances ?? [])
            .then(({ metas }) => { if (!stale) names.value[dev.machine_id] = metas; })
            .catch(() => { /* Keep the short instance ID if the device went offline. */ });
    }
});

const loadJoinNetworkConfig = (source: Api.JoinNetworkSource) =>
    props.api.get_remote_client(source.deviceId).get_network_config(source.instanceId);
const redeemShareUrl = (url: string) => props.api.redeem_share(url);

const newConfigGenerator = () => {
    const config = NetworkTypes.DEFAULT_NETWORK_CONFIG();
    config.hostname = deviceInfo.value?.hostname;
    return config;
}

</script>

<template>
    <RemoteManagement :api="remoteClient" v-model:instance-id="selectedInstanceId"
        :key="deviceId" :new-config-generator="newConfigGenerator" :linux-install-script-url="linuxInstallScriptUrl"
        :join-network-sources="otherDeviceNetworks" :load-join-network-config="loadJoinNetworkConfig"
        :redeem-share-url="redeemShareUrl" :default-hostname="deviceInfo?.hostname"
        @join-visible="joinOpen = $event" @update="emits('update')" />
</template>

<style scoped>
.device-management {
    height: 100%;
    display: flex;
    flex-direction: column;
}

.network-content {
    flex: 1;
    overflow-y: auto;
}

/* 按钮样式 */
.button-container {
    gap: 0.5rem;
}

.create-button {
    font-weight: 600;
    min-width: 3rem;
}

/* 菜单样式定制 */
:deep(.p-menu) {
    min-width: 12rem;
    box-shadow: 0 0.5rem 1rem rgba(0, 0, 0, 0.15);
    padding: 0.25rem;
}

:deep(.p-menu .p-menuitem) {
    border-radius: 0.25rem;
}

:deep(.p-menu .p-menuitem-link) {
    padding: 0.65rem 1rem;
    font-size: 0.9rem;
}

:deep(.p-menu .p-menuitem-icon) {
    margin-right: 0.75rem;
}

:deep(.p-menu .p-menuitem.p-error .p-menuitem-text,
    .p-menu .p-menuitem.p-error .p-menuitem-icon) {
    color: var(--red-500);
}

:deep(.p-menu .p-menuitem:hover.p-error .p-menuitem-link) {
    background-color: var(--red-50);
}

/* 按钮图标样式 */
:deep(.p-button-icon-only) {
    width: 2.5rem !important;
    padding: 0.5rem !important;
}

:deep(.p-button-icon-only .p-button-icon) {
    font-size: 1rem;
}

/* 网络选择相关样式 */
.network-label {
    white-space: nowrap;
}

:deep(.network-select-container) {
    max-width: 100%;
}

/* Responsive design for mobile devices */
@media (max-width: 768px) {
    .network-header {
        padding: 0.75rem;
    }

    .network-content {
        padding: 0.75rem;
    }

    /* 在小屏幕上缩短网络标签文本 */
    .network-label {
        font-size: 0.9rem;
    }
}
</style>