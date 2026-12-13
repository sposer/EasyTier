<script setup lang="ts">
import type { NetworkTypes } from 'easytier-frontend-lib'
import type { Mode } from '~/composables/mode'
import type { GUIRemoteClient } from '~/modules/api'
import { readText } from '@tauri-apps/plugin-clipboard-manager'
import { v4 as newId } from 'uuid'
import { readQrImage, scanCamera } from '~/composables/qr_scanner'
import { parseQuickImport } from '~/composables/quick_import'
import SecureModeSwitch from './SecureModeSwitch.vue'

const props = defineProps<{
  client: GUIRemoteClient
  mode: Mode['mode']
  connect: (url: string, secure: boolean) => Promise<boolean>
}>()
const emit = defineEmits<{ selected: [id: string] }>()
const visible = defineModel<boolean>('visible', { required: true })
const { t } = useI18n()
const tabs = ['camera', 'image', 'text'] as const
const tab = ref<typeof tabs[number]>('camera')
const text = ref('')
const video = ref<HTMLVideoElement>()
const photo = ref<HTMLInputElement>()
const image = ref<HTMLInputElement>()
const file = ref<HTMLInputElement>()
const reading = ref(false)
const saving = ref(false)
const error = ref('')
const preview = ref<
  | { kind: 'enroll', url: string, secure: boolean }
  | { kind: 'config', config: NetworkTypes.NetworkConfig }
>()
let session = 0

function changeTab(next: typeof tab.value) {
  session++
  tab.value = next
  preview.value = undefined
  reading.value = false
  error.value = ''
}

watch(visible, (open) => {
  if (!open) {
    session++
    reading.value = false
  }
}, { flush: 'sync' })

watchEffect((cleanup) => {
  if (!visible.value || preview.value)
    return
  document.addEventListener('paste', onPaste)
  cleanup(() => document.removeEventListener('paste', onPaste))
  if (tab.value !== 'camera' || !video.value || reading.value)
    return
  const stop = scanCamera(video.value, (result) => {
    changeTab('text')
    text.value = result
    inspect(result)
  }, () => {
    changeTab('image')
    error.value = 'noCamera'
  })
  function onVisibilityChange() {
    if (document.hidden)
      changeTab('image')
  }
  document.addEventListener('visibilitychange', onVisibilityChange)
  cleanup(() => {
    stop()
    document.removeEventListener('visibilitychange', onVisibilityChange)
  })
}, { flush: 'post' })

async function inspect(input: string | Promise<string>, fallback = 'invalid') {
  const id = ++session
  reading.value = true
  error.value = ''
  try {
    const source = await input
    if (session !== id)
      return
    fallback = 'invalid'
    const parsed = await parseQuickImport(source)
    if (session !== id)
      return
    if (parsed.kind === 'enroll') {
      preview.value = parsed
      return
    }
    const { config } = await props.client.parse_config(parsed.toml)
    if (!config)
      throw new Error('invalid')
    // Import a new instance, never overwrite the source instance on this device.
    if (session === id)
      preview.value = { kind: 'config', config: { ...config, instance_id: newId() } }
  }
  catch (e) {
    if (session === id)
      error.value = e instanceof Error && e.message === 'shareError' ? 'shareError' : fallback
  }
  finally {
    if (session === id)
      reading.value = false
  }
}

function onPaste(event: ClipboardEvent) {
  const screenshot = Array.from(event.clipboardData?.files ?? []).find(item => item.type.startsWith('image/'))
  if (!screenshot || reading.value)
    return
  event.preventDefault()
  changeTab('image')
  inspect(readQrImage(screenshot), 'noCode')
}

function pick(event: Event, toml = false) {
  const input = event.target as HTMLInputElement
  const selected = input.files?.[0]
  input.value = ''
  if (selected)
    inspect(toml ? selected.text() : readQrImage(selected), toml ? 'invalid' : 'noCode')
}

async function pasteText() {
  const id = ++session
  try {
    const value = await readText()
    if (session === id) {
      text.value = value
      error.value = value ? '' : 'noClipboard'
    }
  }
  catch {
    if (session === id)
      error.value = 'noClipboard'
  }
}

async function apply(run: boolean) {
  const data = preview.value
  if (!data || saving.value)
    return
  saving.value = true
  error.value = ''
  try {
    if (data.kind === 'enroll') {
      if (!await props.connect(data.url, data.secure))
        return
    }
    else {
      if (run)
        await props.client.run_network(data.config, true)
      else
        await props.client.save_config(data.config)
      emit('selected', data.config.instance_id)
    }
    visible.value = false
    text.value = ''
    changeTab('camera')
  }
  catch {
    error.value = 'failed'
  }
  finally {
    saving.value = false
  }
}
</script>

