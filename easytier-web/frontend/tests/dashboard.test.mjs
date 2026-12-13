import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright';
import { networkDashboardTests } from './dashboard/networks.mjs';

const base = process.env.WEB_TEST_URL || 'http://127.0.0.1:5198';
const screenshotDir = process.env.WEB_SCREENSHOT_DIR;
let browser;
let server;

before(async () => {
    if (!process.env.WEB_TEST_URL) {
        server = spawn(process.execPath, ['node_modules/vite/bin/vite.js', 'preview', '--host', '127.0.0.1', '--port', '5198', '--strictPort'], { stdio: 'pipe' });
        for (let i = 0; i < 100; i++) {
            if (server.exitCode !== null) throw new Error('Vite exited before starting');
            if (await fetch(base).then(r => r.ok).catch(() => false)) break;
            await delay(100);
        }
    }
    browser = await chromium.launch({
        headless: true,
        executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || undefined,
    });
    if (screenshotDir) await mkdir(screenshotDir, { recursive: true });
});

after(async () => {
    await browser?.close();
    server?.kill();
});

const uuid = n => ({ part1: 0, part2: 0, part3: 0, part4: n });
const id = n => `00000000-0000-0000-0000-${n.toString(16).padStart(12, '0')}`;

function fixture() {
    const machines = ['Amsterdam gateway', 'Build server', 'Office workstation', 'Storage node', 'Travel laptop', 'Windows desktop'].map((hostname, i) => ({
        client_url: `tcp://192.0.2.${i + 10}:11010`,
        info: { hostname, machine_id: uuid(i + 1), easytier_version: '2.4.5', report_time: '2026-09-13 12:00:00', running_network_instances: i === 0 ? [uuid(100)] : [] },
        location: { country: 'Netherlands', region: '', city: 'Amsterdam' },
        networks: [],
    }));
    const networks = ['Engineering', 'Home lab', 'Office network'].map((display_name, i) => ({
        network_id: `network-${i}`, display_name, network_name: `team-${i}`, networking_method: i === 0 ? 'Gateway' : 'Manual',
        online_member_count: 1, member_count: 2, network_secret: 'test-secret', peer_urls: i === 0 ? [] : ['tcp://192.0.2.1:11010'],
    }));
    const members = [{ member_id: id(101), device_id: id(1), hostname: 'Amsterdam gateway', hostname_override: null, virtual_ipv4: '10.126.126.1', online: true, running: true, version: '2.4.5', error_msg: null, runtime_virtual_ipv4: '10.126.126.1' }];
    return { machines, networks, members, memberConfig: {}, aclPolicy: { default_action: 'allow', rules: [] }, credentials: [], temporaryPeers: [], nodeRoutes: [], nodePeers: [], nodeAclStats: [], loggerConfig: { level: 'INFO' }, shares: [], writes: [], requests: [], failures: new Set(), gatewayDelay: 0, gatewayEnabled: true, gatewayRelayData: true, configServerHost: null };
}

async function open(t, route = '/h', options = {}, configure = () => {}) {
    const state = fixture();
    configure(state);
    const context = await browser.newContext({ viewport: { width: 1440, height: 960 }, ...options });
    t.after(() => context.close());
    await context.addInitScript(() => localStorage.setItem('lang', 'en'));
    if (state.noRandomUUID) {
        await context.addInitScript(() => {
            // Remote HTTP exposes getRandomValues but not randomUUID.
            Object.defineProperty(crypto, 'randomUUID', { value: undefined });
            const getRandomValues = crypto.getRandomValues.bind(crypto);
            window.secureRandomCalls = 0;
            crypto.getRandomValues = values => {
                window.secureRandomCalls++;
                return getRandomValues(values);
            };
        });
    }
    if (state.initScript) {
        await context.addInitScript(state.initScript);
    }
    const page = await context.newPage();
    page.setDefaultTimeout(10000);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    t.after(() => assert.deepEqual(errors, [], 'no uncaught browser errors'));
    await page.route('**/api_meta.js', route => route.fulfill({
        contentType: 'text/javascript',
        body: `window.apiMeta = ${JSON.stringify({ api_host: state.apiHost ?? '' })};`,
    }));
    await page.route('**/api/v1/**', async route => {
        const request = route.request();
        const path = new URL(request.url()).pathname.replace('/api/v1', '');
        const method = request.method();
        const payload = request.postDataJSON();
        state.requests.push({ path, method });
        if (method !== 'GET') state.writes.push({ path, method, payload });
        if (state.failures.has(path)) return route.fulfill({ status: 503, json: { message: 'Test unavailable' } });
        if (state.beforeRoute) await state.beforeRoute(path, method);
        if (path === '/events' && state.sseBody) {
            return route.fulfill({
                status: 200,
                contentType: 'text/event-stream',
                headers: { 'cache-control': 'no-cache' },
                body: state.sseBody,
            });
        }
        let result = {};
        if (path === '/public-info') result = state.publicInfo ?? { version: '2.4.5', registration_enabled: true, oidc_enabled: false, downloads_base_url: '/releases' };
        else if (path === '/auth/check_login_status') result = { logged_in: state.loggedIn ?? true };
        else if (path === '/shares' && method === 'POST') {
            const code = `sh-${state.shares.length + 1}`;
            const created = {
                code,
                kind: payload.kind,
                name: payload.name ?? null,
                created_at: new Date().toISOString(),
                expires_at: new Date(Date.now() + (payload.ttl_seconds ?? 600) * 1000).toISOString(),
                max_uses: payload.max_uses ?? 5,
                remaining_uses: payload.max_uses ?? 5,
            };
            state.shares.push(created);
            return route.fulfill({ status: 201, json: created });
        } else if (path === '/shares' && method === 'GET') {
            result = { shares: state.shares };
        } else if (/^\/shares\/[^/]+$/.test(path) && method === 'DELETE') {
            const code = path.split('/').at(-1);
            state.shares = state.shares.filter(s => s.code !== code);
            return route.fulfill({ status: 204, body: '' });
        } else if (path === '/summary') result = { device_count: state.machines.length };
        else if (path === '/console-info') result = { username: 'test-user', config_server_protocol: 'udp', config_server_port: 22020, config_server_host: state.configServerHost, webhook_auth: state.externalConsole ?? false };
        else if (path === '/machines') result = { machines: state.machines };
        else if (path === '/networks/gateway-info') {
            await delay(state.gatewayDelay);
            result = { enabled: state.gatewayEnabled, peer_url: 'tcp://192.0.2.1:11010', relay_data: state.gatewayRelayData };
        } else if (path === '/networks') {
            if (method === 'POST') {
                result = { ...payload.settings, network_id: `created-${state.networks.length}`, network_secret: payload.network_secret ?? 'new-secret', member_count: 0, online_member_count: 0 };
                state.networks.push(result);
            } else result = { networks: state.networks };
        } else if (/^\/networks\/[^/]+$/.test(path)) {
            const network = state.networks.find(n => n.network_id === path.split('/')[2]);
            if (method === 'PATCH') Object.assign(network, payload.settings, payload.network_secret ? { network_secret: payload.network_secret } : {});
            if (method === 'DELETE') state.networks = state.networks.filter(n => n !== network);
            result = network ?? {};
        } else if (path.endsWith('/acl-policy')) {
            if (method === 'PUT') state.aclPolicy = payload;
            result = { policy: state.aclPolicy };
        } else if (/^\/networks\/[^/]+\/members$/.test(path)) {
            if (method === 'POST') payload.device_ids.forEach(device_id => state.members.push({ device_id, hostname: 'Added device', online: true }));
            result = { members: state.members, temporary_peers: state.temporaryPeers };
        } else if (/^\/networks\/[^/]+\/members\/[^/]+\/config$/.test(path)) {
            if (method === 'PUT') state.memberConfig = payload.config;
            result = method === 'GET' ? state.memberConfig : state.members[0];
        } else if (/^\/networks\/[^/]+\/members\//.test(path)) {
            const member = state.members.find(m => m.device_id === path.split('/').at(-1));
            if (method === 'PATCH') Object.assign(member, payload);
            if (method === 'DELETE') state.members = state.members.filter(m => m !== member);
            result = member ?? {};
        } else if (/^\/networks\/[^/]+\/credentials$/.test(path)) {
            result = { credentials: state.credentials };
        } else if (path.endsWith('/proxy-rpc')) {
            if (payload.method_name === 'list_route') result = { routes: state.nodeRoutes };
            else if (payload.method_name === 'list_peer') result = { peer_infos: state.nodePeers };
            else if (payload.method_name === 'get_acl_stats') result = { acl_stats: { rules: state.nodeAclStats } };
            else if (payload.method_name === 'get_logger_config') result = state.loggerConfig;
            else if (payload.method_name === 'set_logger_config') state.loggerConfig = { level: ['DISABLED', 'ERROR', 'WARNING', 'INFO', 'DEBUG', 'TRACE'][payload.payload.level] };
            else if (payload.method_name === 'show_node_info') result = { node_info: { config: '[instance]\nname = "Engineering"' } };
        } else if (/\/machines\/[^/]+\/networks$/.test(path)) result = { running_inst_ids: [uuid(100)], disabled_inst_ids: [] };
        else if (path.endsWith('/networks/metas')) result = { metas: { [id(100)]: { network_name: 'Engineering', config_permission: 7 } } };
        else if (path.includes('/networks/info/')) result = { info: { map: { [id(100)]: { error_msg: 'Test device is reconnecting' } } } };
        else if (path.includes('/networks/config/')) result = { instance_id: id(100), network_name: 'Engineering', hostname: 'Amsterdam gateway', networking_method: 'Standalone' };
        await route.fulfill({ json: result });
    });
    const gatewayReady = state.waitForGateway
        ? page.waitForResponse(response => response.url().endsWith('/networks/gateway-info')).then(response => response.finished())
        : undefined;
    await page.goto(`${base}/#${route}`);
    await page.locator('.console-page').waitFor();
    await gatewayReady;
    return { page, state, context };
}

