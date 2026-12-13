import { describe, expect, it } from 'vitest'
import { buildJoinNetworkConfig, buildJoinToml, JoinConfigError, parseJoinInput, sanitizeTomlForJoin } from '../src/modules/joinConfig'
import { buildInlineConfigQrUri, buildShareImportQrUri } from '../src/modules/shareUri'
import { CompressionAlgoPb, DEFAULT_NETWORK_CONFIG, NetworkingMethod } from '../src/types/network'

const source = {
  ...DEFAULT_NETWORK_CONFIG(),
  network_name: 'SEYU', network_secret: 'demo-secret', hostname: 'BOB',
  dhcp: false, virtual_ipv4: '10.1.2.3', proxy_cidrs: ['172.16.0.0/16'],
  listener_urls: ['tcp', 'udp', 'wg', 'ws'].map(proto => `${proto}://0.0.0.0:11010`),
  peers: [{ uri: ' udp://example.org:11010 ' }, { uri: '' }, { uri: 'udp://example.org:11010' }],
  enable_private_mode: true, enable_relay_network_whitelist: true, relay_network_whitelist: [],
}

describe('join configuration', () => {
  it('only copies network identity, keyed peers and compatibility settings to the new client', () => {
    const peer = { uri: 'tcp://example.com:11010', peer_public_key: 'public' }
    const joined = buildJoinNetworkConfig({
      ...source, peers: [peer, ...source.peers], peer_urls: ['udp://ignored'],
      port_forwards: [{ proto: 'tcp', bind_ip: '0.0.0.0', bind_port: 80, dst_ip: '10.1.2.4', dst_port: 80 }],
      vpn_portal_config: { wireguard_listen: '0.0.0.0:11013', clients: [] },
      dev_name: 'tun42', enable_exit_node: true, no_tun: true, socket_mark: 42,
      routes: ['10.0.0.0/8'], enable_manual_routes: true, mapped_listeners: ['udp://test:123'],
      acl: { acl_v1: { chains: [], group: { declares: [], members: ['admin'] } } },
      secure_mode: { enabled: true, local_private_key: 'private' }, credential_file: 'secret.txt',
      credential_secret: 'secret', managed_credentials: [{ credential_id: 'id', credential_secret: 's',
        groups: [], allowed_proxy_cidrs: [], allow_relay: true, expiry_unix: 1n }],
      relay_network_whitelist: ['one', 'two'], mtu: 1400, encryption_algorithm: 'chacha20',
      data_compress_algo: CompressionAlgoPb.Zstd,
    }, { hostname: '  other ', instanceId: 'fresh' })
    expect(joined).toEqual({
      ...DEFAULT_NETWORK_CONFIG(), hostname: 'other', instance_id: 'fresh', listener_urls: [],
      network_name: 'SEYU', network_secret: 'demo-secret', peers: [peer, { uri: 'udp://example.org:11010' }],
      peer_urls: [peer.uri, 'udp://example.org:11010'], enable_private_mode: true,
      enable_relay_network_whitelist: true, relay_network_whitelist: ['one', 'two'],
      secure_mode: { enabled: true }, mtu: 1400, encryption_algorithm: 'chacha20', data_compress_algo: CompressionAlgoPb.Zstd,
    })
    expect(buildJoinNetworkConfig(source).instance_id).not.toBe(source.instance_id)
    expect(buildJoinNetworkConfig(source).hostname).toBe('')
  })

  it('keeps secret-backed secure mode but never the device keypair', () => {
    const secure_mode = { enabled: true, local_private_key: 'private', local_public_key: 'public' }
    const cfg = { ...source, secure_mode }
    expect(buildJoinNetworkConfig(cfg).secure_mode).toEqual({ enabled: true })
    const dump = `[secure_mode]
enabled = true # source
local_private_key = "private"
local_public_key = "public"
[network_identity]
network_secret = 'abc#123'`
    for (const toml of [buildJoinToml(cfg), sanitizeTomlForJoin(dump)]) {
      expect(toml).toContain('[secure_mode]\nenabled = true\n')
      expect(toml).not.toMatch(/local_(private|public)_key/)
    }
    expect(sanitizeTomlForJoin(dump.replace('true', 'false'))).not.toContain('[secure_mode]')
  })

  it.each([undefined, '', '  '])('rejects secure mode with network secret %j', network_secret => {
    const cfg = { ...source, network_secret, secure_mode: { enabled: true } }
    const secret = network_secret === undefined ? '' : `network_secret = "${network_secret}" # blank`
    const dump = `[network_identity]\n${secret}\n[secure_mode]\nenabled = true`
    for (const build of [() => buildJoinNetworkConfig(cfg), () => buildJoinToml(cfg), () => sanitizeTomlForJoin(dump)]) {
      expect(build).toThrowError(expect.objectContaining({ constructor: JoinConfigError, code: 'credential_only' }))
    }
  })

  it('rejects a device credential without a network secret', () => {
    const cfg = { ...source, network_secret: '', credential_file: 'device.key' }
    expect(() => buildJoinNetworkConfig(cfg)).toThrow(JoinConfigError)
    expect(() => sanitizeTomlForJoin('[secure_mode]\nenabled = true')).toThrow(JoinConfigError)
  })

  it('falls back to legacy URLs, then to the configured public server', () => {
    const cfg = { ...source, peers: [{ uri: ' ' }], public_server_url: ' udp://public:1 ', networking_method: NetworkingMethod.PublicServer }
    expect(buildJoinNetworkConfig({ ...cfg, peer_urls: [' udp://a:1 ', 'udp://a:1'] }).peer_urls).toEqual(['udp://a:1'])
    expect(buildJoinNetworkConfig(cfg)).toMatchObject({ networking_method: NetworkingMethod.Manual, peers: [{ uri: 'udp://public:1' }] })
    expect(buildJoinNetworkConfig({ ...cfg, networking_method: NetworkingMethod.Manual }).peers).toEqual([])
  })

  it('fits a private network in an offline QR and omits defaults', () => {
    const toml = buildJoinToml(source)
    expect(toml).toBe(`dhcp = true
[network_identity]
network_name = "SEYU"
network_secret = "demo-secret"
[[peer]]
uri = "udp://example.org:11010"
[flags]
private_mode = true
relay_network_whitelist = ""
`)
    expect(new TextEncoder().encode(toml).length).toBeLessThan(300)
    expect(buildInlineConfigQrUri(toml).length).toBeLessThan(500)
    expect(buildJoinToml({ ...DEFAULT_NETWORK_CONFIG(), mtu: 1380, encryption_algorithm: 'aes-gcm',
      data_compress_algo: CompressionAlgoPb.None })).toBe('dhcp = true\n[network_identity]\nnetwork_name = "easytier"\n')
  })

  it('uses loader keys, escaped basic strings, CIDRs and enum spelling', () => {
    const toml = buildJoinToml({ ...source, network_name: 'a"b', network_secret: 'a\nb',
      dhcp_ipv4_cidr: '10.2.0.0/24', dhcpv6: true, dhcp_ipv6_cidr: 'fd00::/64',
      peers: [{ uri: 'udp://a:1', peer_public_key: 'public' }], disable_encryption: true,
      disable_ipv6: true, enable_magic_dns: true, tld_dns_zone: 'mesh', mtu: 1340,
      relay_network_whitelist: ['one', 'two'], enable_udp_fec: true, data_compress_algo: CompressionAlgoPb.Zstd })
    expect(toml.split('\n')).toEqual(expect.arrayContaining([
      'dhcp = "10.2.0.0/24"', 'dhcpv6 = "fd00::/64"', 'network_name = "a\\"b"', 'network_secret = "a\\nb"',
      'peer_public_key = "public"', 'enable_encryption = false', 'enable_ipv6 = false', 'accept_dns = true',
      'tld_dns_zone = "mesh"', 'mtu = 1340', 'relay_network_whitelist = "one two"', 'enable_udp_fec = true',
      'data_compress_algo = "Zstd"',
    ]))
  })

  it('removes multi-line and nested node-only settings from a dump, leaving non-network stubs untouched', () => {
    const raw = `hostname = "BOB"
instance_id = "old"
ipv4 = "10.0.0.1"
listeners = [
  "tcp://0.0.0.0:11010",
]
dhcp = false
[network_identity]
network_name = "SEYU"
[[proxy_network]]
cidr = "172.16.0.0/16"
[acl.acl_v1.group]
declares = ["admin"]
[secure_mode]
local_private_key = "private"
[[managed_credentials]]
credential_secret = "secret"
[[peer]]
uri = "udp://example.org:11010"
[flags]
no_tun = true
private_mode = true
dev_name = "tun42"`
    expect(sanitizeTomlForJoin(raw)).toBe(`dhcp = true
[network_identity]
network_name = "SEYU"
[[peer]]
uri = "udp://example.org:11010"
[flags]
private_mode = true
`)
    expect(sanitizeTomlForJoin('[instance]\nname = "stub"')).toBe('[instance]\nname = "stub"')
  })
})

