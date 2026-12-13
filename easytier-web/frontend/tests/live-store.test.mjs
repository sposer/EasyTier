import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';

let vite;
let createWorkspaceLiveStore;

before(async () => {
    vite = await createServer({
        root: fileURLToPath(new URL('..', import.meta.url)),
        server: { middlewareMode: true }, appType: 'custom', logLevel: 'silent',
    });
    ({ createWorkspaceLiveStore } = await vite.ssrLoadModule('/src/modules/live-store.ts'));
});

after(() => vite?.close());

function setup(t, overrides = {}) {
    const streams = [];
    const store = createWorkspaceLiveStore({
        get_console_info: async () => ({ webhook_auth: false }),
        get_public_info: async () => ({}),
        get_summary: async () => ({ device_count: 0 }),
        list_machines: async () => [],
        list_networks: async () => [],
        list_blocked_devices: async () => [],
        subscribe_workspace_events(handlers) {
            streams.push(handlers);
            return () => {};
        },
        ...overrides,
    });
    store.start();
    t.after(store.stop);
    return { store, streams };
}

const snapshot = {
    machines: [{ info: { hostname: 'live' } }],
    networks: [{ network_name: 'live' }],
    blocked: [{ attempt_count: 3 }],
};

test('snapshot supersedes pending REST data for every collection', async (t) => {
    const gate = Promise.withResolvers();
    const { store, streams } = setup(t, {
        list_machines: () => gate.promise,
        list_networks: () => gate.promise,
        list_blocked_devices: () => gate.promise,
    });
    await store.ensureConsoleInfo();
    const refresh = store.refreshAll(true);
    await new Promise(setImmediate);
    streams[0].onSnapshot(snapshot);
    gate.resolve([]);
    await refresh;
    assert.equal(store.summary.value.device_count, 1);
    assert.equal(store.devices.value[0].hostname, 'live');
    assert.deepEqual(store.networks.value, snapshot.networks);
    assert.deepEqual(store.blockedDevices.value, snapshot.blocked);
    assert.equal(store.devicesRevision.value, 1);
    assert.equal(store.networksRevision.value, 1);
    assert.equal(store.refreshing.value, false);
});

test('partial events retire only their own pending results, including failures', async (t) => {
    const gate = Promise.withResolvers();
    const { store, streams } = setup(t, {
        get_summary: () => gate.promise,
        list_networks: () => gate.promise,
        list_blocked_devices: async () => [{ attempt_count: 1 }],
    });
    const refresh = store.refreshAll();
    await new Promise(setImmediate);
    streams[0].onMachines({ machines: snapshot.machines });
    streams[0].onNetworks({ networks: snapshot.networks });
    gate.reject(new Error('obsolete'));
    await refresh;
    assert.equal(store.loadError.value, false);
    assert.equal(store.summary.value.device_count, 1);
    assert.deepEqual(store.blockedDevices.value, [{ attempt_count: 1 }]);

    const blocked = store.refreshBlocked();
    streams[0].onBlocked({ blocked: snapshot.blocked });
    await blocked;
    assert.deepEqual(store.blockedDevices.value, snapshot.blocked);
    await store.refreshBlocked();
    assert.deepEqual(store.blockedDevices.value, [{ attempt_count: 1 }]);
});

for (const action of ['stop', 'reset']) {
    test(`${action} isolates a restarted store from old requests and callbacks`, async (t) => {
        const oldInfo = Promise.withResolvers();
        const oldMachines = Promise.withResolvers();
        let first = true;
        const { store, streams } = setup(t, {
            get_console_info: () => first ? oldInfo.promise : Promise.resolve({ webhook_auth: true }),
            list_machines: () => oldMachines.promise,
        });
        const devices = store.refreshDevices(true);
        const networks = store.refreshNetworks();
        store[action]();
        assert.equal(store.refreshing.value, false);
        first = false;
        store.start();
        oldInfo.resolve({ webhook_auth: false });
        oldMachines.resolve([]);
        streams[0].onSnapshot(snapshot);
        await Promise.all([devices, networks, store.ensureConsoleInfo()]);
        assert.equal(store.centralEnabled.value, false);
        assert.equal(store.devices.value, undefined);
        assert.equal(store.networks.value, undefined);
        assert.equal(store.connectionState.value, 'connecting');
    });
}