async function refresh(page) {
    await page.getByRole('button', { name: 'Refresh', exact: true }).click();
}

test('overview uses real counts and recovers from partial refresh failures', async t => {
    const { page, state } = await open(t);
    await page.waitForFunction(() => document.querySelectorAll('.summary-value')[2]?.textContent.trim() === '3');
    assert.deepEqual(await page.locator('.summary-value').allTextContents().then(values => values.map(s => s.trim())), ['6', '0', '3', '1']);
    state.machines[0].online = true;
    await refresh(page);
    await page.waitForFunction(() => document.querySelectorAll('.summary-value')[1]?.textContent.trim() === '1');
    assert.equal(await page.locator('.overview-columns section').first().locator('.preview-row').count(), 5);
    state.failures.add('/networks');
    state.machines.pop();
    await refresh(page);
    await page.getByText('Unable to refresh data.', { exact: false }).waitFor();
    assert.equal((await page.locator('.summary-value').nth(2).textContent()).trim(), '3');
    await page.waitForFunction(() => document.querySelector('.summary-value')?.textContent.trim() === '5');
    state.failures.clear();
    state.networks.pop();
    await page.waitForFunction(() => document.querySelectorAll('.summary-value')[2]?.textContent.trim() === '2');
    assert.equal(await page.getByText('Unable to refresh data.', { exact: false }).count(), 0);
});

test('enrollment command uses the console info response', async t => {
    const { page } = await open(t);
    await page.getByRole('button', { name: 'Device Enrollment', exact: true }).click();
    await page.getByText('easytier-core --config-server udp://127.0.0.1:22020/test-user').waitFor();
});

for (const [apiHost, expectedUrlArg] of [
    ['https://api.example.test:8443/', 'udp://api.example.test:22020/test-user'],
    ['http://[2001:db8::1]:8848/', "'udp://[2001:db8::1]:22020/test-user'"],
    ['.', 'udp://127.0.0.1:22020/test-user'],
]) {
    test(`enrollment command uses the configured API hostname for ${apiHost}`, async t => {
        const { page } = await open(t, '/h', {}, state => { state.apiHost = apiHost; });
        await page.getByRole('button', { name: 'Device Enrollment', exact: true }).click();
        await page.getByText(`easytier-core --config-server ${expectedUrlArg}`).waitFor();
    });
}

for (const [configured, expected] of [
    ['et.example.com', 'udp://et.example.com:22020'],
    ['et.example.com:8443', 'udp://et.example.com:8443'],
    ['udp://et.example.com', 'udp://et.example.com:22020'],
    ['tcp://et.example.com:11010', 'tcp://et.example.com:11010'],
]) {
    test(`enrollment command advertises the configured config server address ${configured}`, async t => {
        const { page } = await open(t, '/h', {}, state => { state.configServerHost = configured; });
        await page.getByRole('button', { name: 'Device Enrollment', exact: true }).click();
        await page.getByText(`easytier-core --config-server ${expected}/test-user`).waitFor();
    });
}

test('device search, sort, expansion and routed drawer survive reload and history', async t => {
    const { page } = await open(t, '/h/deviceList');
    const table = page.locator('.desktop-list');
    await table.getByRole('button', { name: 'Amsterdam gateway', exact: true }).waitFor();
    await page.getByRole('textbox', { name: 'Search name or address' }).fill('192.0.2.10');
    assert.equal(await table.locator('tbody > tr').count(), 1);
    await page.getByRole('textbox', { name: 'Search name or address' }).fill('');
    // 无静态 sortField：离线排最后的预排序是默认视图；点击 hostname 列头一次升序、再点一次降序
    await page.getByRole('columnheader', { name: 'Hostname' }).click(); // 升序
    await page.getByRole('columnheader', { name: 'Hostname' }).click(); // 降序
    assert.match(await table.locator('tbody > tr').first().textContent(), /Windows desktop/);
    await table.locator('tbody > tr').first().getByRole('button').first().click();
    await table.locator('.device-details').waitFor();
    await table.getByRole('button', { name: 'Amsterdam gateway', exact: true }).click();
    await page.locator('.console-device-drawer').waitFor();
    assert.ok(page.url().endsWith(`/device/${id(1)}/${id(100)}`));
    await page.reload();
    await page.locator('.console-device-drawer h2').filter({ hasText: 'Amsterdam gateway' }).waitFor();
    await page.keyboard.press('Escape');
    await page.waitForURL('**/#/h/deviceList');
    await page.goBack();
    await page.locator('.console-device-drawer').waitFor();
});

test('device drawer loads join sources on demand and starts the network on the selected device', async t => {
    const { page, state } = await open(t, `/h/deviceList/device/${id(2)}`, { viewport: { width: 390, height: 844 } }, state => {
        state.machines[0].online = true;
        state.machines[1].online = true;
    });
    const sourcePath = `/machines/${id(1)}/networks/metas`;
    const toolbar = page.locator('.console-device-drawer .network-header');
    await toolbar.waitFor();
    assert.ok(!state.requests.some(r => r.path === sourcePath));
    await toolbar.getByRole('button', { name: 'Join Network' }).click();
    const dialog = page.getByRole('dialog', { name: 'Join Network', exact: true });
    const source = dialog.getByRole('listitem').filter({ hasText: 'Amsterdam gateway' });
    await source.getByText('Engineering').waitFor();
    assert.equal(state.requests.filter(r => r.path === sourcePath).length, 1);
    assert.ok(await dialog.getByRole('checkbox').isChecked());
    await dialog.getByRole('textbox').fill('not a configuration');
    await dialog.getByRole('button', { name: 'Join & Run' }).last().click();
    await dialog.getByRole('alert').waitFor();
    await source.getByRole('button', { name: 'Join & Run' }).click();
    await dialog.waitFor({ state: 'hidden' });
    const { config, save } = state.writes.find(w => w.path === `/machines/${id(2)}/networks` && w.method === 'POST').payload;
    assert.equal(save, true);
    assert.equal(config.hostname, 'Build server');
    assert.equal(config.network_name, 'Engineering');
    assert.notEqual(config.instance_id, id(100));
    await page.waitForURL(`**/device/${id(2)}/${config.instance_id}`);
});

test('device list card view toggle renders cards and persists across reload', async t => {
    const { page } = await open(t, '/h/deviceList');
    const table = page.locator('.desktop-list');
    await table.getByRole('button', { name: 'Amsterdam gateway', exact: true }).waitFor();
    assert.equal(await page.locator('.device-card').count(), 0);
    await page.locator('.view-toggle .pi-th-large').click();
    await page.locator('.device-card').first().waitFor();
    assert.equal(await page.locator('.device-card').count(), 6);
    assert.equal(await table.count(), 0);
    await page.reload();
    await page.locator('.device-card').first().waitFor();
    assert.equal(await page.locator('.device-card').count(), 6);
    await page.locator('.view-toggle .pi-table').click();
    await table.getByRole('button', { name: 'Amsterdam gateway', exact: true }).waitFor();
    assert.equal(await table.locator('tbody > tr').count(), 6);
});

