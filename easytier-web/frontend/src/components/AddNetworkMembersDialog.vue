<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { Button, Column, DataTable, Dialog, InputSwitch, InputText, SelectButton, Skeleton, useToast } from 'primevue';
import { useI18n } from 'vue-i18n';
import type { Utils } from 'easytier-frontend-lib';
import type ApiClient from '../modules/api';
import { useLiveStore } from '../modules/live-store';
import { deviceLocationText, deviceShortVersion, filterAndSortDevices } from '../modules/device-display';
import DeviceIdentity from './DeviceIdentity.vue';

const props = defineProps<{
    api?: ApiClient;
    networkId: string;
    secureMode: boolean;
    memberDeviceIds: Set<string>;
}>();

const visible = defineModel<boolean>('visible', { default: false });

const emit = defineEmits<{
    added: [];
}>();

const { t } = useI18n();
const toast = useToast();
const liveStore = useLiveStore();

const search = ref('');
const selectedDevices = ref<Utils.DeviceInfo[]>([]);
const adding = ref(false);
const addTemporary = ref(false);
const addTtlHours = ref(7 * 24);

const addTtlOptions = computed(() => [
    { label: t('web.network_detail.ttl_24h'), value: 24 },
    { label: t('web.network_detail.ttl_7d'), value: 7 * 24 },
    { label: t('web.network_detail.ttl_30d'), value: 30 * 24 },
]);

const allDevices = computed(() => liveStore?.devices.value);
const devicesError = computed(() => liveStore?.devicesError.value ?? false);
const devicesLoading = computed(() => allDevices.value === undefined && !devicesError.value);

// decision: derive candidate devices directly from liveStore.devices; not issue a secondary api.list_machines() request on open because the workspace store already maintains the authoritative live device list.
const candidateDevices = computed(() =>
    visible.value ? (allDevices.value ?? []).filter(
        (device) => !!device.machine_id && !props.memberDeviceIds.has(device.machine_id),
    ) : [],
);

const filteredCandidates = computed(() =>
    filterAndSortDevices(candidateDevices.value, search.value),
);

watch(visible, (open) => {
    if (!open) return;
    search.value = '';
    selectedDevices.value = [];
    addTemporary.value = false;
    addTtlHours.value = 7 * 24;
});

watch(candidateDevices, (candidates) => {
    if (selectedDevices.value.length === 0) return;
    const byId = new Map(candidates.map((device) => [device.machine_id, device]));
    selectedDevices.value = selectedDevices.value
        .map((device) => byId.get(device.machine_id))
        .filter((device): device is Utils.DeviceInfo => !!device);
});

const retryLoadDevices = () => {
    void liveStore?.refreshDevices(true);
};

const addMembers = async () => {
    const deviceIds = selectedDevices.value.map((device) => device.machine_id);
    if (deviceIds.length === 0) {
        return;
    }
    adding.value = true;
    try {
        await props.api?.add_network_members(
            props.networkId,
            deviceIds,
            addTemporary.value,
            addTemporary.value ? addTtlHours.value * 3600 : undefined,
        );
        visible.value = false;
        emit('added');
    } catch (e: any) {
        toast.add({
            severity: 'error',
            summary: t('web.network_detail.add_member'),
            detail: e?.response?.data?.message ?? String(e),
            life: 5000,
        });
    } finally {
        adding.value = false;
    }
};
</script>

