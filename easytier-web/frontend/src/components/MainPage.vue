<script setup lang="ts">
import { computed, onMounted, onUnmounted, provide, ref, watch } from 'vue';
import { Button, Drawer, Menu, OverlayBadge, Popover, TieredMenu, useToast } from 'primevue';
import { useRoute, useRouter } from 'vue-router';
import { useDialog } from 'primevue/usedialog';
import { useI18n } from 'vue-i18n';
import { I18nUtils } from 'easytier-frontend-lib';
import ChangePassword from './ChangePassword.vue';
import EnrollPanel from './EnrollPanel.vue';
import Icon from '../assets/easytier.png';
import ApiClient, { type BlockedDevice } from '../modules/api';
import { getApiBase } from '../modules/api-host';
import { createWorkspaceLiveStore, LIVE_STORE_KEY } from '../modules/live-store';
import { applyThemeMode, storedThemeMode, type ThemeMode } from '../modules/theme';

const themeMode = ref<ThemeMode>(storedThemeMode());
const themeCycle = [
    { mode: 'system' as ThemeMode, icon: 'pi pi-desktop' },
    { mode: 'light' as ThemeMode, icon: 'pi pi-sun' },
    { mode: 'dark' as ThemeMode, icon: 'pi pi-moon' },
];
const themeIcon = computed(() => themeCycle.find((entry) => entry.mode === themeMode.value)?.icon ?? 'pi pi-desktop');
const cycleThemeMode = () => {
    const index = themeCycle.findIndex((entry) => entry.mode === themeMode.value);
    const next = themeCycle[(index + 1) % themeCycle.length].mode;
    themeMode.value = next;
    applyThemeMode(next);
};

const { t } = useI18n();
const router = useRouter();
const toast = useToast();
const route = useRoute();
const dialog = useDialog();

let teardownSession: (() => void) | null = null;
const endSession = () => {
    teardownSession?.();
    if (router.currentRoute.value.name !== 'login') {
        void router.push({ name: 'login' });
    }
};
const api = new ApiClient(getApiBase(), endSession);
const liveStore = createWorkspaceLiveStore(api);
teardownSession = () => {
    liveStore.stop();
    liveStore.reset();
};
provide(LIVE_STORE_KEY, liveStore);

onMounted(() => {
    liveStore.start();
});
onUnmounted(() => {
    liveStore.stop();
});

const userMenu = ref();
const userMenuItems = computed(() => [
    {
        label: t('web.main.change_password'),
        icon: 'pi pi-key',
        command: () => dialog.open(ChangePassword, {
            props: { modal: true, header: t('web.main.change_password') },
            data: { api, onPasswordChanged: endSession },
        }),
    },
    {
        label: t('web.main.logout'),
        icon: 'pi pi-sign-out',
        command: async () => {
            liveStore.stop();
            try {
                await api.logout();
            } catch (e) {
                console.error('logout failed', e);
            }
            endSession();
        },
    },
]);

const networks = computed(() => liveStore.networks.value ?? []);
const blockedDevices = computed(() => liveStore.blockedDevices.value);
const enrollInfo = computed(() => liveStore.consoleInfo.value);
const centralEnabled = computed(() => liveStore.centralEnabled.value);

watch([() => enrollInfo.value?.webhook_auth, () => route.name], ([external, name]) => {
    if (external && (name === 'networkList' || name === 'networkDetail')) {
        router.replace({ name: 'dashboard' });
    }
});

// Device enrollment popover
const enrollBell = ref();
const enrollLoading = ref(false);

const toggleEnrollBell = async (event: Event) => {
    enrollBell.value.toggle(event);
    if (!enrollInfo.value && !enrollLoading.value) {
        enrollLoading.value = true;
        try {
            await liveStore.ensureConsoleInfo();
        } finally {
            enrollLoading.value = false;
        }
    }
};