test('network creation retains gateway and advanced standalone modes', async t => {
    const { page, state } = await open(t, '/h/networks');
    await page.locator('.desktop-list').getByRole('button', { name: 'Engineering', exact: true }).waitFor();
    await page.getByRole('textbox', { name: 'Search networks' }).fill('no-match');
    await page.getByText('No matching results', { exact: true }).waitFor();
    await page.getByRole('button', { name: 'Clear search' }).click();
    await page.getByRole('button', { name: 'Create Network', exact: true }).click();
    await page.getByRole('dialog').getByText('Secure Mode', { exact: true }).waitFor();
    await page.getByRole('dialog').locator('label[for="create-secure-mode"] + .pi-question-circle').hover();
    await page.getByText('Noise encrypted handshakes with identity verification; enables temporary credentials. Member instances restart on change').waitFor();
    await page.locator('#network-display-name').fill('Research');
    await page.getByRole('dialog').getByRole('button', { name: 'Confirm', exact: true }).click();
    await page.waitForURL('**/networks/created-*');
    assert.equal(state.writes.find(w => w.path === '/networks')?.payload.settings.networking_method, 'Gateway');
    assert.equal(Object.hasOwn(state.writes.find(w => w.path === '/networks').payload, 'network_secret'), false, 'an empty secret is generated by the server');
    await page.getByRole('button', { name: 'Back to networks' }).click();
    await page.getByRole('button', { name: 'Create Network', exact: true }).click();
    await page.getByRole('dialog').getByRole('button', { name: /Advanced/ }).click();
    await page.getByRole('dialog').locator('.p-button-danger:visible').click();
    await page.locator('#network-display-name').fill('Isolated lab');
    const confirmButton = page.getByRole('dialog').getByRole('button', { name: 'Confirm', exact: true });
    assert.equal(await confirmButton.isDisabled(), true, 'empty initial nodes must block submit until Standalone is explicitly enabled');
    await page.getByRole('dialog').locator('.p-message-warn').waitFor();
    await page.locator('#initial-nodes-standalone').check();
    await page.getByRole('dialog').locator('.p-message-warn').waitFor();
    assert.equal(await confirmButton.isDisabled(), false);
    await confirmButton.click();
    await page.waitForURL('**/networks/created-*');
    assert.equal(state.writes.filter(w => w.path === '/networks').at(-1).payload.settings.networking_method, 'Standalone');
});

test('network secrets can be entered on creation and edited in settings', async t => {
    const { page, state } = await open(t, '/h/networks');
    await page.getByRole('button', { name: 'Create Network', exact: true }).click();
    await page.locator('#network-display-name').fill('Custom secret');
    await page.locator('#create-network-secret').fill('  my-secret  ');
    await page.getByRole('dialog').getByRole('button', { name: 'Confirm', exact: true }).click();
    await page.waitForURL('**/networks/created-*');
    assert.equal(state.writes.find(w => w.path === '/networks').payload.network_secret, 'my-secret');

    const networkId = state.networks.at(-1).network_id;
    const save = async () => {
        const saved = page.waitForResponse(r => r.url().endsWith(`/networks/${networkId}`) && r.request().method() === 'PATCH');
        await page.getByRole('button', { name: 'Save', exact: true }).click();
        await (await saved).finished();
        return state.writes.filter(w => w.method === 'PATCH').at(-1).payload;
    };
    await page.getByRole('tab', { name: 'Settings', exact: true }).click();
    const secret = page.locator('#settings-network-secret');
    assert.equal(await secret.inputValue(), 'my-secret');
    await page.locator('#settings-display-name').fill('Renamed');
    assert.equal(Object.hasOwn(await save(), 'network_secret'), false, 'an unchanged secret is not resent');
    await secret.fill(' changed-secret ');
    assert.equal((await save()).network_secret, 'changed-secret');
    assert.equal(state.networks.at(-1).network_secret, 'changed-secret');
    await page.waitForFunction(() => document.querySelector('#settings-network-secret')?.value === 'changed-secret');
    assert.equal(Object.hasOwn(await save(), 'network_secret'), false, 'the saved secret becomes the new baseline');
});

for (const action of ['creation', 'settings']) {
    test(`network ${action} supports all initial-node protocols and preserves URLs`, async t => {
        const { page, state } = await open(t, action === 'creation' ? '/h/networks' : '/h/networks/network-1', {}, state => {
            state.gatewayEnabled = false;
            state.networks[1].peer_urls = [];
            state.networks[1].networking_method = 'Standalone';
        });
        if (action === 'creation') {
            await page.getByRole('button', { name: 'Create Network', exact: true }).click();
            await page.locator('#network-display-name').fill('Peer protocols');
        } else {
            await page.getByRole('tab', { name: 'Settings', exact: true }).click();
        }

        const peers = [
            'tcp://peers.example:11010',
            'udp://peers.example:11010',
            'wg://peers.example:11011',
            'ws://peers.example:11011/peers',
            'wss://peers.example:11012/peers',
            'quic://peers.example:11012',
            'faketcp://peers.example:11013',
            'http://peers.example:80/peers',
            'https://peers.example:443/peers',
            'txt://peers.example',
            'srv://_easytier._tcp.peers.example',
        ];
        const nodes = page.locator(action === 'creation' ? '#initial-nodes' : '#settings-initial-nodes');
        for (const peer of peers) {
            const url = new URL(peer);
            const protocol = url.protocol.slice(0, -1);
            await nodes.getByText('Add Initial Node', { exact: true }).click();
            const row = nodes.locator('.url-input-full').last();
            await row.locator('.p-autocomplete-dropdown').click();
            const options = page.locator(`#${await row.getByRole('combobox').getAttribute('aria-controls')}`);
            await options.getByRole('option', { name: protocol, exact: true }).click();
            await row.locator('input.grow').first().fill(url.hostname);
            if (url.pathname) await row.getByPlaceholder('/mypath').fill(url.pathname);
            assert.equal(await row.getByRole('spinbutton').count(), ['txt', 'srv'].includes(protocol) ? 0 : 1);
        }

        if (action === 'creation') {
            await page.getByRole('dialog').getByRole('button', { name: 'Confirm', exact: true }).click();
            await page.waitForURL('**/networks/created-*');
        } else {
            const saved = page.waitForResponse(response => response.request().method() === 'PATCH');
            await page.getByRole('button', { name: 'Save', exact: true }).click();
            await saved;
        }
        let settings = state.writes.at(-1).payload.settings;
        assert.equal(settings.networking_method, 'Manual');
        assert.deepEqual(settings.peer_urls, peers);

        await page.reload();
        await page.getByRole('tab', { name: 'Settings', exact: true }).click();
        const saved = page.waitForResponse(response => response.request().method() === 'PATCH');
        await page.getByRole('button', { name: 'Save', exact: true }).click();
        await saved;
        settings = state.writes.at(-1).payload.settings;
        assert.equal(settings.networking_method, 'Manual');
        assert.deepEqual(settings.peer_urls, peers);
    });
}

for (const [input, expected] of [
    [' 10.200.0.0 ', '10.200.0.0/24'],
    [' 10.200.0.0/16 ', '10.200.0.0/16'],
    ['   ', null],
]) {
    for (const gatewayEnabled of [true, false]) {
        test(`network creation normalizes virtual subnet ${JSON.stringify(input)} with gateway ${gatewayEnabled}`, async t => {
            const { page, state } = await open(t, '/h/networks', {}, state => {
                state.gatewayEnabled = gatewayEnabled;
                state.waitForGateway = true;
            });
            await page.getByRole('button', { name: 'Create Network', exact: true }).click();
            await page.locator('#network-display-name').fill('Subnet test');
            const subnet = page.locator('#network-cidr');
            await subnet.fill(input);
            await subnet.press('Tab');
            assert.equal(await subnet.inputValue(), expected ?? '');
            if (!gatewayEnabled) {
                await page.locator('#initial-nodes-standalone').check();
            }
            await page.getByRole('dialog').getByRole('button', { name: 'Confirm', exact: true }).click();
            await page.waitForURL('**/networks/created-*');
            const settings = state.writes.find(write => write.path === '/networks').payload.settings;
            assert.equal(settings.virtual_cidr, expected);
            assert.equal(settings.networking_method, gatewayEnabled ? 'Gateway' : 'Standalone');
            await page.getByRole('tab', { name: 'Settings', exact: true }).click();
            assert.equal(await page.locator('#settings-virtual-cidr').inputValue(), expected ?? '');
        });
    }
}

test('network settings normalize virtual subnets and preserve explicit masks and DHCP', async t => {
    const { page, state } = await open(t, '/h/networks/network-0');
    await page.getByRole('tab', { name: 'Settings', exact: true }).click();
    for (const [input, expected] of [
        [' 10.201.0.0 ', '10.201.0.0/24'],
        ['10.201.0.0/20', '10.201.0.0/20'],
        ['   ', null],
    ]) {
        const subnet = page.locator('#settings-virtual-cidr');
        await subnet.fill(input);
        await subnet.press('Tab');
        assert.equal(await subnet.inputValue(), expected ?? '');
        const saved = page.waitForResponse(response => response.url().endsWith('/networks/network-0') && response.request().method() === 'PATCH');
        await page.getByRole('button', { name: 'Save', exact: true }).click();
        await saved;
        assert.equal(state.writes.filter(write => write.method === 'PATCH').at(-1).payload.settings.virtual_cidr, expected);
        await page.getByText('Config Saved', { exact: true }).waitFor();
        await page.reload();
        await page.getByRole('tab', { name: 'Settings', exact: true }).click();
        assert.equal(await subnet.inputValue(), expected ?? '');
    }
});

