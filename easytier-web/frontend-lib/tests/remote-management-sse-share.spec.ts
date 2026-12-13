import { flushPromises, mount } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'
import { defineComponent, h, nextTick } from 'vue'
import RemoteManagement from '../src/components/RemoteManagement.vue'
import ShareConfigDialog from '../src/components/ShareConfigDialog.vue'
import type { MachineEventHandlers, RemoteClient, ShareSummary } from '../src/modules/api'
import { DEFAULT_NETWORK_CONFIG } from '../src/types/network'

vi.mock('vue-i18n', () => ({
  useI18n: () => ({
    t: (key: string, params?: Record<string, unknown>) =>
      params ? `${key}:${JSON.stringify(params)}` : key,
  }),
}))

vi.mock('primevue', async () => {
  const PassThrough = defineComponent({
    props: ['visible', 'header', 'value', 'label'],
    emits: ['update:visible'],
    setup(props, { slots }) {
      return () =>
        props.visible === false
          ? null
          : h('div', { 'data-header': props.header, 'data-value': props.value }, [
              slots.default?.(),
              slots.footer?.(),
            ])
    },
  })

  const ButtonStub = defineComponent({
    props: ['label', 'icon', 'disabled', 'loading'],
    emits: ['click'],
    setup(props, { attrs, slots, emit }) {
      return () =>
        h(
          'button',
          {
            type: 'button',
            disabled: props.disabled,
            'aria-label': attrs['aria-label'],
            'data-label': props.label ?? props.icon,
            onClick: (event: MouseEvent) => emit('click', event),
          },
          slots.default?.() ?? props.label ?? props.icon,
        )
    },
  })

  const SelectStub = defineComponent({
    props: ['modelValue', 'options'],
    emits: ['update:modelValue'],
    setup(props, { slots }) {
      return () => h('div', { 'data-stub': 'select' }, [slots.value?.({ value: props.modelValue, placeholder: '' })])
    },
  })

  const MenuStub = defineComponent({
    setup(_, { expose }) {
      expose({ toggle: vi.fn() })
      return () => h('div', { 'data-stub': 'menu' })
    },
  })

  return {
    Button: ButtonStub,
    ConfirmPopup: PassThrough,
    Dialog: PassThrough,
    Divider: PassThrough,
    IftaLabel: PassThrough,
    Menu: MenuStub,
    Message: PassThrough,
    Select: SelectStub,
    Tag: PassThrough,
    useConfirm: () => ({ require: vi.fn() }),
    useToast: () => ({ add: vi.fn() }),
  }
})

const INST_1 = '00000000-0000-0000-0000-000000000001'
const INST_2 = '00000000-0000-0000-0000-000000000002'
const UUID_1 = { part1: 0, part2: 0, part3: 0, part4: 1 }
const UUID_2 = { part1: 0, part2: 0, part3: 0, part4: 2 }

function createBaseApi(overrides: Partial<RemoteClient> = {}): RemoteClient {
  return {
    validate_config: vi.fn(),
    run_network: vi.fn(),
    get_network_info: vi.fn(async () => undefined),
    get_vpn_portal_info: vi.fn(async () => undefined),
    add_vpn_portal_client: vi.fn(),
    remove_vpn_portal_client: vi.fn(),
    clear_vpn_portal_clients: vi.fn(),
    list_network_instance_ids: vi.fn(async () => ({ running_inst_ids: [UUID_1], disabled_inst_ids: [] })),
    delete_network: vi.fn(),
    update_network_instance_state: vi.fn(),
    save_config: vi.fn(),
    get_network_config: vi.fn(async () => ({ ...DEFAULT_NETWORK_CONFIG(), instance_id: INST_1, network_name: 'office' })),
    generate_config: vi.fn(async () => ({ toml_config: 'hostname = "office-node"\n' })),
    parse_config: vi.fn(),
    get_network_metas: vi.fn(async (ids) => ({
      metas: Object.fromEntries(ids.map((id) => [id, { network_name: 'office', config_permission: 0 }])),
    })),
    ...overrides,
  }
}