const blockedAttemptCount = computed(() =>
    blockedDevices.value.filter((device) => device.attempt_count > 0).length,
);
const blockBell = ref();
const toggleBlockBell = (event: Event) => blockBell.value.toggle(event);
const unblockDevice = async (device: BlockedDevice) => {
    try {
        await api.unblock_device(device.id);
        await liveStore.refreshBlocked();
    } catch (e: any) {
        toast.add({
            severity: 'error',
            summary: t('web.console.blocked_devices'),
            detail: e?.response?.data?.message ?? String(e),
            life: 5000,
        });
    }
};

const liveBadge = computed(() => {
    switch (liveStore.connectionState.value) {
        case 'live':
            return {
                label: t('web.console.live_connected'),
                tooltip: t('web.console.live_sync_note'),
                className: 'is-live',
            };
        case 'reconnecting':
            return {
                label: t('web.console.live_reconnecting'),
                tooltip: t('web.console.live_reconnecting_note'),
                className: 'is-reconnecting',
            };
        case 'fallback':
            return {
                label: t('web.console.live_fallback'),
                tooltip: t('web.console.automatic_refresh'),
                className: 'is-fallback',
            };
        default:
            return {
                label: t('web.console.live_connecting'),
                tooltip: t('web.console.live_sync_note'),
                className: 'is-connecting',
            };
    }
});

type NavItem = {
    key: string;
    label: string;
    icon: string;
    to: { name: string; params?: Record<string, string> };
    badge?: string;
    child?: boolean;
};

const workspaceNavigation = computed<NavItem[]>(() => [
    { key: 'dashboard', label: t('web.main.dashboard'), icon: 'pi pi-chart-pie', to: { name: 'dashboard' } },
    { key: 'deviceList', label: t('web.main.device_list'), icon: 'pi pi-server', to: { name: 'deviceList' } },
    { key: 'downloads', label: t('web.main.downloads'), icon: 'pi pi-download', to: { name: 'downloads' } },
]);
const networkNavigation = computed<NavItem[]>(() => [
    { key: 'networkList', label: t('web.main.network_list'), icon: 'pi pi-globe', to: { name: 'networkList' } },
    ...networks.value.map((network) => ({
        key: `network:${network.network_id}`,
        label: network.display_name || network.network_name,
        icon: 'pi pi-sitemap',
        to: { name: 'networkDetail', params: { networkId: network.network_id } },
        badge: `${network.online_member_count}/${network.member_count}`,
        child: true,
    })),
]);

const activeKey = computed(() => {
    if (route.name === 'networkDetail') return `network:${route.params.networkId}`;
    if (route.name === 'deviceManagement') return 'deviceList';
    if (typeof route.name === 'string') return route.name;
    return '';
});
const pageTitle = computed(() => {
    if (route.name === 'networkDetail') {
        const network = networks.value.find((item) => `network:${item.network_id}` === activeKey.value);
        if (network) return network.display_name || network.network_name;
        return t('web.main.network_list');
    }
    return [...workspaceNavigation.value, ...networkNavigation.value]
        .find((item) => item.key === activeKey.value)?.label;
});
const forceShowSideBar = ref(false);
const mainContent = ref<HTMLElement>();

// 切换页面后关闭移动端侧边栏。
watch(() => route.fullPath, () => { forceShowSideBar.value = false; });
</script>