<template>
  <Dialog
    v-model:visible="visible" modal class="gui-dialog" :header="t(preview ? 'quick.review' : 'quick.title')"
    :closable="!saving" :close-on-escape="!saving" :dismissable-mask="!saving"
  >
    <div class="flex flex-col gap-4">
      <template v-if="!preview">
        <div class="flex gap-1" role="group" :aria-label="t('quick.title')">
          <Button
            v-for="item in tabs" :key="item" class="flex-1" :label="t(`quick.${item}`)"
            :text="tab !== item" :aria-pressed="tab === item" @click="changeTab(item)"
          />
        </div>
        <video v-if="tab === 'camera'" ref="video" muted playsinline class="rounded-lg w-full bg-black object-contain aspect-video" />
        <div v-else-if="tab === 'image'" class="flex flex-col items-center gap-3 py-4">
          <input ref="image" hidden type="file" accept="image/*" @change="pick($event)">
          <input ref="photo" hidden type="file" accept="image/*" capture="environment" @change="pick($event)">
          <Button :disabled="reading" icon="pi pi-image" :label="t('quick.chooseImage')" @click="image?.click()" />
          <Button :disabled="reading" icon="pi pi-camera" :label="t('quick.capture')" text @click="photo?.click()" />
          <span class="text-muted-color">{{ t('quick.pasteImage') }}</span>
        </div>
        <template v-else>
          <Textarea v-model="text" rows="6" :disabled="reading" :aria-label="t('quick.input')" :placeholder="t('quick.input')" spellcheck="false" />
          <div class="flex flex-wrap gap-2">
            <Button :disabled="reading" icon="pi pi-clipboard" severity="secondary" :label="t('quick.clipboard')" @click="pasteText" />
            <input ref="file" hidden type="file" accept=".toml,text/plain" @change="pick($event, true)">
            <Button :disabled="reading" icon="pi pi-file" severity="secondary" :label="t('quick.file')" @click="file?.click()" />
          </div>
        </template>
        <span v-if="reading" role="status">{{ t('quick.loading') }}</span>
      </template>
      <template v-else-if="preview.kind === 'enroll'">
        <dl>
          <dt>{{ t('config-server.address') }}</dt>
          <dd>{{ preview.url }}</dd>
        </dl>
        <SecureModeSwitch v-model="preview.secure" :disabled="saving" />
        <Message v-if="mode !== 'normal'" severity="warn">
          {{ t(mode === 'remote' ? 'quick.local' : 'quick.restart') }}
        </Message>
      </template>
      <dl v-else>
        <dt>{{ t('network_name') }}</dt>
        <dd>{{ preview.config.network_name || t('quick.none') }}</dd>
        <dt>{{ t('virtual_ipv4') }}</dt>
        <dd>{{ preview.config.dhcp ? 'DHCP' : preview.config.virtual_ipv4 || t('quick.none') }}</dd>
        <dt>{{ t('peer_urls') }}</dt>
        <dd v-for="peer in preview.config.peer_urls" :key="peer">
          {{ peer }}
        </dd>
        <dd v-if="!preview.config.peer_urls.length">
          {{ t('quick.none') }}
        </dd>
      </dl>
      <Message v-if="error" severity="error">
        {{ t(`quick.${error}`) }}
      </Message>
    </div>
    <template #footer>
      <Button v-if="!preview && tab === 'text'" :label="t('quick.preview')" icon="pi pi-eye" :disabled="reading || !text.trim()" @click="inspect(text)" />
      <template v-if="preview">
        <Button text :label="t('quick.back')" icon="pi pi-arrow-left" class="mr-auto" :disabled="saving" @click="changeTab(tab)" />
        <Button v-if="preview.kind === 'config'" severity="secondary" :label="t('quick.save')" :disabled="saving" @click="apply(false)" />
        <Button :label="t(preview.kind === 'config' ? 'quick.run' : 'quick.connect')" :loading="saving" @click="apply(true)" />
      </template>
    </template>
  </Dialog>
</template>

<style scoped>
dt {
  color: var(--p-text-muted-color);
}
dd {
  font-size: 1.15rem;
  font-weight: 500;
  overflow-wrap: anywhere;
}
dd + dt {
  margin-top: 1rem;
}
</style>