<template>
    <Dialog
        v-model:visible="visible"
        modal
        class="console-dialog add-members-dialog"
        :header="t('web.network_detail.add_member')"
        :style="{ width: 'min(46rem, 96vw)' }"
    >
        <div class="flex flex-col gap-3">
            <div class="add-members-toolbar">
                <span class="search-field">
                    <i class="pi pi-search" aria-hidden="true"></i>
                    <InputText
                        v-model="search"
                        :placeholder="t('web.console.search_devices')"
                        :aria-label="t('web.console.search_devices')"
                    />
                </span>
                <div class="flex items-center gap-3 shrink-0">
                    <span v-if="selectedDevices.length > 0" class="table-count font-medium">
                        {{ t('web.network_detail.selected_devices_count', { count: selectedDevices.length }) }}
                    </span>
                    <span v-if="allDevices !== undefined" class="table-count">
                        {{ t('web.console.items', { count: filteredCandidates.length }) }}
                    </span>
                </div>
            </div>

            <div v-if="devicesLoading" class="loading-rows add-members-loading">
                <Skeleton v-for="i in 3" :key="i" height="2rem" />
            </div>

            <div v-else-if="allDevices === undefined && devicesError" class="console-empty-state add-members-empty">
                <i class="pi pi-exclamation-triangle" aria-hidden="true"></i>
                <h2>{{ t('web.console.load_failed') }}</h2>
                <Button :label="t('web.console.retry')" icon="pi pi-refresh" size="small" @click="retryLoadDevices" />
            </div>

            <div v-else-if="candidateDevices.length === 0" class="console-empty-state add-members-empty">
                <p class="m-0">{{ t('web.network_detail.no_candidate_devices') }}</p>
            </div>

            <div v-else-if="filteredCandidates.length === 0" class="console-empty-state add-members-empty">
                <h2>{{ t('web.console.no_results') }}</h2>
                <Button :label="t('web.console.clear_search')" text size="small" @click="search = ''" />
            </div>

            <div v-else class="add-members-table-frame">
                <DataTable
                    v-model:selection="selectedDevices"
                    :value="filteredCandidates"
                    dataKey="machine_id"
                    size="small"
                    class="console-table add-members-table"
                    scrollable
                    scrollHeight="20rem"
                    selectionMode="multiple"
                >
                    <Column selectionMode="multiple" style="width: 3rem" />
                    <Column field="hostname" :header="t('web.device.hostname')">
                        <template #body="{ data }">
                            <div class="add-members-identity-cell">
                                <DeviceIdentity :device="data" />
                                <span class="add-members-mobile-location preview-secondary">
                                    {{ deviceLocationText(data, t('web.device.unknown_location')) }}
                                </span>
                            </div>
                        </template>
                    </Column>
                    <Column :header="t('web.console.location')" headerClass="add-members-location-col" bodyClass="add-members-location-col">
                        <template #body="{ data }">
                            {{ deviceLocationText(data, t('web.device.unknown_location')) }}
                        </template>
                    </Column>
                    <Column field="easytier_version" :header="t('web.device.version')" style="width: 6rem">
                        <template #body="{ data }">
                            <span class="mono-value muted">{{ deviceShortVersion(data.easytier_version) }}</span>
                        </template>
                    </Column>
                </DataTable>
            </div>

            <div class="flex flex-col gap-2">
                <div class="flex items-center gap-2">
                    <InputSwitch inputId="add-temporary" v-model="addTemporary" :disabled="!secureMode" />
                    <label for="add-temporary" class="text-sm" :class="{ 'text-500': !secureMode }">
                        {{ t('web.network_detail.add_temporary_member') }}
                    </label>
                    <span
                        class="pi pi-question-circle text-sm"
                        v-tooltip.top="secureMode
                            ? t('web.network_detail.add_temporary_hint')
                            : t('web.network_detail.add_temporary_needs_secure')"
                    ></span>
                </div>
                <div v-if="addTemporary" class="flex flex-wrap items-center gap-2">
                    <label for="add-ttl" class="text-sm">{{ t('web.network_detail.credential_ttl') }}</label>
                    <SelectButton
                        v-model="addTtlHours"
                        :options="addTtlOptions"
                        optionLabel="label"
                        optionValue="value"
                        size="small"
                    />
                </div>
            </div>
        </div>

        <template #footer>
            <Button
                :label="t('web.common.cancel')"
                icon="pi pi-times"
                text
                severity="secondary"
                @click="visible = false"
            />
            <Button
                :label="t('web.common.confirm')"
                icon="pi pi-check"
                :loading="adding"
                :disabled="selectedDevices.length === 0"
                @click="addMembers"
            />
        </template>
    </Dialog>
</template>

<style scoped>
.add-members-toolbar {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 0.75rem;
}

.add-members-toolbar .search-field {
    max-width: none;
}

.add-members-table-frame {
    border: 1px solid var(--surface-border);
    border-radius: 0.5rem;
    overflow: hidden;
}

.add-members-loading {
    padding: 0.75rem 0;
    gap: 0.75rem;
}

.add-members-empty {
    padding: 1.75rem 1rem;
}

.add-members-identity-cell {
    display: flex;
    flex-direction: column;
    min-width: 0;
}

.add-members-mobile-location {
    display: none;
    padding-left: 20px;
}

@media (max-width: 640px) {
    .add-members-table :deep(.add-members-location-col) {
        display: none;
    }

    .add-members-mobile-location {
        display: block;
    }
}
</style>