<template>
    <div class="web-console">
        <a class="skip-link" href="#main-content" @click.prevent="mainContent?.focus()">{{ t('web.console.skip_content') }}</a>
        <aside class="console-sidebar">
            <RouterLink :to="{ name: 'dashboard' }" class="console-brand">
                <img :src="Icon" alt="" /><span>EasyTier<span class="brand-caption">{{ t('web.console.console') }}</span></span>
            </RouterLink>
            <div class="nav-caption">{{ t('web.console.workspace') }}</div>
            <nav :aria-label="t('web.console.navigation')">
                <Menu :model="workspaceNavigation" :aria-label="t('web.console.navigation')" class="console-navigation">
                    <template #item="{ item, props }">
                        <RouterLink :to="item.to" custom v-slot="{ href, navigate }">
                            <a v-bind="props.action" :href="href" @click="navigate"
                                :class="{ 'is-active': activeKey === item.key }" :aria-current="activeKey === item.key ? 'page' : undefined">
                                <span v-bind="props.icon" aria-hidden="true"></span><span v-bind="props.label">{{ item.label }}</span>
                            </a>
                        </RouterLink>
                    </template>
                </Menu>
                <div v-if="centralEnabled" class="nav-caption">{{ t('web.main.network_list') }}</div>
                <Menu v-if="centralEnabled" :model="networkNavigation" :aria-label="t('web.main.network_list')" class="console-navigation">
                    <template #item="{ item, props }">
                        <RouterLink :to="item.to" custom v-slot="{ href, navigate }">
                            <a v-bind="props.action" :href="href" @click="navigate"
                                :class="{ 'is-active': activeKey === item.key, 'nav-child': item.child }" :aria-current="activeKey === item.key ? 'page' : undefined">
                                <span v-bind="props.icon" aria-hidden="true"></span><span v-bind="props.label">{{ item.label }}</span>
                                <span v-if="item.badge" class="nav-badge">{{ item.badge }}</span>
                            </a>
                        </RouterLink>
                    </template>
                </Menu>
            </nav>
            <a href="https://easytier.cn" target="_blank" rel="noopener noreferrer" class="console-docs">
                <i class="pi pi-book" aria-hidden="true"></i>{{ t('web.console.documentation') }}<i class="pi pi-arrow-up-right" aria-hidden="true"></i>
            </a>
        </aside>
        <Drawer v-model:visible="forceShowSideBar" :header="t('web.console.navigation')" class="console-mobile-nav">
            <nav :aria-label="t('web.console.navigation')">
                <div class="nav-caption">{{ t('web.console.workspace') }}</div>
                <Menu :model="workspaceNavigation" :aria-label="t('web.console.navigation')" class="console-navigation">
                    <template #item="{ item, props }">
                        <RouterLink :to="item.to" custom v-slot="{ href, navigate }">
                            <a v-bind="props.action" :href="href" @click="navigate($event); forceShowSideBar = false"
                                :class="{ 'is-active': activeKey === item.key }" :aria-current="activeKey === item.key ? 'page' : undefined">
                                <span v-bind="props.icon" aria-hidden="true"></span><span v-bind="props.label">{{ item.label }}</span>
                            </a>
                        </RouterLink>
                    </template>
                </Menu>
                <div v-if="centralEnabled" class="nav-caption">{{ t('web.main.network_list') }}</div>
                <Menu v-if="centralEnabled" :model="networkNavigation" :aria-label="t('web.main.network_list')" class="console-navigation">
                    <template #item="{ item, props }">
                        <RouterLink :to="item.to" custom v-slot="{ href, navigate }">
                            <a v-bind="props.action" :href="href" @click="navigate($event); forceShowSideBar = false"
                                :class="{ 'is-active': activeKey === item.key, 'nav-child': item.child }" :aria-current="activeKey === item.key ? 'page' : undefined">
                                <span v-bind="props.icon" aria-hidden="true"></span><span v-bind="props.label">{{ item.label }}</span>
                                <span v-if="item.badge" class="nav-badge">{{ item.badge }}</span>
                            </a>
                        </RouterLink>
                    </template>
                </Menu>
            </nav>
        </Drawer>
        <div class="console-workspace">
            <header class="console-topbar">
                <div class="flex items-center gap-3 min-w-0">
                    <Button icon="pi pi-bars" text severity="secondary" class="mobile-nav-toggle"
                        :aria-label="t('web.console.navigation')" @click="forceShowSideBar = true" />
                    <span class="topbar-brand">{{ t('web.console.workspace') }}</span>
                    <i class="pi pi-angle-right topbar-brand" aria-hidden="true"></i>
                    <span class="truncate">{{ pageTitle }}</span>
                </div>
                <div class="flex items-center gap-2 shrink-0">
                    <span
                        class="live-status-pill"
                        :class="liveBadge.className"
                        role="status"
                        :aria-label="liveBadge.label"
                        v-tooltip.bottom="liveBadge.tooltip"
                    >
                        <span class="live-status-dot" aria-hidden="true"></span>
                        <span class="live-status-label">{{ liveBadge.label }}</span>
                    </span>
                    <Button icon="pi pi-objects-column" :label="t('web.console.enroll_title')"
                        severity="secondary" outlined size="small" class="enroll-button"
                        :aria-label="t('web.console.enroll_title')"
                        @click="toggleEnrollBell" />
                    <Popover ref="enrollBell" appendTo="body" class="enroll-popover">
                        <div class="flex flex-col gap-3">
                            <div>
                                <div class="font-semibold">{{ t('web.console.enroll_title') }}</div>
                                <p class="text-sm muted m-0 mt-1">{{ t('web.console.enroll_hint') }}</p>
                            </div>
                            <EnrollPanel
                                :console-info="enrollInfo"
                                :loading="enrollLoading"
                                :downloads-base-url="liveStore.publicInfo.value?.downloads_base_url"
                                @navigate-downloads="enrollBell?.hide()"
                            />
                        </div>
                    </Popover>
                    <OverlayBadge v-if="centralEnabled && blockedAttemptCount > 0" :value="String(blockedAttemptCount)">
                        <Button icon="pi pi-bell" text severity="secondary" :aria-label="t('web.console.blocked_devices')" @click="toggleBlockBell" />
                    </OverlayBadge>
                    <Button v-else-if="centralEnabled" icon="pi pi-bell" text severity="secondary" :aria-label="t('web.console.blocked_devices')" @click="toggleBlockBell" />
                    <Popover ref="blockBell" appendTo="body" style="min-width: 22rem; max-width: calc(100vw - 24px)">
                        <div class="flex items-center justify-between mb-2">
                            <span class="font-semibold">{{ t('web.console.blocked_devices') }}</span>
                        </div>
                        <div v-if="blockedDevices.length === 0" class="text-sm muted p-2">{{ t('web.console.blocked_empty') }}</div>
                        <div v-else class="flex flex-col gap-2">
                            <div v-for="device in blockedDevices" :key="device.id" class="flex items-center justify-between gap-3 border-b border-surface last:border-b-0 pb-2 last:pb-0">
                                <div class="min-w-0">
                                    <div class="font-medium truncate">{{ device.alias || device.hostname || device.id }}</div>
                                    <div class="text-xs muted">
                                        <template v-if="device.attempt_count > 0">
                                            {{ t('web.console.blocked_attempted', { time: (device.last_attempt_time || '').replace('T', ' ').slice(0, 19), count: device.attempt_count }) }}
                                        </template>
                                        <template v-else>{{ t('web.console.blocked_no_attempt') }}</template>
                                    </div>
                                </div>
                                <Button :label="t('web.console.unblock')" size="small" severity="secondary" outlined @click="unblockDevice(device)" />
                            </div>
                        </div>
                    </Popover>
                    <Button :icon="themeIcon" text severity="secondary"
                        :aria-label="t('web.console.theme_mode')" v-tooltip.bottom="t('web.console.theme_mode')"
                        @click="cycleThemeMode" />
                    <Button icon="pi pi-language" text severity="secondary" :aria-label="t('web.console.language')" @click="I18nUtils.toggleLanguage" />
                    <span class="topbar-divider"></span>
                    <Button type="button" @click="userMenu.toggle($event)" aria-haspopup="true" aria-controls="user-menu"
                        :aria-label="t('web.console.account')" icon="pi pi-user" text severity="secondary" />
                    <TieredMenu ref="userMenu" id="user-menu" :model="userMenuItems" popup />
                </div>
            </header>
            <main ref="mainContent" id="main-content" class="console-content" tabindex="-1">
                <RouterView v-slot="{ Component }">
                    <component :is="Component" :api="api" :central-enabled="centralEnabled" :key="route.name === 'networkDetail' ? String(route.params.networkId) : undefined" />
                </RouterView>
            </main>
        </div>
    </div>
</template>