describe('RemoteManagement SSE subscription', () => {
  it('uses subscribe_machine_events with zero REST polling and cleans up on change, pause, and unmount', async () => {
    const calls: Array<{ instId: string | undefined; handlers: MachineEventHandlers; unsub: ReturnType<typeof vi.fn> }> = []
    const api = createBaseApi({
      subscribe_machine_events: vi.fn((instId, handlers) => {
        const unsub = vi.fn()
        calls.push({ instId, handlers, unsub })
        return unsub
      }),
    })

    const wrapper = mount(RemoteManagement, {
      props: { api, instanceId: INST_1 },
      global: {
        directives: { tooltip: () => {} },
        stubs: { Config: true, ConfigEditDialog: true, Status: true },
      },
    })

    try {
      await flushPromises()
      expect(calls).toHaveLength(1)
      expect(calls[0].instId).toBe(INST_1)
      expect(api.list_network_instance_ids).not.toHaveBeenCalled()
      expect(api.get_network_info).not.toHaveBeenCalled()

      calls[0].handlers.onInstances?.({ running_inst_ids: [UUID_1, UUID_2], disabled_inst_ids: [] })
      calls[0].handlers.onNetworkInfo?.({ info: { map: { [INST_1]: { running: true, error_msg: '' } as any } } })
      await flushPromises()
      await nextTick()
      expect(wrapper.findComponent({ name: 'Status' }).exists() || wrapper.find('status-stub').exists()).toBe(true)

      await wrapper.setProps({ instanceId: INST_2 })
      await flushPromises()
      expect(calls[0].unsub).toHaveBeenCalledOnce()
      expect(calls).toHaveLength(2)
      expect(calls[1].instId).toBe(INST_2)

      await wrapper.setProps({ pauseAutoRefresh: true })
      await flushPromises()
      expect(calls[1].unsub).toHaveBeenCalledOnce()
      expect(calls).toHaveLength(2)

      await wrapper.setProps({ pauseAutoRefresh: false })
      await flushPromises()
      expect(calls).toHaveLength(3)
    } finally {
      wrapper.unmount()
    }

    expect(calls[2].unsub).toHaveBeenCalledOnce()
    expect(api.list_network_instance_ids).not.toHaveBeenCalled()
    expect(api.get_network_info).not.toHaveBeenCalled()
  })

  it('degrades to REST polling when SSE fails before opening', async () => {
    const unsub = vi.fn()
    let capturedHandlers: MachineEventHandlers | undefined
    const api = createBaseApi({
      subscribe_machine_events: vi.fn((_instId, handlers) => {
        capturedHandlers = handlers
        return unsub
      }),
    })

    const wrapper = mount(RemoteManagement, {
      props: { api, instanceId: INST_1 },
      global: {
        directives: { tooltip: () => {} },
        stubs: { Config: true, ConfigEditDialog: true, Status: true },
      },
    })

    try {
      capturedHandlers?.onError?.()
      await new Promise((resolve) => setTimeout(resolve, 20))
      await flushPromises()
      expect(unsub).toHaveBeenCalledOnce()
      expect(api.list_network_instance_ids).toHaveBeenCalled()
    } finally {
      wrapper.unmount()
    }
  })

  it('keeps SSE on transient post-open errors and falls back to REST polling on terminal CLOSED', async () => {
    const unsub = vi.fn()
    let capturedHandlers: MachineEventHandlers | undefined
    const api = createBaseApi({
      subscribe_machine_events: vi.fn((_instId, handlers) => {
        capturedHandlers = handlers
        return unsub
      }),
    })

    const wrapper = mount(RemoteManagement, {
      props: { api, instanceId: INST_1 },
      global: {
        directives: { tooltip: () => {} },
        stubs: { Config: true, ConfigEditDialog: true, Status: true },
      },
    })

    try {
      capturedHandlers?.onOpen?.()
      capturedHandlers?.onInstances?.({ running_inst_ids: [UUID_1], disabled_inst_ids: [] })
      await flushPromises()

      // Transient reconnectable error: EventSource.CONNECTING (closed: false)
      capturedHandlers?.onError?.(undefined, { closed: false })
      await new Promise((resolve) => setTimeout(resolve, 20))
      await flushPromises()
      expect(unsub).not.toHaveBeenCalled()
      expect(api.list_network_instance_ids).not.toHaveBeenCalled()

      // Terminal EventSource.CLOSED (e.g. HTTP 401/403 on reconnect)
      capturedHandlers?.onError?.(undefined, { closed: true })
      await new Promise((resolve) => setTimeout(resolve, 20))
      await flushPromises()
      expect(unsub).toHaveBeenCalledOnce()
      expect(api.list_network_instance_ids).toHaveBeenCalled()
    } finally {
      wrapper.unmount()
    }
  })
})

describe('ShareConfigDialog', () => {
  it('creates a server share ticket, renders QR, and revokes it on demand', async () => {
    const share: ShareSummary = {
      code: 'share-abc123',
      kind: 'config',
      name: 'office',
      expires_at: '2026-12-13T12:00:00Z',
      max_uses: 5,
      remaining_uses: 5,
    }
    const createShare = vi.fn(async () => share)
    const revokeShare = vi.fn(async () => undefined)

    const wrapper = mount(ShareConfigDialog, {
      props: {
        visible: false,
        tomlConfig: 'hostname = "office"\n',
        name: 'office',
        createShare,
        revokeShare,
        shareBaseUrl: 'https://et.heue.top',
      },
    })

    await wrapper.setProps({ visible: true })
    await flushPromises()
    await nextTick()

    expect(createShare).toHaveBeenCalledWith({
      kind: 'config',
      name: 'office',
      toml_config: 'hostname = "office"\n',
      ttl_seconds: 600,
      max_uses: 5,
    })
    expect(wrapper.find('code').text()).toBe(
      'easytier://import?share=https%3A%2F%2Fet.heue.top%2Fapi%2Fv1%2Fshares%2Fshare-abc123',
    )
    expect(wrapper.find('img').attributes('src')).toContain('data:image/svg+xml')

    const revokeButton = wrapper.find('button[data-label="share_qr_revoke"]')
    expect(revokeButton.exists()).toBe(true)
    await revokeButton.trigger('click')
    await flushPromises()

    expect(revokeShare).toHaveBeenCalledWith('share-abc123')
    expect(wrapper.text()).toContain('share_qr_revoked')
    wrapper.unmount()
  })

  it('generates offline inline config QR when createShare is unavailable', async () => {
    const wrapper = mount(ShareConfigDialog, {
      props: {
        visible: false,
        tomlConfig: 'hostname = "local-gui"\n',
        name: 'local-gui',
      },
    })

    await wrapper.setProps({ visible: true })
    await flushPromises()
    await nextTick()

    expect(wrapper.find('code').text().startsWith('easytier://config?toml=')).toBe(true)
    expect(wrapper.find('img').attributes('src')).toContain('data:image/svg+xml')
    wrapper.unmount()
  })
})
