<script setup lang="ts">
import { ref } from 'vue';
import { Button, Checkbox, Dialog, Message, Tag, Textarea } from 'primevue';
import { useI18n } from 'vue-i18n';
import type { JoinNetworkSource, RemoteClient } from '../modules/api';
import { buildJoinNetworkConfig, JoinConfigError, parseJoinInput, validateJoinToml } from '../modules/joinConfig';
import type { NetworkConfig } from '../types/network';

const props = defineProps<{
    api: RemoteClient;
    sources?: JoinNetworkSource[];
    loadConfig?: (source: JoinNetworkSource) => Promise<NetworkConfig>;
    redeemShareUrl?: (url: string) => Promise<string>;
    defaultHostname?: string;
}>();
const visible = defineModel<boolean>('visible', { default: false });
const emit = defineEmits<{ joined: [instanceId: string] }>();
const { t } = useI18n();
const input = ref('');
const stripHost = ref(true);
const pending = ref('');
const error = ref('');
const sourceKey = (source: JoinNetworkSource) => `${source.deviceId}/${source.instanceId}`;

async function join(source?: JoinNetworkSource) {
    if (pending.value) return;
    pending.value = source ? sourceKey(source) : 'input';
    error.value = '';
    let failure = 'join_failed';
    try {
        let config: NetworkConfig;
        if (source) {
            if (!props.loadConfig) return;
            config = await props.loadConfig(source);
        } else {
            failure = 'join_invalid';
            const parsed = parseJoinInput(input.value);
            let toml: string;
            if (parsed.kind === 'shareUrl') {
                failure = 'join_share_error';
                if (!props.redeemShareUrl) throw new Error();
                toml = await props.redeemShareUrl(parsed.url);
                failure = 'join_invalid';
                toml = validateJoinToml(toml);
            } else {
                toml = parsed.toml;
            }
            failure = 'join_invalid';
            const result = await props.api.parse_config(toml);
            if (result.error || !result.config) throw new Error();
            config = result.config;
        }
        failure = 'join_failed';
        const cfg = buildJoinNetworkConfig(config, {
            hostname: props.defaultHostname,
            keepHost: !source && !stripHost.value,
        });
        await props.api.run_network(cfg, true);
        input.value = '';
        stripHost.value = true;
        visible.value = false;
        emit('joined', cfg.instance_id);
    } catch (e) {
        if (e instanceof JoinConfigError && e.code === 'credential_only') failure = 'join_credential_only';
        error.value = t(`web.device_management.${failure}`);
    } finally {
        pending.value = '';
    }
}
</script>

<template>
    <Dialog v-model:visible="visible" modal :header="t('web.device_management.join_network')"
        :style="{ width: 'min(34rem, 94vw)' }" :closable="!pending" :close-on-escape="!pending"
        :dismissable-mask="!pending" @hide="error = ''">
        <section v-if="sources?.length" class="mb-5">
            <h3 class="font-medium mb-2">{{ t('web.device_management.join_sources') }}</h3>
            <ul class="flex flex-col gap-3">
                <li v-for="source in sources" :key="sourceKey(source)" class="flex flex-wrap gap-2 items-center">
                    <div class="flex-1 min-w-0 break-words">
                        <div class="font-medium">{{ source.networkName || source.instanceId.slice(0, 8) }}</div>
                        <span class="text-sm">{{ source.deviceLabel }}</span>
                    </div>
                    <Tag v-if="source.online === false" severity="secondary" :value="t('web.device.offline')" />
                    <Button v-else outlined size="small" icon="pi pi-play" :label="t('web.device_management.join_run')"
                        :loading="pending === sourceKey(source)" :disabled="!!pending || !loadConfig" @click="join(source)" />
                </li>
            </ul>
        </section>
        <div class="flex flex-col gap-2">
            <label for="join-input" class="font-medium">{{ t('web.device_management.join_input') }}</label>
            <Textarea id="join-input" v-model="input" rows="5" class="w-full font-mono text-sm" :disabled="!!pending"
                spellcheck="false" @update:model-value="error = ''" />
            <label class="flex gap-2 items-center cursor-pointer">
                <Checkbox v-model="stripHost" binary :disabled="!!pending" />
                {{ t('web.device_management.join_dhcp') }}
            </label>
            <Message v-if="error" severity="error" :closable="false">{{ error }}</Message>
        </div>
        <template #footer>
            <Button :label="t('web.common.cancel')" severity="secondary" text :disabled="!!pending" @click="visible = false" />
            <Button icon="pi pi-play" :label="t('web.device_management.join_run')" :disabled="!!pending || !input.trim()"
                :loading="pending === 'input'" @click="join()" />
        </template>
    </Dialog>
</template>
