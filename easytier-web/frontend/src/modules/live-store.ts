import { computed, inject, ref, type ComputedRef, type InjectionKey, type Ref } from 'vue';
import { Utils } from 'easytier-frontend-lib';
import type ApiClient from './api';
import type {
    BlockedDevice,
    CentralNetworkSummary,
    ConsoleInfo,
    PublicInfo,
    Summary,
    WorkspaceSnapshotEvent,
} from './api';

export type LiveConnectionState = 'connecting' | 'live' | 'reconnecting' | 'fallback';

export interface WorkspaceLiveStore {
    connectionState: Ref<LiveConnectionState>;
    consoleInfo: Ref<ConsoleInfo | null>;
    publicInfo: Ref<PublicInfo | null>;
    centralEnabled: ComputedRef<boolean>;
    summary: Ref<Summary | undefined>;
    devices: Ref<Utils.DeviceInfo[] | undefined>;
    networks: Ref<CentralNetworkSummary[] | undefined>;
    blockedDevices: Ref<BlockedDevice[]>;
    devicesError: Ref<boolean>;
    networksError: Ref<boolean>;
    loadError: ComputedRef<boolean>;
    refreshing: Ref<boolean>;
    devicesRevision: Ref<number>;
    networksRevision: Ref<number>;
    fallbackTick: Ref<number>;
    start: () => void;
    stop: () => void;
    reset: () => void;
    ensureConsoleInfo: () => Promise<ConsoleInfo | null>;
    refreshAll: (manual?: boolean) => Promise<void>;
    refreshDevices: (manual?: boolean) => Promise<void>;
    refreshNetworks: (manual?: boolean) => Promise<void>;
    refreshBlocked: () => Promise<void>;
}

export const LIVE_STORE_KEY: InjectionKey<WorkspaceLiveStore> = Symbol('easytier-workspace-live-store');