test('PublicServer settings retain discovery mode when renamed or edited to the gateway URL', async t => {
    const { page, state } = await open(t, '/h/networks/network-0', {}, state => {
        Object.assign(state.networks[0], {
            networking_method: 'PublicServer',
            public_server_url: 'tcp://public.example:11010',
        });
    });
    await page.getByRole('tab', { name: 'Settings', exact: true }).click();
    await page.locator('#settings-display-name').fill('Public network');
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await page.getByRole('heading', { name: 'Public network', exact: true }).waitFor();
    let settings = state.writes.filter(w => w.method === 'PATCH').at(-1).payload.settings;
    assert.equal(settings.networking_method, 'PublicServer');
    assert.equal(settings.public_server_url, 'tcp://public.example:11010');
    assert.deepEqual(settings.peer_urls, []);

    await page.locator('#settings-initial-nodes .url-input-full input.grow').fill('192.0.2.1');
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await page.waitForResponse(response => response.request().method() === 'GET' && response.url().endsWith('/networks/network-0'));
    settings = state.writes.filter(w => w.method === 'PATCH').at(-1).payload.settings;
    assert.equal(settings.networking_method, 'PublicServer');
    assert.equal(settings.public_server_url, 'tcp://192.0.2.1:11010');
    assert.deepEqual(settings.peer_urls, []);
});

test('network tabs preserve gateway settings and unsaved input across polling', async t => {
    const { page, state } = await open(t, '/h/networks/network-0');
    await page.getByRole('tab', { name: 'Settings', exact: true }).click();
    await page.locator('#settings-display-name').fill('Engineering draft');
    const count = state.requests.filter(r => r.path === '/networks/network-0').length;
    for (let i = 0; i < 50 && state.requests.filter(r => r.path === '/networks/network-0').length <= count; i++) await delay(100);
    assert.ok(state.requests.filter(r => r.path === '/networks/network-0').length > count, 'polling continues');
    assert.equal(await page.locator('#settings-display-name').inputValue(), 'Engineering draft');
    await page.getByRole('tab', { name: 'Members', exact: true }).click();
    await page.locator('.desktop-list').getByText('Running', { exact: true }).waitFor();
    await page.getByRole('tab', { name: 'Settings', exact: true }).click();
    assert.equal(await page.locator('#settings-display-name').inputValue(), 'Engineering draft');
    await page.locator('#regenerate-secret').check();
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await page.getByRole('heading', { name: 'Engineering draft' }).waitFor();
    const saved = state.writes.find(w => w.method === 'PATCH');
    assert.equal(saved.payload.settings.networking_method, 'Gateway');
    assert.match(saved.payload.network_secret, /^[0-9a-f-]{36}$/);
    await page.getByRole('button', { name: 'Delete Network', exact: true }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'Cancel', exact: true }).click();
    assert.equal(state.writes.some(w => w.method === 'DELETE'), false);
    await page.getByRole('button', { name: 'Delete Network', exact: true }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'Confirm', exact: true }).click();
    await page.waitForURL('**/#/h/networks');
    assert.equal(state.networks.length, 2);
});

test('ACL rules and network secrets use secure randomness without randomUUID', async t => {
    const { page, state } = await open(t, '/h/networks/network-0', {}, state => { state.noRandomUUID = true; });
    assert.equal(await page.evaluate(() => typeof crypto.randomUUID), 'undefined');
    await page.getByRole('tab', { name: 'Access Control', exact: true }).click();
    await page.getByRole('button', { name: 'Add Rule', exact: true }).click();
    const editor = page.getByRole('dialog').or(page.getByRole('complementary')).filter({ has: page.locator('#acl-rule-name') });
    await editor.locator('#acl-rule-name').fill('Allow ping');
    for (const select of ['Search and choose the members that initiate access', 'Search and choose target members or subnets']) {
        await editor.getByText(select, { exact: true }).click();
        const overlay = page.locator('.p-multiselect-overlay').last();
        await overlay.getByRole('option', { name: 'All members', exact: true }).click();
        await page.keyboard.press('Escape');
        await overlay.waitFor({ state: 'hidden' }).catch(() => {});
    }
    await editor.getByRole('checkbox', { name: 'ICMP', exact: true }).check();
    await editor.getByRole('button', { name: 'Save Rule', exact: true }).click();
    await editor.waitFor({ state: 'detached' });
    await page.getByRole('button', { name: 'Save Policy', exact: true }).click();
    await page.getByText('Access policy saved', { exact: true }).waitFor();
    assert.match(state.aclPolicy.rules[0].id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);

    await page.getByRole('tab', { name: 'Settings', exact: true }).click();
    const randomCalls = await page.evaluate(() => window.secureRandomCalls);
    await page.locator('#regenerate-secret').check();
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await page.getByText('Config Saved', { exact: true }).waitFor();
    const saved = state.writes.find(write => write.method === 'PATCH');
    assert.match(saved.payload.network_secret, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    assert.ok(await page.evaluate(() => window.secureRandomCalls) > randomCalls);
});

test('a late member configuration response cannot overwrite the next member', async t => {
    const { page, state } = await open(t, '/h/networks/network-0', {}, state => {
        state.members.push({ ...state.members[0], member_id: id(102), device_id: id(2), hostname: 'Build server' });
    });
    let releaseFirst;
    const firstResponse = new Promise(resolve => { releaseFirst = resolve; });
    t.after(() => releaseFirst());
    const firstPath = `/networks/network-0/members/${id(1)}/config`;
    await page.route('**/networks/network-0/members/*/config', async route => {
        if (route.request().method() !== 'GET') return route.fallback();
        const first = route.request().url().endsWith(firstPath);
        if (first) await firstResponse;
        await route.fulfill({ json: { dev_name: first ? 'tun-a' : 'tun-b' } });
    });
    const firstRequested = page.waitForRequest(request => request.url().endsWith(firstPath));
    await page.getByRole('row').filter({ hasText: 'Amsterdam gateway' }).getByRole('button', { name: 'Edit Member' }).click();
    await firstRequested;
    await page.getByRole('dialog').getByRole('button', { name: 'Cancel', exact: true }).click();
    await page.getByRole('dialog').waitFor({ state: 'detached' });
    await page.getByRole('row').filter({ hasText: 'Build server' }).getByRole('button', { name: 'Edit Member' }).click();
    await page.getByRole('dialog').getByRole('tab', { name: 'Advanced Config' }).click();
    await page.locator('#dev_name').waitFor();
    assert.equal(await page.locator('#network_name').count(), 0);
    assert.equal(await page.locator('#virtual_ip').count(), 0);
    assert.equal(await page.locator('#initial_nodes').count(), 0);
    assert.equal(await page.locator('#hostname').count(), 0);
    assert.equal(await page.locator('#dev_name').inputValue(), 'tun-b');
    const lateResponse = page.waitForResponse(response => response.url().endsWith(firstPath));
    releaseFirst();
    await (await lateResponse).finished();
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.equal(await page.locator('#dev_name').inputValue(), 'tun-b');
    await page.getByRole('dialog').getByRole('button', { name: 'Save', exact: true }).click();
    await page.getByRole('dialog').waitFor({ state: 'detached' });
    const saved = state.writes.find(write => write.method === 'PUT' && write.path.endsWith('/config'));
    assert.equal(saved.path, `/networks/network-0/members/${id(2)}/config`);
    assert.equal(saved.payload.config.dev_name, 'tun-b');
});

test('settings wait for gateway discovery before exposing the save action', async t => {
    const { page, state } = await open(t, '/h/networks/network-0', {}, state => { state.gatewayDelay = 1500; });
    await page.getByRole('tab', { name: 'Settings', exact: true }).click();
    assert.equal(await page.getByRole('button', { name: 'Save', exact: true }).count(), 0);
    await page.locator('#settings-display-name').waitFor();
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    for (let i = 0; i < 50 && !state.writes.some(w => w.method === 'PATCH'); i++) await delay(100);
    assert.equal(state.writes.find(w => w.method === 'PATCH').payload.settings.networking_method, 'Gateway');
});

test('editing an automatic member address keeps automatic assignment', async t => {
    const { page, state } = await open(t, '/h/networks/network-0', {}, state => {
        state.networks[0].virtual_cidr = '10.126.0.0/16';
        Object.assign(state.members[0], { virtual_ipv4: null, allocated_ipv4: '10.126.126.7', runtime_virtual_ipv4: null, online: false, running: false });
    });
    await page.locator('.desktop-list').getByText('10.126.126.7/16', { exact: true }).waitFor();
    await page.getByRole('row').filter({ hasText: 'Amsterdam gateway' }).getByRole('button', { name: 'Edit Member' }).click();
    assert.equal(await page.locator('#edit-virtual-ipv4').inputValue(), '');
    await page.locator('#edit-hostname-override').fill('automatic-member');
    await page.getByRole('dialog').getByRole('button', { name: 'Save', exact: true }).click();
    await page.getByRole('dialog').waitFor({ state: 'detached' });
    assert.equal(state.writes.find(write => write.method === 'PATCH').payload.virtual_ipv4, '');
});

test('member editing, adding and removal keep existing request semantics', async t => {
    const { page, state } = await open(t, '/h/networks/network-0');
    await page.getByRole('row').filter({ hasText: 'Amsterdam gateway' }).getByRole('button', { name: 'Edit Member' }).click();
    await page.locator('#edit-hostname-override').fill('gateway-west');
    await page.locator('#edit-virtual-ipv4').fill('10.126.126.20');
    await page.getByRole('dialog').getByRole('button', { name: 'Save', exact: true }).click();
    await page.getByRole('row').filter({ hasText: 'gateway-west' }).waitFor();
    assert.equal(state.members[0].virtual_ipv4, '10.126.126.20');
    await page.getByRole('button', { name: 'Add Devices' }).click();
    await page.getByRole('dialog').getByRole('row').filter({ hasText: 'Build server' }).getByRole('checkbox').check();
    await page.getByRole('dialog').getByRole('button', { name: 'Confirm', exact: true }).click();
    await page.getByRole('row').filter({ hasText: 'Added device' }).waitFor();
    assert.deepEqual(state.writes.find(w => w.method === 'POST' && w.path.endsWith('/members')).payload.device_ids, [id(2)]);
    await page.getByRole('row').filter({ hasText: 'Added device' }).getByRole('button', { name: 'Remove Device' }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'Confirm', exact: true }).click();
    await page.getByRole('row').filter({ hasText: 'Added device' }).waitFor({ state: 'detached' });
    assert.equal(state.members.length, 1);
});

