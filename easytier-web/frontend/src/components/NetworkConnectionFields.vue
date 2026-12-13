<script setup lang="ts">
import { computed, watch } from 'vue';
import { Button, InputSwitch, Message } from 'primevue';
import { useI18n } from 'vue-i18n';
import { NetworkTypes, UrlListInput } from 'easytier-frontend-lib';
import type { GatewayInfo } from '../modules/api';
import {
    type GatewayLoadState,
    type NetworkConnectionDraft,
    normalizeInitialNodes,
    resolveNetworkConnection,
} from '../modules/network-connection';

const props = defineProps<{
    gatewayState: GatewayLoadState;
    gatewayInfo: GatewayInfo | null;
    inputId: string;
}>();

const draft = defineModel<NetworkConnectionDraft>({ required: true });

const emit = defineEmits<{
    'retry-gateway': [];
    'mode-change': [useGateway: boolean];
}>();

const { t } = useI18n();
const protos = NetworkTypes.PEER_PROTOCOLS;

const resolvedConnection = computed(() =>
    resolveNetworkConnection(draft.value, props.gatewayInfo, props.gatewayState),
);
const gatewayEnabled = computed(() => props.gatewayState === 'ready' && props.gatewayInfo?.enabled === true);
const hasInitialNodes = computed(() => normalizeInitialNodes(draft.value.initialNodes).length > 0);
const showGatewayCard = computed(() =>
    draft.value.useGateway && resolvedConnection.value?.networking_method === 'Gateway',
);
const followingGatewayInManual = computed(() =>
    !draft.value.useGateway && resolvedConnection.value?.networking_method === 'Gateway',
);
const showModeToggle = computed(() =>
    gatewayEnabled.value || (draft.value.useGateway && props.gatewayState === 'error'),
);
const gatewayHintKey = computed(() =>
    props.gatewayInfo?.relay_data ? 'web.network_list.gateway_hint_relay' : 'web.network_list.gateway_hint',
);

watch(hasInitialNodes, (hasNodes) => {
    if (hasNodes && draft.value.allowStandalone) {
        draft.value.allowStandalone = false;
    }
});

watch(
    () => [props.gatewayState, props.gatewayInfo?.enabled] as const,
    ([state, enabled]) => {
        if (state === 'ready' && enabled === false && draft.value.useGateway) {
            draft.value.useGateway = false;
        }
    },
    { immediate: true },
);

const toggleMode = () => {
    const nextUseGateway = !draft.value.useGateway;
    draft.value.useGateway = nextUseGateway;
    draft.value.allowStandalone = false;
    draft.value.preservePublicServer = false;
    // Seed the gateway URL only when the list has not been edited, so
    // toggling back and forth does not drop user input.
    if (!nextUseGateway && draft.value.initialNodes.length === 0 && props.gatewayInfo?.peer_url) {
        draft.value.initialNodes = [props.gatewayInfo.peer_url];
    }
    emit('mode-change', nextUseGateway);
};
</script>

<template>
    <div class="network-connection-fields">
        <div v-if="gatewayState === 'loading'" class="connection-status-card">
            <i class="pi pi-spin pi-spinner mt-0.5 shrink-0" aria-hidden="true"></i>
            <div class="text-sm">{{ t('web.network_list.gateway_checking') }}</div>
        </div>

        <Message v-if="gatewayState === 'error'" severity="warn" :closable="false">
            <div class="connection-message-row">
                <span class="text-sm">{{ t('web.network_list.gateway_load_failed') }}</span>
                <Button
                    :label="t('web.console.retry')"
                    icon="pi pi-refresh"
                    size="small"
                    text
                    class="shrink-0"
                    @click="emit('retry-gateway')"
                />
            </div>
        </Message>

        <div v-if="showGatewayCard" class="connection-status-card">
            <i class="pi pi-check-circle text-green-500 mt-0.5 shrink-0" aria-hidden="true"></i>
            <div class="text-sm min-w-0">
                {{ t(gatewayHintKey) }}
                <span v-if="gatewayInfo?.peer_url" class="block font-mono text-xs mt-1 break-all muted">
                    {{ gatewayInfo.peer_url }}
                </span>
            </div>
        </div>

        <template v-if="!draft.useGateway && gatewayState !== 'loading'">
            <div v-if="followingGatewayInManual" class="connection-status-card">
                <i class="pi pi-check-circle text-green-500 mt-0.5 shrink-0" aria-hidden="true"></i>
                <div class="text-sm">{{ t('web.network_detail.gateway_followed') }}</div>
            </div>

            <div class="flex items-center">
                <label :for="inputId">{{ t('initial_nodes') }}</label>
                <span class="pi pi-question-circle ml-2 self-center" v-tooltip="t('initial_nodes_help')"></span>
            </div>

            <div class="items-center flex flex-col p-fluid gap-y-2">
                <UrlListInput
                    :id="inputId"
                    v-model="draft.initialNodes"
                    :protos="protos"
                    defaultUrl="tcp://:11010"
                    :add-label="t('add_initial_node')"
                    :placeholder="t('initial_node_placeholder')"
                />
            </div>

            <template v-if="!hasInitialNodes">
                <div class="flex items-center gap-2">
                    <InputSwitch :inputId="`${inputId}-standalone`" v-model="draft.allowStandalone" />
                    <label :for="`${inputId}-standalone`" class="text-sm">
                        {{ t('web.network_list.standalone_mode') }}
                    </label>
                </div>
                <Message severity="warn" :closable="false">
                    <span class="text-sm">
                        {{ draft.allowStandalone
                            ? t('web.network_list.standalone_mode_warning')
                            : t('web.network_list.initial_nodes_required_warning') }}
                    </span>
                </Message>
            </template>
        </template>

        <div v-if="showModeToggle" class="text-sm">
            <button type="button" class="text-primary text-left" @click="toggleMode">
                {{ draft.useGateway ? t('web.network_list.advanced_mode') : t('web.network_list.use_gateway') }}
            </button>
        </div>
    </div>
</template>

<style scoped>
.network-connection-fields {
    display: flex;
    flex-direction: column;
    gap: 0.75rem;
}

.connection-status-card {
    display: flex;
    align-items: flex-start;
    gap: 0.5rem;
    padding: 0.75rem;
    border-radius: 0.5rem;
    background: var(--surface-ground);
    border: 1px solid var(--surface-border);
    color: var(--text-color);
}

.connection-message-row {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 0.5rem;
}
</style>
