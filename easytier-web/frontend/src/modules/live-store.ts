import { computed, inject, ref, type ComputedRef, type InjectionKey, type Ref } from 'vue';
import { Utils } from 'easytier-frontend-lib';
import type ApiClient from './api';
import type {
    BlockedDevice,
    CentralNetworkSummary,
    ConsoleInfo,
    PublicInfo,
    Summary,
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
    let fallbackPollCount = 0;

    const ensureConsoleInfo = async (): Promise<ConsoleInfo | null> => {
        if (consoleInfo.value) return consoleInfo.value;
        if (!consoleInfoPromise) {
            consoleInfoPromise = api.get_console_info()
                .then((info) => {
                    if (!stopped) consoleInfo.value = info;
                    return info;
                })
                .catch((error) => {
                    console.error('Failed to load console info', error);
                    return null;
                })
                .finally(() => {
                    consoleInfoPromise = null;
                });
        }
        return consoleInfoPromise;
    };

    const loadPublicInfo = async (): Promise<void> => {
        try {
            const info = await api.get_public_info();
            if (!stopped) publicInfo.value = info;
        } catch {
            // Optional metadata endpoint; downloads page falls back to /releases.
        }
    };

    const refreshDevices = async (manual = false): Promise<void> => {
        if (manual) refreshing.value = true;
        const seq = ++devicesSeq;
        try {
            const [summaryResult, machinesResult] = await Promise.allSettled([
                api.get_summary(),
                api.list_machines(),
            ]);
            if (stopped || seq !== devicesSeq) return;
            if (summaryResult.status === 'fulfilled') {
                summary.value = summaryResult.value;
            }
            if (machinesResult.status === 'fulfilled') {
                devices.value = (machinesResult.value ?? []).map(Utils.buildDeviceInfo);
                if (summaryResult.status === 'rejected') {
                    summary.value = { device_count: devices.value.length };
                }
            }
            devicesError.value = summaryResult.status === 'rejected' || machinesResult.status === 'rejected';
            if (machinesResult.status === 'fulfilled') {
                devicesRevision.value++;
            }
        } finally {
            if (manual && !stopped) refreshing.value = false;
        }
    };

    const refreshNetworks = async (manual = false): Promise<void> => {
        if (manual) refreshing.value = true;
        const info = await ensureConsoleInfo();
        if (stopped || info?.webhook_auth !== false) {
            if (manual && !stopped) refreshing.value = false;
            return;
        }
        const seq = ++networksSeq;
        try {
            const list = await api.list_networks();
            if (stopped || seq !== networksSeq) return;
            networks.value = list ?? [];
            networksError.value = false;
            networksRevision.value++;
        } catch (error) {
            if (!stopped && seq === networksSeq) {
                networksError.value = true;
            }
            console.error('Failed to refresh networks', error);
        } finally {
            if (manual && !stopped) refreshing.value = false;
        }
    };

    const refreshBlocked = async (): Promise<void> => {
        const info = await ensureConsoleInfo();
        if (stopped || info?.webhook_auth !== false) return;
        try {
            const list = await api.list_blocked_devices();
            if (!stopped) blockedDevices.value = list ?? [];
        } catch {
            // Notifications are best-effort.
        }
    };

    const refreshAll = async (manual = false): Promise<void> => {
        if (manual) refreshing.value = true;
        try {
            const info = await ensureConsoleInfo();
            if (stopped) return;
            const tasks: Promise<void>[] = [refreshDevices(false)];
            if (info?.webhook_auth === false) {
                tasks.push(refreshNetworks(false), refreshBlocked());
            }
            await Promise.all(tasks);
        } finally {
            if (manual && !stopped) refreshing.value = false;
        }
    };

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
        fallbackPollCount = 0;
        fallbackTask = new Utils.PeriodicTask(async () => {
            if (stopped) return;
            await refreshAll(false);
            if (!stopped) {
                fallbackPollCount++;
                if (fallbackPollCount > 1) {
                    fallbackTick.value++;
                }
            }
        }, 2000);
        fallbackTask.start();
    };

    const start = () => {
        stopped = false;
        void ensureConsoleInfo();
        void loadPublicInfo();

        stopSse();
        stopFallbackPolling();
        connectionState.value = 'connecting';

        let everOpened = false;
        sseUnsubscribe = api.subscribe_workspace_events({
            onOpen: () => {
                if (stopped) return;
                everOpened = true;
                connectionState.value = 'live';
                stopFallbackPolling();
            },
            onSnapshot: (data) => {
                if (stopped) return;
                everOpened = true;
                connectionState.value = 'live';
                stopFallbackPolling();
                const machineItems = (data.machines ?? []).map(Utils.buildDeviceInfo);
                summary.value = data.summary ?? { device_count: machineItems.length };
                devices.value = machineItems;
                networks.value = data.networks ?? [];
                blockedDevices.value = data.blocked ?? [];
                devicesError.value = false;
                networksError.value = false;
                devicesRevision.value++;
                networksRevision.value++;
            },
            onMachines: (data) => {
                if (stopped) return;
                everOpened = true;
                connectionState.value = 'live';
                const machineItems = (data.machines ?? []).map(Utils.buildDeviceInfo);
                summary.value = data.summary ?? { device_count: machineItems.length };
                devices.value = machineItems;
                devicesError.value = false;
                devicesRevision.value++;
            },
            onNetworks: (data) => {
                if (stopped) return;
                everOpened = true;
                connectionState.value = 'live';
                networks.value = data.networks ?? [];
                networksError.value = false;
                networksRevision.value++;
            },
            onBlocked: (data) => {
                if (stopped) return;
                everOpened = true;
                connectionState.value = 'live';
                blockedDevices.value = data.blocked ?? [];
            },
            onError: (_event, info) => {
                if (stopped) return;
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
        stopSse();
        stopFallbackPolling();
    };

    const reset = () => {
        consoleInfo.value = null;
        summary.value = undefined;
        devices.value = undefined;
        networks.value = undefined;
        blockedDevices.value = [];
        devicesError.value = false;
        networksError.value = false;
        refreshing.value = false;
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