test('central member WireGuard clients stay editable through the member configuration', async t => {
    const { page, state } = await open(t, '/h/networks/network-0', {}, state => {
        state.memberConfig = {
            proxy_cidrs: ['192.168.20.0/24'],
            vpn_portal_config: {
                enabled: true,
                wireguard_listen: '0.0.0.0:22022',
                wireguard_private_key: 'KioqKioqKioqKioqKioqKioqKioqKioqKioqKioqKio=',
                clients: [{ name: 'phone', virtual_ip: '10.126.126.2/24', groups: [] }],
            },
        };
    });
    const key = state.memberConfig.vpn_portal_config.wireguard_private_key;
    const edit = async () => {
        await page.getByRole('button', { name: 'Edit Member' }).click();
        await page.getByRole('dialog').getByRole('tab', { name: 'Advanced Config' }).click();
        await page.locator('#vpn_portal_client_name_0').waitFor();
    };
    await edit();
    await page.getByRole('dialog').getByRole('button', { name: 'Add device', exact: true }).click();
    await page.locator('#vpn_portal_client_virtual_ip_1').fill('10.126.126.3/24');
    const generatedName = await page.locator('#vpn_portal_client_name_1').inputValue();
    assert.match(generatedName, /^device-[a-f0-9]{8}$/);
    await page.getByRole('dialog').getByRole('button', { name: 'Save', exact: true }).click();
    await page.getByRole('dialog').waitFor({ state: 'detached' });
    assert.equal(state.memberConfig.vpn_portal_config.clients.length, 2);
    assert.equal(state.memberConfig.vpn_portal_config.wireguard_private_key, key);
    assert.deepEqual(state.memberConfig.proxy_cidrs, ['192.168.20.0/24']);

    await edit();
    await page.getByRole('dialog').getByRole('button', { name: 'Delete device', exact: true }).first().click();
    await page.getByRole('dialog').getByRole('button', { name: 'Save', exact: true }).click();
    await page.getByRole('dialog').waitFor({ state: 'detached' });
    assert.deepEqual(state.memberConfig.vpn_portal_config.clients.map(client => client.name), [generatedName]);
    assert.equal(state.writes.filter(write => write.method === 'PUT' && write.path.endsWith('/config')).length, 2);
    assert.equal(state.writes.some(write => write.path.endsWith('/vpn-portal-clients') || write.payload?.method_name === 'patch_config'), false);
});

test('credentials tab and temporary devices render', async t => {
    const { page } = await open(t, '/h/networks/network-0', {}, state => {
        state.networks[0].secure_mode = true;
        const peers = [
            {
                peer_id: 42, credential_id: 'cred-1234567890abcdef', credential_expiry_unix: 1893456000,
                hostname: 'Visitor laptop', ipv4: '10.126.126.50', version: '2.4.5',
            },
            {
                peer_id: 99, credential_id: 'cred-1234567890abcdef', credential_expiry_unix: 1893456000,
                hostname: 'Visitor phone', ipv4: '10.126.126.51', version: '2.4.5',
            },
        ];
        state.credentials = [{
            credential_id: 'cred-1234567890abcdef', credential_secret: 'test-credential-secret',
            expiry_unix: 1893456000, reusable: true, online_peers: peers,
        }];
        state.temporaryPeers = peers;
    });
    await page.getByRole('tab', { name: 'Credentials', exact: true }).click();
    await page.getByRole('cell', { name: /cred-1234/ }).waitFor();
    await page.getByText('Visitor laptop').waitFor();
    await page.getByText('Visitor phone').waitFor();
    await page.getByRole('tab', { name: 'Members', exact: true }).click();
    await page.getByText('Temporary Devices').waitFor();
    await page.getByRole('cell', { name: /Visitor laptop/ }).waitFor();
    await page.getByRole('cell', { name: /Visitor phone/ }).waitFor();
});