export function createWorkspaceLiveStore(api: ApiClient): WorkspaceLiveStore {
    const connectionState = ref<LiveConnectionState>('connecting');
    const consoleInfo = ref<ConsoleInfo | null>(null);
    const publicInfo = ref<PublicInfo | null>(null);
    const centralEnabled = computed(() => consoleInfo.value?.webhook_auth === false);

    const summary = ref<Summary | undefined>(undefined);
    const devices = ref<Utils.DeviceInfo[] | undefined>(undefined);
    const networks = ref<CentralNetworkSummary[] | undefined>(undefined);
    const blockedDevices = ref<BlockedDevice[]>([]);

    const devicesError = ref(false);
    const networksError = ref(false);
    const loadError = computed(() => devicesError.value || (centralEnabled.value && networksError.value));
    const refreshing = ref(false);

    const devicesRevision = ref(0);
    const networksRevision = ref(0);
    const fallbackTick = ref(0);

    let stopped = false;
    let sseUnsubscribe: (() => void) | null = null;
    let fallbackTask: Utils.PeriodicTask | null = null;
    let consoleInfoPromise: Promise<ConsoleInfo | null> | null = null;
    let devicesSeq = 0;
    let networksSeq = 0;
    let blockedSeq = 0;
    let session = 0;
    let manualRefreshes = 0;

    const ensureConsoleInfo = async (): Promise<ConsoleInfo | null> => {
        if (stopped) return null;
        if (consoleInfo.value) return consoleInfo.value;
        if (!consoleInfoPromise) {
            const current = session;
            consoleInfoPromise = api.get_console_info()
                .then((info) => {
                    if (current !== session) return null;
                    consoleInfo.value = info;
                    return info;
                })
                .catch((error) => {
                    console.error('Failed to load console info', error);
                    return null;
                })
                .finally(() => {
                    if (current === session) consoleInfoPromise = null;
                });
        }
        return consoleInfoPromise;
    };

    const loadPublicInfo = async (): Promise<void> => {
        const current = session;
        try {
            const info = await api.get_public_info();
            if (current === session) publicInfo.value = info;
        } catch {
            // Optional metadata endpoint; downloads page falls back to /releases.
        }
    };

    const withRefreshState = (load: () => Promise<void>) => async (manual = false) => {
        if (stopped) return;
        if (!manual) return load();
        const current = session;
        manualRefreshes++;
        refreshing.value = true;
        try {
            await load();
        } finally {
            if (current === session) refreshing.value = --manualRefreshes > 0;
        }
    };

    const refreshDevices = withRefreshState(async () => {
        const seq = ++devicesSeq;
        const [summaryResult, machinesResult] = await Promise.allSettled([
            api.get_summary(),
            api.list_machines(),
        ]);
        if (seq !== devicesSeq) return;
        if (summaryResult.status === 'fulfilled') {
            summary.value = summaryResult.value;
        }
        if (machinesResult.status === 'fulfilled') {
            devices.value = (machinesResult.value ?? []).map(Utils.buildDeviceInfo);
            if (summaryResult.status === 'rejected') {
                summary.value = { device_count: devices.value.length };
            }
            devicesRevision.value++;
        }
        devicesError.value = summaryResult.status === 'rejected' || machinesResult.status === 'rejected';
    });

    const refreshNetworks = withRefreshState(async () => {
        const seq = ++networksSeq;
        const info = await ensureConsoleInfo();
        if (seq !== networksSeq || info?.webhook_auth !== false) return;
        try {
            const list = await api.list_networks();
            if (seq !== networksSeq) return;
            networks.value = list ?? [];
            networksError.value = false;
            networksRevision.value++;
        } catch (error) {
            if (seq !== networksSeq) return;
            networksError.value = true;
            console.error('Failed to refresh networks', error);
        }
    });

    const refreshBlocked = async (): Promise<void> => {
        const seq = ++blockedSeq;
        const info = await ensureConsoleInfo();
        if (seq !== blockedSeq || info?.webhook_auth !== false) return;
        try {
            const list = await api.list_blocked_devices();
            if (seq === blockedSeq) blockedDevices.value = list ?? [];
        } catch {
            // Notifications are best-effort.
        }
    };

    const refreshAll = withRefreshState(async () => {
        // Claim each collection before awaiting console info: SSE can arrive during that wait.
        await Promise.all([refreshDevices(), refreshNetworks(), refreshBlocked()]);
    });

    const stopSse = () => {
        if (sseUnsubscribe) {
            sseUnsubscribe();
            sseUnsubscribe = null;
        }
    };

    const stopFallbackPolling = () => {
        if (fallbackTask) {
            fallbackTask.stop();
            fallbackTask = null;
        }
    };

    const startFallbackPolling = () => {
        if (stopped || fallbackTask) return;
        let fallbackPollCount = 0;
        const task = new Utils.PeriodicTask(async () => {
            if (fallbackTask !== task) return;
            await refreshAll(false);
            if (fallbackTask === task && ++fallbackPollCount > 1) fallbackTick.value++;
        }, 2000);
        fallbackTask = task;
        task.start();
    };

    const start = () => {
        stopped = false;
        void ensureConsoleInfo();
        void loadPublicInfo();

        stopSse();
        stopFallbackPolling();
        connectionState.value = 'connecting';

        const current = session;
        let everOpened = false;
        const applyEvent = (data: Partial<WorkspaceSnapshotEvent> = {}) => {
            if (current !== session) return;
            everOpened = true;
            connectionState.value = 'live';
            stopFallbackPolling();
            if ('machines' in data) {
                devicesSeq++;
                devices.value = (data.machines ?? []).map(Utils.buildDeviceInfo);
                summary.value = data.summary ?? { device_count: devices.value.length };
                devicesError.value = false;
                devicesRevision.value++;
            }
            if ('networks' in data) {
                networksSeq++;
                networks.value = data.networks ?? [];
                networksError.value = false;
                networksRevision.value++;
            }
            if ('blocked' in data) {
                blockedSeq++;
                blockedDevices.value = data.blocked ?? [];
            }
        };
        sseUnsubscribe = api.subscribe_workspace_events({
            onOpen: applyEvent,
            onSnapshot: applyEvent,
            onMachines: applyEvent,
            onNetworks: applyEvent,
            onBlocked: applyEvent,
            onError: (_event, info) => {
                if (current !== session) return;
                const terminalClosed = info?.closed === true;
                if (!everOpened || terminalClosed) {
                    // SSE endpoint unavailable (older server, proxy without SSE,
                    // REST-only test fixture) or browser transitioned EventSource
                    // to terminal CLOSED (e.g. HTTP 401/403 after session expiry):
                    // dispose the dead stream and switch to authenticated REST
                    // polling (which also triggers 401 redirect to login if the
                    // session is invalid).
                    stopSse();
                    connectionState.value = 'fallback';
                    startFallbackPolling();
                } else {
                    connectionState.value = 'reconnecting';
                }
            },
        });
    };

    const stop = () => {
        stopped = true;
        session++;
        devicesSeq++;
        networksSeq++;
        blockedSeq++;
        consoleInfoPromise = null;
        manualRefreshes = 0;
        refreshing.value = false;
        stopSse();
        stopFallbackPolling();
    };

    const reset = () => {
        stop();
        consoleInfo.value = null;
        publicInfo.value = null;
        summary.value = undefined;
        devices.value = undefined;
        networks.value = undefined;
        blockedDevices.value = [];
        devicesError.value = false;
        networksError.value = false;
        connectionState.value = 'connecting';
    };

    return {
        connectionState,
        consoleInfo,
        publicInfo,
        centralEnabled,
        summary,
        devices,
        networks,
        blockedDevices,
        devicesError,
        networksError,
        loadError,
        refreshing,
        devicesRevision,
        networksRevision,
        fallbackTick,
        start,
        stop,
        reset,
        ensureConsoleInfo,
        refreshAll,
        refreshDevices,
        refreshNetworks,
        refreshBlocked,
    };
}

export function useLiveStore(): WorkspaceLiveStore | undefined {
    return inject(LIVE_STORE_KEY, undefined);
}