describe('join input', () => {
  it('distinguishes redeemable shares from local TOML and both base64 variants', () => {
    const url = 'https://example.org/console/api/v1/shares/code'
    for (const input of [url, buildShareImportQrUri(url)]) expect(parseJoinInput(input)).toEqual({ kind: 'shareUrl', url })
    const toml = '[network_identity]\nnetwork_name = "节点>>>"'
    for (const input of [toml, buildInlineConfigQrUri(toml), buildInlineConfigQrUri(toml).replace(/-/g, '+')]) {
      expect(parseJoinInput(input)).toEqual({ kind: 'toml', toml })
    }
  })

  it('recognizes identity fields only inside the network identity table', () => {
    const fields = 'network_name = "lab"\nnetwork_secret = "s"\n'
    const toml = `[network_identity]\n${fields}`
    expect(parseJoinInput(toml)).toEqual({ kind: 'toml', toml: toml.trim() })
    expect(() => parseJoinInput(fields)).toThrow()
    expect(() => parseJoinInput(`dhcp = true\n${fields}[[peer]]\nuri = "udp://peer:1"`)).toThrow()
    expect(() => parseJoinInput('dhcp = true\n"network_name" = "lab"\n')).toThrow()
    expect(() => parseJoinInput("dhcp = true\n'network_secret' = 's'\n")).toThrow()
    expect(() => parseJoinInput(buildInlineConfigQrUri(fields))).toThrow()
  })

  it.each(['', 'not TOML', 'easytier://config?toml=!', 'easytier://import?share=invalid', 'ftp://host/api/v1/shares/code',
    'https://host/api/v1/shares/', 'https://host/wrong/code', 'https://host/../api/v1/shares/code',
    ...['a/b', '%2e', '%2F', 'a%5cb', '..', '%00', 'a\\b', 'a\tb', '%20'].map(code => `https://host/api/v1/shares/${code}`),
  ])('rejects invalid input %j', input => expect(() => parseJoinInput(input)).toThrow())
})