test('PublicServer credential exports use the configured public server', async t => {
    const peer = 'tcp://public.example.test:11010';
    const { page } = await open(t, '/h/networks/network-0', {}, state => {
        Object.assign(state.networks[0], {
            secure_mode: true, networking_method: 'PublicServer', public_server_url: peer,
            peer_urls: [],
        });
        state.credentials = [{
            credential_id: 'cred-1234567890abcdef', credential_secret: 'test-credential-secret',
            expiry_unix: 1893456000, reusable: true, online_peers: [],
        }];
    });
    await page.getByRole('tab', { name: 'Credentials', exact: true }).click();
    await page.getByRole('button', { name: 'Show join command', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Temporary device join command' });
    assert.equal(await dialog.locator('pre').textContent(),
        `easytier-core --network-name team-0 --secure-mode --credential test-credential-secret -p ${peer}`);
    await dialog.getByRole('button', { name: 'Config file', exact: true }).click();
    assert.equal(await dialog.locator('pre').textContent(), [
        '[network_identity]', 'network_name = "team-0"', '',
        '[[peer]]', `uri = "${peer}"`, '',
        '[secure_mode]', 'enabled = true', 'local_private_key = "test-credential-secret"',
    ].join('\n'));
});

test('node detail gives empty peers a clear home and keeps actions separate', async t => {
    const { page, state } = await open(t, `/h/networks/${id(100)}`, {}, state => { state.networks[0].network_id = id(100); });
    await page.getByRole('button', { name: 'Node Detail' }).click();
    const drawer = page.locator('.console-node-drawer');
    await drawer.getByText('No other nodes yet').waitFor();
    await page.waitForFunction(() => Math.abs(document.querySelector('.console-node-drawer').getBoundingClientRect().right - innerWidth) < 1);
    assert.equal(await drawer.getByRole('columnheader').count(), 0);
    assert.ok(await drawer.locator('.node-drawer-empty').evaluate(el => el.getBoundingClientRect().height < 60));
    assert.ok(await drawer.locator('.node-drawer-summary').evaluate(el => el.getBoundingClientRect().height < 60));
    assert.deepEqual(await drawer.locator('.node-drawer-metric strong').allTextContents().then(values => values.map(s => s.trim())), ['Running', '0', '0', '0']);
    assert.equal(await drawer.locator('.node-drawer-title').textContent(), 'Amsterdam gateway');
    assert.equal(await drawer.locator('.node-drawer-title').count(), 1);
    if (screenshotDir) await drawer.screenshot({ path: `${screenshotDir}/node-detail-empty.png`, animations: 'disabled' });
    await drawer.getByRole('tab', { name: 'Settings & actions' }).click();
    await drawer.getByText('Log Level', { exact: true }).waitFor();
    await drawer.getByRole('button', { name: 'Export Config' }).click();
    await page.getByText('[instance]', { exact: false }).waitFor();
    assert.ok(state.requests.some(r => r.path.endsWith('/proxy-rpc')));
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.reload();
    await page.getByRole('button', { name: 'Switch language' }).click();
    await page.getByRole('button', { name: '节点详情' }).click();
    await drawer.getByText('暂无其他节点').waitFor();
    await page.waitForFunction(() => Math.abs(document.querySelector('.console-node-drawer').getBoundingClientRect().right - innerWidth) < 1);
    if (screenshotDir) await drawer.screenshot({ path: `${screenshotDir}/node-detail-empty-cn-dark.png`, animations: 'disabled' });
});

test('logger levels decode protobuf responses, persist selections and translate labels', async t => {
    const labels = ['Disabled', 'Error', 'Warning', 'Info', 'Debug', 'Trace'];
    const { page, state } = await open(t, `/h/networks/${id(100)}`, {}, state => { state.networks[0].network_id = id(100); });
    const drawer = page.locator('.console-node-drawer');
    const select = drawer.getByRole('combobox');
    const openSettings = async () => {
        await page.getByRole('button', { name: 'Node Detail', exact: true }).click();
        await drawer.getByRole('tab', { name: 'Settings & actions', exact: true }).click();
    };
    // Disabled is omitted by protobuf JSON; named and numeric values are valid.
    for (const [level, label] of [[undefined, 'Disabled'], ...labels.map(label => [label.toUpperCase(), label]), [3, 'Info']]) {
        state.loggerConfig = level === undefined ? {} : { level };
        await openSettings();
        await select.getByText(label, { exact: true }).waitFor();
        await page.keyboard.press('Escape');
        await drawer.waitFor({ state: 'hidden' });
    }
    await openSettings();
    for (const [level, label] of labels.entries()) {
        await select.click();
        assert.deepEqual(await page.getByRole('option').allTextContents(), labels);
        await page.getByRole('option', { name: label, exact: true }).click();
        await page.waitForFunction(() => !document.querySelector('.console-node-drawer .p-select').classList.contains('p-disabled'));
        assert.equal(state.writes.filter(write => write.payload?.method_name === 'set_logger_config').at(-1).payload.payload.level, level);
        await select.getByText(label, { exact: true }).waitFor();
        await page.reload();
        await openSettings();
        await select.getByText(label, { exact: true }).waitFor();
    }
    await page.keyboard.press('Escape');
    await drawer.waitFor({ state: 'hidden' });
    await page.getByRole('button', { name: 'Switch language', exact: true }).click();
    await page.getByRole('button', { name: '节点详情', exact: true }).click();
    await drawer.getByRole('tab').nth(1).click();
    await select.getByText('跟踪', { exact: true }).waitFor();
    await select.click();
    assert.deepEqual(await page.getByRole('option').allTextContents(), ['禁用', '错误', '警告', '信息', '调试', '跟踪']);
});

test('node detail groups populated peers, routes, connections and ACL stats', async t => {
    const { page } = await open(t, `/h/networks/${id(100)}`, { viewport: { width: 390, height: 844 }, colorScheme: 'dark' }, state => {
        state.networks[0].network_id = id(100);
        state.nodeRoutes = [{ peer_id: 2, hostname: 'Build server', ipv4_addr: { address: { addr: 175005442 }, network_length: 24 }, cost: 1, path_latency: 8, proxy_cidrs: [], version: '2.4.5', next_hop_peer_id: 2 }];
        state.nodePeers = [{ peer_id: 2, conns: [
            { conn_id: 'conn-1', tunnel: { tunnel_type: 'tcp', remote_addr: { url: 'tcp://192.0.2.11:11010' } }, stats: { latency_us: 8000, rx_bytes: 1024, tx_bytes: 2048 } },
            { conn_id: 'conn-2', tunnel: { tunnel_type: 'udp', remote_addr: { url: 'udp://192.0.2.11:11010' } }, stats: { latency_us: 9000 }, loss_rate: 0.125 },
        ] }];
        state.nodeAclStats = [{ rule: { name: 'Allow build server' }, stat: { packet_count: 42, byte_count: 4096 } }];
    });
    await page.locator('.mobile-list').getByRole('button', { name: 'Node Detail' }).click();
    const drawer = page.locator('.console-node-drawer');
    await drawer.locator('.node-drawer-mobile-peer').getByText('Build server').waitFor();
    await page.waitForFunction(() => Math.abs(document.querySelector('.console-node-drawer').getBoundingClientRect().right - innerWidth) < 1);
    assert.deepEqual(await drawer.locator('.node-drawer-metric strong').allTextContents().then(values => values.map(s => s.trim())), ['Running', '1', '1', '2']);
    assert.equal(await drawer.getByRole('tab').count(), 2);
    const drawerWidth = await drawer.evaluate(el => ({ drawer: el.getBoundingClientRect().width, viewport: innerWidth }));
    assert.ok(drawerWidth.drawer <= drawerWidth.viewport + 1, JSON.stringify(drawerWidth));
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    if (screenshotDir) await drawer.screenshot({ path: `${screenshotDir}/node-detail-populated-mobile-dark.png`, animations: 'disabled' });
    await page.setViewportSize({ width: 1024, height: 844 });
    await drawer.getByRole('cell', { name: 'Build server' }).waitFor();
    await drawer.locator('details').filter({ hasText: 'Routes' }).locator('summary').click();
    await drawer.getByText('10.110.95.2/24').first().waitFor();
    await drawer.locator('details').filter({ hasText: 'Connections' }).locator('summary').click();
    await drawer.getByRole('cell', { name: '0.0%', exact: true }).waitFor();
    await drawer.getByRole('cell', { name: '12.5%', exact: true }).waitFor();
    await drawer.locator('details').filter({ hasText: 'ACL Stats' }).locator('summary').click();
    await drawer.getByRole('cell', { name: 'Allow build server' }).waitFor();
});

test('empty and failed lists recover without presenting an empty result as success', async t => {
    const { page, state } = await open(t, '/h/deviceList');
    state.machines = [];
    await refresh(page);
    await page.getByRole('heading', { name: 'No devices yet' }).waitFor();
    state.failures.add('/machines');
    await page.reload();
    await page.getByRole('button', { name: 'Retry', exact: true }).waitFor();
    assert.equal(await page.getByRole('heading', { name: 'No devices yet' }).count(), 0);
    state.failures.clear();
    await page.getByRole('button', { name: 'Retry', exact: true }).click();
    await page.getByRole('heading', { name: 'No devices yet' }).waitFor();
});

test('responsive layouts, localization, dark mode and mobile drawer', async t => {
    const { page, state } = await open(t);
    const workspaceMenu = page.locator('.console-sidebar').getByRole('menu', { name: 'Navigation' });
    await workspaceMenu.focus();
    await page.keyboard.press('ArrowDown'); // Dashboard -> Device List
    await page.keyboard.press('Enter');
    await page.waitForURL('**/#/h/deviceList');
    await workspaceMenu.locator('[aria-current="page"]', { hasText: 'Device List' }).waitFor();
    assert.equal(await workspaceMenu.locator('[aria-current="page"]').textContent(), 'Device List');
    const networkMenu = page.locator('.console-sidebar').getByRole('menu', { name: 'Networks' });
    await networkMenu.focus();
    await page.keyboard.press('ArrowDown'); // Networks overview -> Engineering (first nav-child)
    await page.keyboard.press('Enter');
    await page.waitForURL('**/networks/network-0');
    await networkMenu.locator('[aria-current="page"]', { hasText: 'Engineering' }).waitFor();
    for (const colorScheme of ['light', 'dark']) {
        await page.emulateMedia({ colorScheme });
        for (const width of [1440, 1024, 390]) {
            await page.setViewportSize({ width, height: 960 });
            for (const language of ['en', 'cn']) {
                for (const [name, route] of [['overview', '/h'], ['devices', '/h/deviceList'], ['networks', '/h/networks'], ['members', '/h/networks/network-0']]) {
                    await page.goto(`${base}/#${route}`);
                    await page.locator('.console-page').waitFor();
                    if (await page.evaluate(() => localStorage.getItem('lang')) !== language) {
                        await page.getByRole('button', { name: /Switch language|切换语言/ }).click();
                    }
                    await page.locator('.p-skeleton').first().waitFor({ state: 'detached' });
                    assert.equal(await page.locator('.web-console').evaluate(el => getComputedStyle(el).backgroundColor), colorScheme === 'light' ? 'rgb(247, 248, 249)' : 'rgb(16, 23, 30)');
                    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), `${name} ${width} ${colorScheme} must not overflow`);
                    if (screenshotDir) await page.screenshot({ path: `${screenshotDir}/${name}-${language}-${colorScheme}-${width}.png`, fullPage: true, animations: 'disabled' });
                }
            }
        }
    }
    state.machines[0].info.hostname = 'A-very-long-device-hostname-that-must-wrap-without-breaking-the-layout.example.internal';
    await page.setViewportSize({ width: 390, height: 960 });
    await page.goto(`${base}/#/h/deviceList`);
    await page.locator('.mobile-list .entity-link').first().click();
    await page.locator('.console-device-drawer').waitFor();
    await page.waitForFunction(() => Math.abs(document.querySelector('.console-device-drawer').getBoundingClientRect().left) < 1);
    assert.ok(await page.locator('.console-device-drawer').evaluate(el => el.getBoundingClientRect().width <= innerWidth));
    if (screenshotDir) await page.screenshot({ path: `${screenshotDir}/device-drawer-mobile.png`, animations: 'disabled' });
    await page.keyboard.press('Escape');
    await page.locator('.mobile-nav-toggle').click();
    await page.locator('.console-mobile-nav').getByRole('menu', { name: '导航' }).waitFor();
    await page.locator('.console-mobile-nav').getByRole('link', { name: '设备列表', exact: true }).click();
    await page.locator('.console-mobile-nav').waitFor({ state: 'detached' });
    await page.locator('.mobile-nav-toggle').click();
    await page.locator('.console-mobile-nav').getByRole('link').first().click();
    await page.locator('.console-mobile-nav').waitFor({ state: 'detached' });
});


