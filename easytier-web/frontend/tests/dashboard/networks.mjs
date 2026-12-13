import assert from 'node:assert/strict';
import { test } from 'node:test';

export function networkDashboardTests(open, id) {
    const detail = '/h/networks/network-0';
    const gateway = '/networks/gateway-info';
    const members = '/networks/network-0/members';
    const button = (scope, name) => scope.getByRole('button', { name, exact: true });
    const switchTab = (page, name) => page.getByRole('tab', { name, exact: true }).click();

    for (const action of ['create', 'edit']) {
        test(`network dashboard: ${action} cannot silently downgrade on gateway discovery failure`, async t => {
            const create = action === 'create';
            const { page, state } = await open(t, create ? '/h/networks' : detail, {}, s => s.failures.add(gateway));
            if (create) {
                await button(page, 'Create Network').click();
                await page.locator('#network-display-name').fill('Recovered Gateway');
            } else {
                await switchTab(page, 'Settings');
            }
            const scope = create ? page.getByRole('dialog') : page;
            const retry = button(scope, 'Retry');
            const submit = button(scope, create ? 'Confirm' : 'Save');
            await retry.waitFor();
            assert.equal(await submit.isDisabled(), true);
            state.failures.delete(gateway);
            await retry.click();
            await scope.getByText('tcp://192.0.2.1:11010', { exact: true }).waitFor();
            await scope.getByText('data relay fallback').waitFor();
            await submit.click();
            if (create) await page.waitForURL('**/networks/created-*');
            else await page.getByText('Config Saved', { exact: true }).waitFor();
            const write = state.writes.find(w => create ? w.path === '/networks' : w.method === 'PATCH');
            assert.equal(write.payload.settings.networking_method, 'Gateway');
        });
    }

    test('network dashboard: disabled gateway retry survives leaving the lazy settings tab', async t => {
        const { page, state } = await open(t, detail, {}, s => s.failures.add(gateway));
        await switchTab(page, 'Settings');
        await button(page, 'Retry').waitFor();
        state.failures.delete(gateway);
        state.gatewayEnabled = false;
        let release;
        const paused = new Promise(resolve => { release = resolve; });
        await page.route(`**${gateway}`, async route => { await paused; await route.fallback(); });
        const response = page.waitForResponse(r => r.url().endsWith(gateway));
        await button(page, 'Retry').click();
        await switchTab(page, 'Members');
        release();
        await response;
        await switchTab(page, 'Settings');
        assert.equal(await page.locator('#settings-initial-nodes-standalone').isChecked(), false);
        assert.equal(await button(page, 'Save').isDisabled(), true);
    });

    test('network dashboard: switching from explicit Standalone to a discovery-only gateway', async t => {
        const { page, state } = await open(t, detail, {}, s => {
            s.gatewayRelayData = false;
            s.networks[0].networking_method = 'Standalone';
        });
        await switchTab(page, 'Settings');
        const standalone = page.locator('#settings-initial-nodes-standalone');
        assert.equal(await standalone.isChecked(), true);
        await standalone.uncheck();
        assert.equal(await button(page, 'Save').isDisabled(), true);
        await page.getByRole('button', { name: /use the console gateway/i }).click();
        await page.getByText('no data relay').waitFor();
        await button(page, 'Save').click();
        await page.getByText('Config Saved', { exact: true }).waitFor();
        assert.equal(state.writes.find(w => w.method === 'PATCH').payload.settings.networking_method, 'Gateway');
    });

    test('network dashboard: Add Devices reuses live devices and searches aliases', async t => {
        const { page, state } = await open(t, detail, {}, s => {
            s.machines[1].alias = 'CI Runner';
            s.machines[1].online = true;
            s.machines[2].online = false;
        });
        await page.locator('.desktop-list').getByText('Amsterdam gateway', { exact: true }).waitFor();
        const requests = () => state.requests.filter(r => r.path === '/machines').length;
        const before = requests();
        await button(page, 'Add Devices').click();
        const dialog = page.getByRole('dialog', { name: 'Add Devices', exact: true });
        await dialog.getByText('CI Runner', { exact: true }).waitFor();
        assert.equal(requests(), before);
        await dialog.getByText('Build server', { exact: true }).waitFor();
        await dialog.getByRole('cell', { name: 'Netherlands · Amsterdam', exact: true }).first().waitFor();
        assert.equal(await dialog.getByText('Amsterdam gateway', { exact: true }).count(), 0);
        await dialog.getByRole('textbox', { name: 'Search name or address' }).fill('CI Runner');
        await dialog.locator('tbody').getByRole('checkbox').check();
        await button(dialog, 'Confirm').click();
        await dialog.waitFor({ state: 'hidden' });
        assert.deepEqual(state.writes.find(w => w.method === 'POST' && w.path === members).payload.device_ids, [id(2)]);
    });

    test('network dashboard: detail and members stay consistent on initial and post-save failures', async t => {
        const { page, state } = await open(t, detail, {}, s => s.failures.add(members));
        const retry = button(page, 'Retry');
        const heading = name => page.getByRole('heading', { name, exact: true });
        await retry.waitFor();
        // Keep the failure active through initial device/network snapshots and their queued reload.
        await page.waitForLoadState('networkidle');
        assert.equal(await page.getByRole('tablist').count(), 0);
        state.failures.delete(members);
        await retry.click();
        await heading('Engineering').waitFor();
        await page.locator('.desktop-list').getByText('Amsterdam gateway', { exact: true }).waitFor();
        await switchTab(page, 'Settings');
        await page.locator('#settings-display-name').fill('Engineering v2');
        state.members[0].hostname_override = 'Gateway v2';
        state.failures.add(members);
        await button(page, 'Save').click();
        await switchTab(page, 'Members');
        await retry.waitFor();
        assert.equal(await heading('Engineering').count(), 1);
        state.failures.delete(members);
        await retry.click();
        await heading('Engineering v2').waitFor();
        await page.locator('.desktop-list .preview-name', { hasText: 'Gateway v2' }).waitFor();
    });
}
