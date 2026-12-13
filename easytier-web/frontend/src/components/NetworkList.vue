<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import { Button, Column, DataTable, Dialog, InputSwitch, InputText, Message, Skeleton, Tag, useToast } from 'primevue';
import { useRoute, useRouter } from 'vue-router';
import { useI18n } from 'vue-i18n';
import ApiClient, { type CentralNetworkSettings, type CentralNetworkSummary } from '../modules/api';
import { useLiveStore } from '../modules/live-store';
import {
    type NetworkConnectionDraft,
    createConnectionDraft,
    normalizeInitialNodes,
    resolveNetworkConnection,
    useGatewayInfo,
} from '../modules/network-connection';
import { normalizeVirtualSubnet } from '../modules/virtual-subnet';
import NetworkConnectionFields from './NetworkConnectionFields.vue';

const { t } = useI18n()
const route = useRoute();
const router = useRouter();
const toast = useToast();
const liveStore = useLiveStore();

const props = defineProps({
    api: ApiClient,
});

const api = props.api;

const networks = computed<CentralNetworkSummary[] | undefined>(() => liveStore?.networks.value);
const { gatewayInfo, gatewayState, gatewayEnabled, loadGatewayInfo } = useGatewayInfo(api);
const search = ref('');
const loadError = computed(() => liveStore?.networksError.value ?? false);
const refreshing = computed(() => liveStore?.refreshing.value ?? false);
const filteredNetworks = computed(() => {
    const query = search.value.trim().toLocaleLowerCase();
    return (networks.value ?? []).filter(network =>
        `${network.display_name} ${network.network_name}`.toLocaleLowerCase().includes(query)
    ).sort((a, b) => a.display_name.localeCompare(b.display_name));
});

const networkingMethodLabels: { [method: string]: () => string } = {
    PublicServer: () => t('public_server'),
    Manual: () => t('manual'),
    Standalone: () => t('standalone'),
    Gateway: () => t('web.network_list.gateway_mode'),
};

const networkingMethodLabel = (method: string) => {
    return networkingMethodLabels[method]?.() ?? method;
};

const createVisible = ref(false);
const creating = ref(false);
const secureModeTouched = ref(false);
const createForm = ref({
    display_name: '',
    network_secret: '',
    virtual_cidr: '',
    secure_mode: false,
});
const connectionDraft = ref<NetworkConnectionDraft>(createConnectionDraft());

const resolvedConnection = computed(() =>
    resolveNetworkConnection(connectionDraft.value, gatewayInfo.value, gatewayState.value),
);
const canCreate = computed(() => resolvedConnection.value !== undefined);

const loadNetworks = async () => {
    await liveStore?.refreshNetworks(true);
};

onMounted(() => {
    void loadGatewayInfo();
});

watch(gatewayState, (state) => {
    if (!createVisible.value || state !== 'ready') {
        return;
    }
    const untouchedManual =
        !connectionDraft.value.useGateway
        && !connectionDraft.value.allowStandalone
        && normalizeInitialNodes(connectionDraft.value.initialNodes).length === 0;
    if (untouchedManual) {
        connectionDraft.value = createConnectionDraft(gatewayInfo.value, state);
        if (!secureModeTouched.value) {
            createForm.value.secure_mode = gatewayEnabled.value;
        }
    }
});

const openCreate = () => {
    secureModeTouched.value = false;
    createForm.value = {
        display_name: '',
        network_secret: '',
        virtual_cidr: '',
        // The built-in gateway speaks the Noise handshake; third-party
        // peers of advanced networking may not, so secure mode defaults on
        // for gateway networks only.
        secure_mode: gatewayEnabled.value,
    };
    connectionDraft.value = createConnectionDraft(gatewayInfo.value, gatewayState.value);
    createVisible.value = true;
    if (gatewayState.value === 'idle' || gatewayState.value === 'error') {
        void loadGatewayInfo();
    }
};

const onConnectionModeChange = (useGateway: boolean) => {
    // Secure mode follows the networking method's default; users can flip
    // it again afterwards.
    createForm.value.secure_mode = useGateway;
};

const createNetwork = async () => {
    const connection = resolvedConnection.value;
    if (!connection) {
        return;
    }
    creating.value = true;
    try {
        const virtual_cidr = normalizeVirtualSubnet(createForm.value.virtual_cidr) || null;
        const settings: CentralNetworkSettings = {
            display_name: createForm.value.display_name,
            network_name: null,
            ...connection,
            virtual_cidr,
            secure_mode: createForm.value.secure_mode,
        };
        // An empty secret lets the server generate one.
        const detail = await api?.create_network(settings, createForm.value.network_secret.trim() || undefined);
        createVisible.value = false;
        await loadNetworks();
        if (detail) {
            router.push({ name: 'networkDetail', params: { ...route.params, networkId: detail.network_id } });
        }
    } catch (e: any) {
        toast.add({ severity: 'error', summary: t('web.network.create'), detail: e?.response?.data?.message ?? String(e), life: 5000 });
    } finally {
        creating.value = false;
    }
};

const openNetwork = (network: CentralNetworkSummary) => {
    router.push({ name: 'networkDetail', params: { ...route.params, networkId: network.network_id } });
};
</script>