test('external Console keeps the device dashboard without central requests or navigation', async t => {
    const { page, state } = await open(t, '/h', {}, state => {
        state.externalConsole = true;
        state.failures.add('/networks');
    });
    await page.getByText('Amsterdam gateway', { exact: true }).waitFor();
    await delay(2500);
    assert.equal(state.requests.some(request => request.path.startsWith('/networks')), false);
    assert.equal(await page.locator('a[href*="/networks"]').count(), 0);
    assert.equal(await page.locator('.p-message-warn').count(), 0);
});

test('SSE workspace stream updates live indicator and skips REST polling', async t => {
    const { page, state } = await open(t, '/h', {}, state => {
        const snapshot = {
            machines: state.machines,
            summary: { device_count: state.machines.length },
            networks: state.networks,
            blocked: [],
        };
        state.sseBody = `event: snapshot\ndata: ${JSON.stringify(snapshot)}\n\n`;
    });
    await page.waitForFunction(() => document.querySelectorAll('.summary-value')[2]?.textContent.trim() === '3');
    await page.locator('.live-status-pill').getByText(/Live|Reconnecting/).waitFor();
    const restCountAfterLoad = state.requests.filter(r => r.path === '/machines' || r.path === '/networks').length;
    assert.equal(restCountAfterLoad, 0);
    await delay(2200);
    assert.equal(state.requests.filter(r => r.path === '/machines' || r.path === '/networks').length, 0);
});

test('enrollment panel preserves wss path, shows QR, secure-mode CLI and Linux installer', async t => {
    const { page } = await open(t, '/h', {}, state => {
        state.configServerHost = 'wss://et.heue.top/ws/gate-token';
    });
    await page.getByRole('button', { name: 'Device Enrollment', exact: true }).click();
    await page.locator('.enroll-panel img[src^="data:image/svg+xml"]').waitFor();
    await page.getByText('wss://et.heue.top/ws/gate-token/test-user', { exact: true }).waitFor();
    await page.getByText('easytier-core --config-server wss://et.heue.top/ws/gate-token/test-user --secure-mode true', { exact: true }).waitFor();
    const linuxCode = page.locator('.enroll-code').nth(2);
    await linuxCode.waitFor();
    const linuxText = (await linuxCode.textContent()) ?? '';
    assert.match(linuxText, /install-linux\.sh \| sudo bash -s -- --version latest --web-url wss:\/\/et\.heue\.top\/ws\/gate-token\/test-user$/);
    assert.equal(linuxText.includes('--config-server'), false);
    assert.equal(linuxText.includes('--secure-mode'), false);
});

test('SSE terminal CLOSED disposes dead stream and falls back to REST polling', async t => {
    const { page, state } = await open(t, '/h', {}, state => {
        const initialSnapshot = {
            machines: state.machines,
            summary: { device_count: state.machines.length },
            networks: state.networks,
            blocked: [],
        };
        state.initScript = () => {
            const instances = [];
            window.__fakeSse = { instances };
            class FakeEventSource extends EventTarget {
                static CONNECTING = 0;
                static OPEN = 1;
                static CLOSED = 2;
                CONNECTING = 0;
                OPEN = 1;
                CLOSED = 2;
                constructor(url) {
                    super();
                    this.url = url;
                    this.readyState = 0;
                    this.closeCalls = 0;
                    instances.push(this);
                }
                close() {
                    this.closeCalls++;
                    this.readyState = 2;
                }
            }
            window.EventSource = FakeEventSource;
        };
        state.__initialSnapshot = initialSnapshot;
    });

    await page.evaluate((snapshot) => {
        const es = window.__fakeSse.instances[0];
        es.readyState = 1;
        es.dispatchEvent(new Event('open'));
        es.dispatchEvent(new MessageEvent('snapshot', { data: JSON.stringify(snapshot) }));
    }, state.__initialSnapshot);

    await page.waitForFunction(() => document.querySelectorAll('.summary-value')[2]?.textContent.trim() === '3');
    await page.locator('.live-status-pill').getByText('Live', { exact: true }).waitFor();
    assert.equal(state.requests.filter(r => r.path === '/machines' || r.path === '/networks').length, 0);

    // Transient error while CONNECTING keeps native reconnect without REST fallback.
    await page.evaluate(() => {
        const es = window.__fakeSse.instances[0];
        es.readyState = 0;
        es.dispatchEvent(new Event('error'));
    });
    await page.locator('.live-status-pill').getByText('Reconnecting', { exact: true }).waitFor();
    assert.equal(await page.evaluate(() => window.__fakeSse.instances[0].closeCalls), 0);
    assert.equal(state.requests.filter(r => r.path === '/machines' || r.path === '/networks').length, 0);

    // Terminal CLOSED (e.g. HTTP 401/403) disposes EventSource and switches to REST polling.
    state.machines.push({
        client_url: 'udp://198.51.100.9:22020',
        info: {
            machine_id: uuid(99),
            hostname: 'Fallback node',
            easytier_version: '2.4.5',
            running_network_instances: [uuid(100)],
            report_time: '2026-09-13 12:05:00',
        },
        location: { country: 'Netherlands', region: '', city: 'Amsterdam' },
        networks: [],
    });
    state.networks.push({
        network_id: 'network-fallback',
        display_name: 'Fallback network',
        network_name: 'team-fallback',
        networking_method: 'Manual',
        online_member_count: 1,
        member_count: 1,
        network_secret: 'fallback-secret',
        peer_urls: ['tcp://192.0.2.1:11010'],
    });
    await page.evaluate(() => {
        const es = window.__fakeSse.instances[0];
        es.readyState = 2;
        es.dispatchEvent(new Event('error'));
    });

    await page.locator('.live-status-pill').getByText('Auto Sync', { exact: true }).waitFor();
    assert.equal(await page.evaluate(() => window.__fakeSse.instances[0].closeCalls), 1);
    await page.waitForFunction(() => {
        const values = [...document.querySelectorAll('.summary-value')].map(el => el.textContent.trim());
        return values[0] === '7' && values[2] === '4';
    });
    assert.ok(state.requests.some(r => r.path === '/machines'));
    assert.ok(state.requests.some(r => r.path === '/networks'));
});

test('changing password closes live SSE, clears session and redirects to login', async t => {
    const { page, state } = await open(t, '/h', {}, state => {
        state.initScript = () => {
            const instances = [];
            window.__fakeSse = { instances };
            class FakeEventSource extends EventTarget {
                static CONNECTING = 0;
                static OPEN = 1;
                static CLOSED = 2;
                CONNECTING = 0;
                OPEN = 1;
                CLOSED = 2;
                constructor(url) {
                    super();
                    this.url = url;
                    this.readyState = 1;
                    this.closeCalls = 0;
                    instances.push(this);
                    queueMicrotask(() => this.dispatchEvent(new Event('open')));
                }
                close() {
                    this.closeCalls++;
                    this.readyState = 2;
                }
            }
            window.EventSource = FakeEventSource;
        };
    });

    await page.locator('.live-status-pill').getByText('Live', { exact: true }).waitFor();
    await page.getByRole('button', { name: 'Account', exact: true }).click();
    await page.getByText('Change Password', { exact: true }).click();
    const dialog = page.getByRole('dialog');
    await dialog.waitFor();
    await dialog.getByPlaceholder('New Password').fill('brand-new-secret');
    await dialog.getByRole('button', { name: 'Ok', exact: true }).click();

    await page.waitForURL('**/#/auth');
    await page.getByRole('heading', { name: 'Login' }).waitFor();
    assert.equal(state.writes.some(w => w.method === 'PUT' && w.path === '/auth/password'), true);
    assert.ok((await page.evaluate(() => window.__fakeSse.instances[0].closeCalls)) >= 1);
    const machineCallsAtRedirect = state.requests.filter(r => r.path === '/machines').length;
    await delay(2200);
    assert.equal(state.requests.filter(r => r.path === '/machines').length, machineCallsAtRedirect);
});

