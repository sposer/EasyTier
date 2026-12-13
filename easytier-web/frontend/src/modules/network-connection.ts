import { computed, ref } from 'vue';
import type ApiClient from './api';
import type { CentralNetworkDetail, CentralNetworkSettings, GatewayInfo } from './api';

export type GatewayLoadState = 'idle' | 'loading' | 'ready' | 'error';

export interface NetworkConnectionDraft {
    useGateway: boolean;
    initialNodes: string[];
    allowStandalone: boolean;
    preservePublicServer: boolean;
}

export type ResolvedNetworkConnection = Pick<
    CentralNetworkSettings,
    'networking_method' | 'public_server_url' | 'peer_urls'
>;

export function normalizeInitialNodes(nodes: readonly string[]): string[] {
    return nodes.map((node) => node.trim()).filter(Boolean);
}

export function createConnectionDraft(
    gatewayInfo: GatewayInfo | null = null,
    gatewayState: GatewayLoadState = 'idle',
    network?: CentralNetworkDetail,
): NetworkConnectionDraft {
    const gatewayDraft = (useGateway: boolean): NetworkConnectionDraft => ({
        useGateway,
        initialNodes: useGateway && gatewayInfo?.peer_url ? [gatewayInfo.peer_url] : [],
        allowStandalone: false,
        preservePublicServer: false,
    });
    if (!network) {
        return gatewayDraft(gatewayState === 'ready' && gatewayInfo?.enabled === true);
    }
    switch (network.networking_method) {
        case 'Gateway':
            // Only leave Gateway mode automatically when the server explicitly reports
            // gateway disabled; keep useGateway=true while checking or on load error so
            // an existing Gateway network cannot be silently downgraded.
            return gatewayDraft(!(gatewayState === 'ready' && gatewayInfo?.enabled === false));
        case 'Manual':
            return {
                ...gatewayDraft(false),
                initialNodes: [...(network.peer_urls ?? [])],
            };
        case 'PublicServer':
            return {
                ...gatewayDraft(false),
                initialNodes: network.public_server_url ? [network.public_server_url] : [],
                preservePublicServer: true,
            };
        default:
            return {
                ...gatewayDraft(false),
                allowStandalone: network.networking_method === 'Standalone',
            };
    }
}

export function resolveNetworkConnection(
    draft: NetworkConnectionDraft,
    gatewayInfo: GatewayInfo | null,
    gatewayState: GatewayLoadState,
): ResolvedNetworkConnection | undefined {
    if (gatewayState === 'loading') {
        return undefined;
    }
    const gatewayEnabled = gatewayState === 'ready' && gatewayInfo?.enabled === true;
    if (draft.useGateway) {
        return gatewayEnabled
            ? { networking_method: 'Gateway', public_server_url: null, peer_urls: [] }
            : undefined;
    }
    const nodes = normalizeInitialNodes(draft.initialNodes);
    if (draft.preservePublicServer && nodes.length === 1) {
        return { networking_method: 'PublicServer', public_server_url: nodes[0], peer_urls: [] };
    }
    if (gatewayEnabled && gatewayInfo?.peer_url && nodes.length === 1 && nodes[0] === gatewayInfo.peer_url) {
        return { networking_method: 'Gateway', public_server_url: null, peer_urls: [] };
    }
    if (nodes.length > 0) {
        return { networking_method: 'Manual', public_server_url: null, peer_urls: nodes };
    }
    if (draft.allowStandalone) {
        return { networking_method: 'Standalone', public_server_url: null, peer_urls: [] };
    }
    return undefined;
}

export function useGatewayInfo(api: ApiClient | undefined) {
    const gatewayInfo = ref<GatewayInfo | null>(null);
    const gatewayState = ref<GatewayLoadState>('idle');
    const gatewayEnabled = computed(() => gatewayState.value === 'ready' && gatewayInfo.value?.enabled === true);

    let inFlight: Promise<GatewayInfo | null> | null = null;

    // decision: keep gateway discovery status explicit (idle/loading/ready/error) with manual retry only; not silently fallback to { enabled: false } or add timed retries because collapsing fetch failures into disabled silently downgrades networks to Standalone, while timers add hidden background polling.
    const loadGatewayInfo = (): Promise<GatewayInfo | null> => {
        if (!api) {
            gatewayInfo.value = null;
            gatewayState.value = 'error';
            return Promise.resolve(null);
        }
        if (gatewayState.value === 'ready') {
            return Promise.resolve(gatewayInfo.value);
        }
        if (inFlight) {
            return inFlight;
        }
        gatewayState.value = 'loading';
        inFlight = api.get_gateway_info()
            .then((info) => {
                gatewayInfo.value = info;
                gatewayState.value = 'ready';
                return info;
            })
            .catch(() => {
                gatewayInfo.value = null;
                gatewayState.value = 'error';
                return null;
            })
            .finally(() => {
                inFlight = null;
            });
        return inFlight;
    };

    return {
        gatewayInfo,
        gatewayState,
        gatewayEnabled,
        loadGatewayInfo,
    };
}