<template>
    <div class="console-page">
        <header class="page-heading">
            <div><h1>{{ t('web.network_list.title') }}</h1></div>
            <Button :label="t('web.network_list.create')" icon="pi pi-plus" @click="openCreate" />
        </header>
        <Message v-if="loadError" severity="warn" :closable="false">{{ t('web.console.load_failed') }}</Message>
        <section class="console-panel">
            <div class="list-toolbar">
                <div class="search-field"><i class="pi pi-search" aria-hidden="true"></i><InputText v-model="search" :placeholder="t('web.console.search_networks')" :aria-label="t('web.console.search_networks')" /></div>
                <div class="flex items-center gap-3"><span v-if="networks" class="table-count">{{ t('web.console.items', { count: filteredNetworks.length }) }}</span><Button icon="pi pi-refresh" text severity="secondary" :aria-label="t('web.console.refresh')" :loading="refreshing" @click="loadNetworks" /></div>
            </div>
            <div v-if="networks === undefined && !loadError" class="loading-rows"><Skeleton v-for="i in 4" :key="i" height="2rem" /></div>
            <div v-else-if="networks === undefined" class="console-empty-state"><Button :label="t('web.console.retry')" severity="secondary" @click="loadNetworks" /></div>
            <div v-else-if="networks.length === 0" class="console-empty-state"><i class="pi pi-globe" aria-hidden="true"></i><h2>{{ t('web.console.networks_empty') }}</h2><p>{{ t('web.console.networks_empty_hint') }}</p><Button :label="t('web.network_list.create')" icon="pi pi-plus" @click="openCreate" /></div>
            <div v-else-if="filteredNetworks.length === 0" class="console-empty-state"><h2>{{ t('web.console.no_results') }}</h2><Button :label="t('web.console.clear_search')" text @click="search = ''" /></div>
            <template v-else>
                <DataTable :value="filteredNetworks" dataKey="network_id" class="console-table desktop-list" size="small" scrollable :paginator="filteredNetworks.length > 20" :rows="20">
                    <Column field="display_name" :header="t('web.network_list.display_name')" sortable><template #body="{ data }"><button class="entity-link" @click="openNetwork(data)"><i class="pi pi-globe entity-icon" aria-hidden="true"></i>{{ data.display_name }}</button></template></Column>
                    <Column field="networking_method" :header="t('networking_method')"><template #body="{ data }"><Tag :value="networkingMethodLabel(data.networking_method)" severity="secondary" /></template></Column>
                    <Column field="online_member_count" :header="t('web.console.online_members')" sortable><template #body="{ data }">{{ data.online_member_count }} <span class="muted">/ {{ data.member_count }}</span></template></Column>
                    <Column :header="t('web.console.manage')"><template #body="{ data }"><Button icon="pi pi-arrow-up-right" text severity="secondary" :aria-label="`${t('web.console.manage')} ${data.display_name}`" @click="openNetwork(data)" /></template></Column>
                </DataTable>
                <div class="mobile-list">
                    <article v-for="network in filteredNetworks" :key="network.network_id" class="mobile-list-item">
                        <div class="flex items-center justify-between gap-3"><button class="entity-link" @click="openNetwork(network)"><i class="pi pi-globe entity-icon" aria-hidden="true"></i>{{ network.display_name }}</button><Tag :value="networkingMethodLabel(network.networking_method)" severity="secondary" /></div>
                        <p class="preview-secondary">{{ t('web.console.online_members') }} · {{ network.online_member_count }} / {{ network.member_count }}</p>
                        <details><summary>{{ t('web.console.details') }}</summary><p class="mono-value mt-2">{{ network.network_name }}</p></details>
                    </article>
                </div>
            </template>
        </section>

        <Dialog v-model:visible="createVisible" modal class="console-dialog" :header="t('web.network_list.create')" :style="{ width: 'min(34rem, 96vw)' }">
            <div class="flex flex-col gap-3">
                <div class="flex flex-col gap-1">
                    <label for="network-display-name">{{ t('web.network_list.display_name') }}</label>
                    <InputText id="network-display-name" v-model="createForm.display_name" />
                </div>
                <div class="flex flex-col gap-1">
                    <label for="create-network-secret">{{ t('network_secret') }}</label>
                    <InputText id="create-network-secret" v-model="createForm.network_secret"
                        :placeholder="t('web.network_list.network_secret_placeholder')" />
                </div>
                <div class="flex flex-col gap-1">
                    <div class="flex items-center">
                        <label for="network-cidr">{{ t('web.network_list.virtual_cidr') }}</label>
                        <span class="pi pi-question-circle ml-2 self-center" v-tooltip="t('web.network_list.virtual_cidr_hint')"></span>
                    </div>
                    <InputText id="network-cidr" v-model="createForm.virtual_cidr" class="font-mono"
                        @blur="createForm.virtual_cidr = normalizeVirtualSubnet(createForm.virtual_cidr)"
                        :placeholder="t('web.network_list.virtual_cidr_placeholder')" />
                </div>
                <div class="flex items-center gap-2">
                    <InputSwitch inputId="create-secure-mode" v-model="createForm.secure_mode" @update:model-value="secureModeTouched = true" />
                    <label for="create-secure-mode" class="text-sm">{{ t('web.network_list.secure_mode') }}</label>
                    <span class="pi pi-question-circle text-sm" v-tooltip.top="t('web.network_list.secure_mode_hint')"></span>
                </div>
                <NetworkConnectionFields
                    v-model="connectionDraft"
                    :gateway-state="gatewayState"
                    :gateway-info="gatewayInfo"
                    input-id="initial-nodes"
                    @retry-gateway="loadGatewayInfo()"
                    @mode-change="onConnectionModeChange"
                />
                <div class="text-sm text-500">{{ t('web.network_list.create_hint') }}</div>
            </div>
            <template #footer>
                <Button :label="t('web.common.cancel')" icon="pi pi-times" text severity="secondary" @click="createVisible = false" />
                <Button :label="t('web.common.confirm')" icon="pi pi-check" :loading="creating" :disabled="!canCreate" @click="createNetwork" />
            </template>
        </Dialog>
    </div>
</template>