test('public downloads page renders manifest, APK QR, Linux installer and unavailable fallback', async t => {
    const context = await browser.newContext({ viewport: { width: 1440, height: 960 } });
    t.after(() => context.close());
    await context.addInitScript(() => localStorage.setItem('lang', 'en'));
    const page = await context.newPage();
    page.setDefaultTimeout(10000);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    t.after(() => assert.deepEqual(errors, [], 'no uncaught browser errors'));
    let manifestOk = true;
    await page.route('**/api_meta.js', route => route.fulfill({ contentType: 'text/javascript', body: 'window.apiMeta = { api_host: "" };' }));
    await page.route('**/api/v1/**', async route => {
        const path = new URL(route.request().url()).pathname.replace('/api/v1', '');
        if (path === '/public-info') return route.fulfill({ json: { version: '2.4.5', registration_enabled: true, oidc_enabled: false, downloads_base_url: '/releases' } });
        if (path === '/auth/check_login_status') return route.fulfill({ status: 401, json: { error: 'Unauthorized' } });
        return route.fulfill({ json: {} });
    });
    await page.route('**/releases/manifest.json', route => {
        if (!manifestOk) return route.fulfill({ status: 404, body: 'Not Found' });
        return route.fulfill({
            json: {
                schema_version: 1,
                version: '2.4.5-seyu',
                tag: 'v2.4.5-seyu',
                built_at: '2026-12-12T00:00:00Z',
                commit: 'abcdef12',
                install_script: { linux: '/releases/scripts/install-linux.sh' },
                artifacts: [
                    { id: 'windows-x64-gui', platform: 'windows', arch: 'x64', kind: 'gui', recommended: true, filename: 'easytier-gui-2.4.5-setup.exe', path: 'v2.4.5/easytier-gui-2.4.5-setup.exe', size: 24500000, sha256: 'a'.repeat(64) },
                    { id: 'windows-x64-cli', platform: 'windows', arch: 'x64', kind: 'cli', recommended: false, filename: 'easytier-windows-x64.zip', path: 'v2.4.5/easytier-windows-x64.zip', size: 11200000, sha256: 'b'.repeat(64) },
                    { id: 'android-arm64-apk', platform: 'android', arch: 'arm64', kind: 'apk', recommended: true, filename: 'easytier-android-arm64.apk', path: 'v2.4.5/easytier-android-arm64.apk', size: 18900000, sha256: 'c'.repeat(64) },
                    { id: 'linux-x64-cli', platform: 'linux', arch: 'x64', kind: 'cli', recommended: true, filename: 'easytier-linux-x64.tar.gz', path: 'v2.4.5/easytier-linux-x64.tar.gz', size: 9800000, sha256: 'd'.repeat(64) },
                ],
            },
        });
    });

    await page.goto(`${base}/#/downloads`);
    await page.getByRole('heading', { name: 'Client Downloads' }).waitFor();
    await page.getByText('Version 2.4.5-seyu', { exact: true }).waitFor();
    await page.locator('.downloads-apk-qr img[src^="data:image/svg+xml"]').waitFor();
    await page.getByText(/install-linux\.sh \| sudo bash -s -- --version v2\.4\.5-seyu$/).waitFor();
    await page.getByRole('button', { name: 'Back to Login' }).waitFor();
    for (const width of [1440, 390]) {
        await page.setViewportSize({ width, height: 960 });
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), `downloads ${width} must not overflow`);
    }

    manifestOk = false;
    await page.getByRole('button', { name: 'Refresh', exact: true }).click();
    await page.getByRole('heading', { name: 'Release manifest is currently unavailable.' }).waitFor();
    assert.equal(await page.locator('a[href="/releases/"]').count(), 1);
});

test('login hides register when registration is disabled and links to public downloads', async t => {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    t.after(() => context.close());
    await context.addInitScript(() => localStorage.setItem('lang', 'en'));
    const page = await context.newPage();
    page.setDefaultTimeout(10000);
    await page.route('**/api_meta.js', route => route.fulfill({ contentType: 'text/javascript', body: 'window.apiMeta = { api_host: "" };' }));
    await page.route('**/api/v1/**', async route => {
        const path = new URL(route.request().url()).pathname.replace('/api/v1', '');
        if (path === '/public-info') return route.fulfill({ json: { version: '2.4.5', registration_enabled: false, oidc_enabled: false, downloads_base_url: '/releases' } });
        if (path === '/auth/check_login_status') return route.fulfill({ json: { logged_in: false } });
        return route.fulfill({ json: {} });
    });

    await page.goto(`${base}/#/auth`);
    await page.getByRole('heading', { name: 'Login' }).waitFor();
    await page.waitForTimeout(200);
    assert.equal(await page.getByRole('button', { name: 'Register', exact: true }).count(), 0);
    await page.locator('.auth-downloads-card').click();
    await page.waitForURL('**/#/downloads');

    await page.goto(`${base}/#/auth/register`);
    await page.getByText('Self-registration is disabled on this console. Contact your administrator for an account.').waitFor();
});

test('node config export opens ShareConfigDialog to create and revoke a share ticket', async t => {
    const { page, state } = await open(t, `/h/networks/${id(100)}`, {}, state => { state.networks[0].network_id = id(100); });
    await page.getByRole('button', { name: 'Node Detail', exact: true }).click();
    const drawer = page.locator('.console-node-drawer');
    await drawer.getByRole('tab', { name: 'Settings & actions', exact: true }).click();
    await drawer.getByText('Log Level', { exact: true }).waitFor();
    await drawer.getByRole('button', { name: 'Export Config' }).click();
    const exportDialog = page.getByRole('dialog').filter({ hasText: '[instance]' });
    await exportDialog.waitFor();
    await exportDialog.getByRole('button', { name: 'Share QR', exact: true }).click();
    const shareDialog = page.getByRole('dialog').filter({ hasText: 'Share Configuration QR' });
    await shareDialog.waitFor();
    const qrImg = shareDialog.locator('img[src^="data:image/svg+xml"]');
    await qrImg.waitFor();
    const decoded = await qrImg.evaluate(async (img) => {
        await img.decode();
        return { complete: img.complete, naturalWidth: img.naturalWidth, naturalHeight: img.naturalHeight };
    });
    assert.equal(decoded.complete, true);
    assert.ok(decoded.naturalWidth > 0 && decoded.naturalHeight > 0, `expected decoded QR image, got ${JSON.stringify(decoded)}`);
    assert.equal(state.writes.some(w => w.method === 'POST' && w.path === '/shares'), true);
    await shareDialog.getByRole('button', { name: 'Revoke Share', exact: true }).click();
    await shareDialog.getByText('This share code has been revoked and can no longer be redeemed.', { exact: true }).waitFor();
    assert.equal(state.writes.some(w => w.method === 'DELETE' && w.path === '/shares/sh-1'), true);
});

test('network detail coalesces SSE invalidation arriving during an in-flight load', async t => {
    let firstMembersStarted;
    let releaseFirstMembers;
    const firstMembersArrived = new Promise(resolve => { firstMembersStarted = resolve; });
    const firstMembersGate = new Promise(resolve => { releaseFirstMembers = resolve; });
    let memberCalls = 0;
    let updatedMembers;

    const { page, state } = await open(t, '/h/networks/network-0', {}, state => {
        updatedMembers = structuredClone(state.members);
        updatedMembers[0].hostname_override = 'Coalesced Hostname';
        state.initScript = () => {
            const instances = [];
            window.__fakeSse = { instances };
            class FakeEventSource extends EventTarget {
                static CONNECTING = 0;
                static OPEN = 1;
                static CLOSED = 2;
                CONNECTING = 0;
                OPEN = 1;
                CLOSED = 2;
                constructor(url) {
                    super();
                    this.url = url;
                    this.readyState = 0;
                    instances.push(this);
                }
                close() {
                    this.readyState = 2;
                }
            }
            window.EventSource = FakeEventSource;
        };
        state.beforeRoute = async (path, method) => {
            if (method === 'GET' && path === '/networks/network-0/members') {
                memberCalls++;
                if (memberCalls === 1) {
                    firstMembersStarted();
                    await firstMembersGate;
                } else {
                    state.members = updatedMembers;
                }
            }
        };
    });

    await firstMembersArrived;
    const snapshot = {
        machines: state.machines,
        summary: { device_count: state.machines.length },
        networks: state.networks,
        blocked: [],
    };
    // Simulate a detail-only change (hostname_override) arriving via SSE while initial loadAll is in flight.
    await page.evaluate(({ snapshot, networks }) => {
        const es = window.__fakeSse.instances[0];
        es.readyState = 1;
        es.dispatchEvent(new Event('open'));
        es.dispatchEvent(new MessageEvent('snapshot', { data: JSON.stringify(snapshot) }));
        es.dispatchEvent(new MessageEvent('networks', { data: JSON.stringify({ networks }) }));
    }, { snapshot, networks: state.networks });

    // Release the stale first response; the coalesced second load observes updatedMembers.
    releaseFirstMembers();

    await page.locator('.preview-name', { hasText: 'Coalesced Hostname' }).waitFor();
    assert.ok(memberCalls >= 2, `expected coalesced reload after in-flight request, got ${memberCalls}`);
});

networkDashboardTests(open, id);
