import { flushPromises, mount } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'
import { defineComponent, h, nextTick } from 'vue'
import RemoteManagement from '../src/components/RemoteManagement.vue'
import QrCodeBox from '../src/components/QrCodeBox.vue'
import ShareConfigDialog from '../src/components/ShareConfigDialog.vue'
import type { MachineEventHandlers, RemoteClient, ShareSummary } from '../src/modules/api'
import { DEFAULT_NETWORK_CONFIG } from '../src/types/network'

vi.mock('vue-i18n', () => ({
  useI18n: () => ({
    t: (key: string, params?: Record<string, unknown>) =>
      params ? `${key}:${JSON.stringify(params)}` : key,
  }),
}))

const addToast = vi.hoisted(() => vi.fn())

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
    props: ['model'],
    setup(props, { expose }) {
      expose({ toggle: vi.fn() })
      return () => h('div', { 'data-stub': 'menu' }, props.model.map((item: { icon: string; command: () => void }) =>
        h('button', { class: item.icon, onClick: item.command })))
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
    Checkbox: defineComponent({
      props: ['modelValue'], emits: ['update:modelValue'],
      setup: (props, { emit }) => () => h('input', { type: 'checkbox', checked: props.modelValue,
        onChange: () => emit('update:modelValue', !props.modelValue) }),
    }),
    Textarea: defineComponent({
      props: ['modelValue'], emits: ['update:modelValue'],
      setup: (props, { emit }) => () => h('textarea', { value: props.modelValue,
        onInput: (e: Event) => emit('update:modelValue', (e.target as HTMLTextAreaElement).value) }),
    }),
    useConfirm: () => ({ require: vi.fn() }),
    useToast: () => ({ add: addToast }),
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

describe('RemoteManagement export and join', () => {
  const global = {
    directives: { tooltip: () => {} },
    stubs: { Config: true, ConfigEditDialog: true, Status: true },
  }
  const joinButton = 'button[data-label="web.device_management.join_network"]'
  const runButton = 'button[data-label="web.device_management.join_run"]'

  it('shares a compact client config without requesting a full dump or showing a second GUI import action', async () => {
    const api = createBaseApi({
      get_node_toml_config: vi.fn(async () => 'hostname = "source"'),
      subscribe_machine_events: (_, handlers) => {
        handlers.onInstances?.({ running_inst_ids: [UUID_1], disabled_inst_ids: [] })
        return vi.fn()
      },
    })
    const wrapper = mount(RemoteManagement, { props: { api, instanceId: INST_1 }, global })
    try {
      await flushPromises()
      expect(wrapper.find(joinButton).exists()).toBe(false)
      await wrapper.get('button[aria-label="web.device_management.share_qr"]').trigger('click')
      await flushPromises()
      expect(wrapper.getComponent(ShareConfigDialog).props('tomlConfig')).toBe('dhcp = true\n[network_identity]\nnetwork_name = "office"\n')
      expect(api.get_node_toml_config).not.toHaveBeenCalled()
      expect(api.generate_config).not.toHaveBeenCalled()
    } finally {
      wrapper.unmount()
    }
  })

  it('exports the live node dump, falling back for stopped instances and blank responses', async () => {
    const dump = vi.fn().mockResolvedValueOnce('hostname = "live"').mockRejectedValueOnce(new Error('stopped')).mockResolvedValueOnce('  ')
    const api = createBaseApi({ get_node_toml_config: dump })
    const createUrl = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:stub')
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
    const wrapper = mount(RemoteManagement, { props: { api, instanceId: INST_1 }, global })
    try {
      await flushPromises()
      for (const expected of ['hostname = "live"', 'hostname = "office-node"\n', 'hostname = "office-node"\n']) {
        await wrapper.get('button.pi-download').trigger('click')
        await flushPromises()
        expect(await (createUrl.mock.calls.at(-1)?.[0] as Blob).text()).toBe(expected)
      }
      expect(dump).toHaveBeenCalledWith(INST_1)
      expect(api.generate_config).toHaveBeenCalledTimes(2)
    } finally {
      wrapper.unmount()
      vi.restoreAllMocks()
    }
  })

  it('joins another device from the empty state, saves and selects a fresh instance', async () => {
    const api = createBaseApi()
    const source = { deviceId: 'device', deviceLabel: 'BOB', instanceId: INST_2, networkName: 'office' }
    const loadJoinNetworkConfig = vi.fn(async () => ({ ...DEFAULT_NETWORK_CONFIG(), instance_id: INST_2, network_name: 'office' }))
    const wrapper = mount(RemoteManagement, { global, props: {
      api, joinNetworkSources: [source], loadJoinNetworkConfig, defaultHostname: 'target',
    } })
    try {
      await flushPromises()
      expect(wrapper.findAll(joinButton)).toHaveLength(2)
      await wrapper.findAll(joinButton)[1].trigger('click')
      expect(wrapper.text()).toContain('BOB')
      await wrapper.get(`li ${runButton}`).trigger('click')
      await flushPromises()
      expect(loadJoinNetworkConfig).toHaveBeenCalledWith(source)
      const [cfg, save] = vi.mocked(api.run_network).mock.calls[0]
      expect(save).toBe(true)
      expect(cfg).toMatchObject({ network_name: 'office', hostname: 'target', listener_urls: [], dhcp: true })
      expect(cfg.instance_id).not.toBe(INST_2)
      expect(wrapper.emitted('update:instanceId')).toContainEqual([cfg.instance_id])
      expect(wrapper.find('textarea').exists()).toBe(false)
    } finally {
      wrapper.unmount()
    }
  })

  it('blocks credential-only QR sharing and joining even when keeping host settings', async () => {
    const config = { ...DEFAULT_NETWORK_CONFIG(), network_name: '', secure_mode: { enabled: true, local_private_key: 'private' } }
    const api = createBaseApi({
      get_network_config: vi.fn(async () => config), get_node_toml_config: vi.fn(),
      parse_config: vi.fn(async () => ({ config })),
      subscribe_machine_events: (_, handlers) => {
        handlers.onInstances?.({ running_inst_ids: [UUID_1], disabled_inst_ids: [] })
        return vi.fn()
      },
    })
    const wrapper = mount(RemoteManagement, { global, props: { api, instanceId: INST_1, joinNetworkSources: [] } })
    try {
      await flushPromises()
      await wrapper.get('button[aria-label="web.device_management.share_qr"]').trigger('click')
      await flushPromises()
      expect(api.get_node_toml_config).not.toHaveBeenCalled()
      expect(api.generate_config).not.toHaveBeenCalled()
      expect(wrapper.getComponent(ShareConfigDialog).props('visible')).toBe(false)
      expect(addToast).toHaveBeenCalledWith(expect.objectContaining({
        severity: 'error', detail: 'web.device_management.join_credential_only',
      }))
      await wrapper.get(joinButton).trigger('click')
      await wrapper.get('textarea').setValue('[secure_mode]\nenabled = true')
      await wrapper.get('input[type="checkbox"]').setValue(false)
      await wrapper.get(runButton).trigger('click')
      await flushPromises()
      expect(api.run_network).not.toHaveBeenCalled()
      expect(wrapper.text()).toContain('web.device_management.join_credential_only')
    } finally {
      wrapper.unmount()
    }
  })

  it.each([true, false])('redeems and parses a share before running with DHCP sanitization %s', async strip => {
    const toml = 'hostname = "origin"'
    const url = 'https://example.org/api/v1/shares/code'
    const redeemShareUrl = vi.fn(async () => toml)
    const config = { ...DEFAULT_NETWORK_CONFIG(), instance_id: INST_1, dhcp: false, hostname: 'origin', virtual_ipv4: '10.1.2.3' }
    const api = createBaseApi({ parse_config: vi.fn(async () => ({ config })) })
    const wrapper = mount(RemoteManagement, { global, props: { api, instanceId: INST_1, redeemShareUrl } })
    try {
      await flushPromises()
      await wrapper.get(joinButton).trigger('click')
      await wrapper.get('textarea').setValue(url)
      if (!strip) await wrapper.get('input[type="checkbox"]').setValue(false)
      await wrapper.get(runButton).trigger('click')
      await flushPromises()
      expect(redeemShareUrl).toHaveBeenCalledWith(url)
      expect(api.parse_config).toHaveBeenCalledWith(toml)
      const [joined, save] = vi.mocked(api.run_network).mock.calls[0]
      expect(save).toBe(true)
      expect(joined).toMatchObject(strip ? { dhcp: true, hostname: '', virtual_ipv4: '' }
        : { dhcp: false, hostname: 'origin', virtual_ipv4: '10.1.2.3' })
      expect(joined.instance_id).toBeTruthy()
      expect(joined.instance_id).not.toBe(INST_1)
      expect(wrapper.emitted('update:instanceId')).toContainEqual([joined.instance_id])
    } finally {
      wrapper.unmount()
    }
  })

  it('rejects redeemed share tickets containing misplaced root-level identity fields', async () => {
    const url = 'https://example.org/api/v1/shares/bad-ticket'
    const redeemShareUrl = vi.fn(async () => 'dhcp = true\nnetwork_name = "office"\nnetwork_secret = "example"\n')
    const api = createBaseApi({ parse_config: vi.fn() })
    const wrapper = mount(RemoteManagement, { global, props: { api, instanceId: INST_1, redeemShareUrl } })
    try {
      await flushPromises()
      await wrapper.get(joinButton).trigger('click')
      await wrapper.get('textarea').setValue(url)
      await wrapper.get(runButton).trigger('click')
      await flushPromises()
      expect(redeemShareUrl).toHaveBeenCalledWith(url)
      expect(api.parse_config).not.toHaveBeenCalled()
      expect(api.run_network).not.toHaveBeenCalled()
      expect(wrapper.text()).toContain('web.device_management.join_invalid')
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
    const qrSrc = wrapper.find('img').attributes('src') ?? ''
    expect(qrSrc).toContain('data:image/svg+xml;charset=utf-8,')
    const decodedSvg = decodeURIComponent(qrSrc.slice('data:image/svg+xml;charset=utf-8,'.length))
    expect(decodedSvg.match(/shape-rendering=/g)).toHaveLength(1)
    const parsedSvg = new DOMParser().parseFromString(decodedSvg, 'image/svg+xml')
    expect(parsedSvg.querySelector('parsererror')).toBeNull()
    expect(parsedSvg.documentElement.tagName.toLowerCase()).toBe('svg')

    expect(wrapper.findAll('code')).toHaveLength(1)
    await wrapper.setProps({ linuxInstallScriptUrl: 'https://dl.example/install.sh?a=1&b=2' })
    expect(wrapper.find('code').text()).toMatch(/^easytier:\/\/import/)
    const command = "curl -fsSL 'https://dl.example/install.sh?a=1&b=2' | sudo bash -s -- --version latest --share https://et.heue.top/api/v1/shares/share-abc123"
    expect(wrapper.findAll('code')[1].text()).toBe(command)
    const write = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue(undefined)
    await wrapper.get('button[data-label="share_copy_command"]').trigger('click')
    expect(write).toHaveBeenCalledWith(command)
    write.mockRestore()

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
    expect(wrapper.getComponent(QrCodeBox).props('errorCorrectionLevel')).toBe('M')
    expect(wrapper.getComponent(QrCodeBox).props('size')).toBe(256)
    wrapper.unmount()
  })

  it('uses denser-friendly QR sizing/ECL for long offline configs and opens an enlarged view', async () => {
    const longToml = [
      'hostname = "branch-gateway"',
      'dhcp = true',
      '[network_identity]',
      'network_name = "corp-mesh-primary"',
      'network_secret = "very-long-shared-network-secret-0123456789"',
      '[[peer]]',
      'uri = "tcp://gateway-a.example.com:11010"',
      '[[peer]]',
      'uri = "tcp://gateway-b.example.com:11010"',
      '[[peer]]',
      'uri = "quic://gateway-c.example.com:11012"',
    ].join('\n')

    const wrapper = mount(ShareConfigDialog, {
      props: {
        visible: false,
        tomlConfig: longToml,
        name: 'branch-gateway',
      },
    })

    await wrapper.setProps({ visible: true })
    await flushPromises()
    await nextTick()

    const uri = wrapper.find('code').text()
    expect(uri.startsWith('easytier://config?toml=')).toBe(true)
    expect(uri.length).toBeGreaterThan(260)

    const primaryQr = wrapper.getComponent(QrCodeBox)
    expect(primaryQr.props('errorCorrectionLevel')).toBe('L')
    expect(primaryQr.props('size')).toBeGreaterThanOrEqual(296)
    expect(wrapper.find('[data-header="share_qr_zoom_title"]').exists()).toBe(false)

    await wrapper.get('button[data-label="share_qr_enlarge"]').trigger('click')
    await flushPromises()
    await nextTick()

    const zoomDialog = wrapper.find('[data-header="share_qr_zoom_title"]')
    expect(zoomDialog.exists()).toBe(true)
    const qrBoxes = wrapper.findAllComponents(QrCodeBox)
    expect(qrBoxes).toHaveLength(2)
    expect(qrBoxes[1].props('size')).toBe(440)
    expect(qrBoxes[1].props('errorCorrectionLevel')).toBe('L')

    await wrapper.setProps({ visible: false })
    await flushPromises()
    expect(wrapper.find('[data-header="share_qr_zoom_title"]').exists()).toBe(false)
    wrapper.unmount()
  })
})
