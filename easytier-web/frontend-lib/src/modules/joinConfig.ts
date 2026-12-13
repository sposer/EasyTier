import { v4 as uuidv4 } from 'uuid'
import {
  CompressionAlgoPb, DEFAULT_NETWORK_CONFIG, NetworkingMethod,
  type NetworkConfig, type NetworkPeerConfig,
} from '../types/network'
import { base64UrlToUtf8 } from './shareUri'

const booleanFlags = [
  'latency_first', 'disable_p2p', 'p2p_only', 'enable_kcp_proxy', 'disable_kcp_input',
  'enable_quic_proxy', 'disable_quic_input', 'enable_udp_fec', 'enable_udp_fec_kcp',
  'enable_udp_fec_quic', 'relay_all_peer_rpc', 'disable_relay_data', 'prefer_peer_relay',
] as const

function joinPeers(source: NetworkConfig): NetworkPeerConfig[] {
  const peers = new Map<string, NetworkPeerConfig>()
  function add(uri: string, key?: string) {
    uri = uri.trim()
    if (!uri || peers.get(uri)?.peer_public_key) return
    peers.set(uri, key ? { uri, peer_public_key: key } : { uri })
  }
  for (const peer of source.peers ?? []) add(peer.uri, peer.peer_public_key)
  if (!peers.size) {
    for (const uri of source.peer_urls ?? []) add(uri)
  }
  if (!peers.size && source.networking_method === NetworkingMethod.PublicServer) {
    add(source.public_server_url ?? '')
  }
  return [...peers.values()]
}

export class JoinConfigError extends Error {
  constructor(public readonly code: 'credential_only') {
    super(code)
  }
}

export function assertJoinable(source: Pick<NetworkConfig, 'network_secret' | 'secure_mode' | 'credential_file' | 'credential_secret'>) {
  const needsCredential = source.secure_mode?.enabled === true || source.secure_mode?.local_private_key?.trim()
    || source.credential_file?.trim() || source.credential_secret?.trim()
  if (needsCredential && !source.network_secret?.trim()) throw new JoinConfigError('credential_only')
}

export function buildJoinNetworkConfig(
  source: NetworkConfig, options?: { hostname?: string; instanceId?: string; keepHost?: boolean },
): NetworkConfig {
  assertJoinable(source)
  // Keep host settings only on explicit paste/import opt-in. Instance IDs and device keys are never portable.
  const cfg = options?.keepHost ? { ...source, instance_id: uuidv4() } : DEFAULT_NETWORK_CONFIG()
  if (source.secure_mode) cfg.secure_mode = source.secure_mode.enabled ? { enabled: true } : undefined
  if (options?.keepHost) {
    cfg.credential_file = ''
    cfg.credential_secret = undefined
    cfg.managed_credentials = []
    return cfg
  }
  if (options?.instanceId) cfg.instance_id = options.instanceId
  cfg.hostname = options?.hostname?.trim() || ''
  cfg.dhcp = true
  cfg.virtual_ipv4 = ''
  cfg.listener_urls = []
  cfg.network_name = source.network_name
  cfg.network_secret = source.network_secret
  cfg.networking_method = NetworkingMethod.Manual
  cfg.peers = joinPeers(source)
  cfg.peer_urls = cfg.peers.map(peer => peer.uri)
  if (source.dhcp_ipv4_cidr) cfg.dhcp_ipv4_cidr = source.dhcp_ipv4_cidr
  if (source.dhcpv6 != null) cfg.dhcpv6 = source.dhcpv6
  if (source.dhcp_ipv6_cidr) cfg.dhcp_ipv6_cidr = source.dhcp_ipv6_cidr

  for (const flag of [...booleanFlags, 'disable_encryption', 'disable_ipv6', 'enable_private_mode', 'enable_magic_dns'] as const) {
    if (source[flag] === true) cfg[flag] = true
  }
  if (source.enable_relay_network_whitelist) {
    cfg.enable_relay_network_whitelist = true
    cfg.relay_network_whitelist = [...(source.relay_network_whitelist ?? [])]
  }
  if (source.tld_dns_zone) cfg.tld_dns_zone = source.tld_dns_zone
  const algorithm = source.encryption_algorithm?.trim()
  if (algorithm && algorithm !== 'aes-gcm') cfg.encryption_algorithm = algorithm
  if (source.data_compress_algo && source.data_compress_algo !== CompressionAlgoPb.None) {
    cfg.data_compress_algo = source.data_compress_algo
  }
  const mtu = source.mtu
  if (mtu && Number.isInteger(mtu) && mtu > 0 && mtu !== 1380) cfg.mtu = mtu
  return cfg
}

export function buildJoinToml(source: NetworkConfig): string {
  const cfg = buildJoinNetworkConfig(source)
  const quote = JSON.stringify
  // The loader uses an untagged boolean-or-CIDR value, not the API's separate *_cidr fields.
  const lines = [`dhcp = ${quote(cfg.dhcp_ipv4_cidr || true)}`]
  if (cfg.dhcpv6 != null || cfg.dhcp_ipv6_cidr) {
    lines.push(`dhcpv6 = ${quote(cfg.dhcpv6 === false ? false : cfg.dhcp_ipv6_cidr || true)}`)
  }
  lines.push('[network_identity]', `network_name = ${quote(cfg.network_name ?? '')}`)
  if (cfg.network_secret) lines.push(`network_secret = ${quote(cfg.network_secret)}`)
  if (cfg.secure_mode?.enabled) lines.push('[secure_mode]', 'enabled = true')
  for (const peer of cfg.peers) {
    lines.push('[[peer]]', `uri = ${quote(peer.uri)}`)
    if (peer.peer_public_key) lines.push(`peer_public_key = ${quote(peer.peer_public_key)}`)
  }

  const flags: string[] = []
  if (cfg.disable_encryption) flags.push('enable_encryption = false')
  if (cfg.disable_ipv6) flags.push('enable_ipv6 = false')
  if (cfg.enable_private_mode) flags.push('private_mode = true')
  if (cfg.enable_relay_network_whitelist) {
    flags.push(`relay_network_whitelist = ${quote(cfg.relay_network_whitelist.join(' '))}`)
  }
  if (cfg.enable_magic_dns) {
    flags.push('accept_dns = true')
    if (cfg.tld_dns_zone) flags.push(`tld_dns_zone = ${quote(cfg.tld_dns_zone)}`)
  }
  if (cfg.encryption_algorithm) flags.push(`encryption_algorithm = ${quote(cfg.encryption_algorithm)}`)
  if (cfg.mtu) flags.push(`mtu = ${cfg.mtu}`)
  if (cfg.data_compress_algo) flags.push(`data_compress_algo = ${quote(CompressionAlgoPb[cfg.data_compress_algo])}`)
  for (const flag of booleanFlags) {
    if (cfg[flag]) flags.push(`${flag} = true`)
  }
  if (flags.length) lines.push('[flags]', ...flags)
  return lines.join('\n') + '\n'
}

const deviceKeys = new Set([
  'hostname', 'instance_id', 'instance_name', 'ipv4', 'ipv6', 'dhcp', 'listeners', 'mapped_listeners',
  'routes', 'exit_nodes', 'socks5_portal', 'socks5_proxy', 'rpc_portal', 'netns', 'credential_file',
  'ipv6_public_addr_auto', 'ipv6_public_addr_provider', 'ipv6_public_addr_prefix',
  'proxy_network', 'port_forward', 'vpn_portal', 'vpn_portal_config', 'acl', 'file_logger',
  'console_logger', 'secure_mode', 'managed_credentials', 'dns', 'source',
])
const deviceFlags = new Set([
  'dev_name', 'socket_mark', 'no_tun', 'enable_exit_node', 'proxy_forward_by_system',
  'bind_device', 'multi_thread', 'instance_recv_bps_limit',
])

// Node dumps use basic or literal strings. Keep quoted '#' characters distinct from trailing comments.
function dumpString(value: string): string {
  const quoted = /^("(?:[^"\\]|\\.)*"|'[^']*')\s*(?:#.*)?$/.exec(value)?.[1]
  if (!quoted) return ''
  return quoted.startsWith("'") ? quoted.slice(1, -1) : JSON.parse(quoted)
}

/** Filter the node dump by whole assignments (including array continuations) and table subtrees. */
export function sanitizeTomlForJoin(rawToml: string): string {
  const lines = ['dhcp = true']
  let section = ''
  let skip = false
  let hasNetworkTable = false
  let secure = false
  let secret = ''
  let credentialFile = ''
  for (const line of rawToml.split(/\r?\n/)) {
    const header = /^\s*\[\[?\s*([\w-]+)(\.[^\]]+)?\s*\]\]?/.exec(line)
    const assignment = /^\s*([\w-]+)\s*=\s*(.*)$/.exec(line)
    if (header) {
      section = header[1] + (header[2] ?? '')
      if (section === 'network_identity' || section === 'secure_mode') hasNetworkTable = true
      skip = deviceKeys.has(header[1])
    } else if (assignment) {
      const [, key, value] = assignment
      if (!section) {
        skip = deviceKeys.has(key)
        if (key === 'credential_file') credentialFile = dumpString(value)
      } else if (section === 'flags') skip = deviceFlags.has(key)
      else if (section === 'network_identity' && key === 'network_secret') secret = dumpString(value)
      else if (section === 'secure_mode' && key === 'enabled') secure = /^true\s*(?:#.*)?$/.test(value)
    }
    if (!skip && line.trim()) lines.push(line)
  }
  assertJoinable({ network_secret: secret, secure_mode: { enabled: secure }, credential_file: credentialFile })
  if (!hasNetworkTable) return rawToml
  if (secure) lines.push('[secure_mode]', 'enabled = true')
  return lines.join('\n') + '\n'
}

const controls = /[\x00-\x1f\x7f]/

export function validateShareUrl(raw: string): string {
  // Check the original path before URL normalizes dot segments or backslashes away.
  if (!/^https?:\/\/[^/?#]/i.test(raw) || controls.test(raw) || /\\|\.\.|%2e|%2f|%5c/i.test(raw)) {
    throw new Error('Invalid share URL')
  }
  const url = new URL(raw)
  const code = /\/api\/v1\/shares\/([^/]+)\/?$/.exec(url.pathname)?.[1]
  if (!url.hostname || url.username || url.password || !code || !decodeURIComponent(code).trim()
    || controls.test(decodeURIComponent(url.pathname))) throw new Error('Invalid share URL')
  return raw
}

export type JoinInput = { kind: 'shareUrl'; url: string } | { kind: 'toml'; toml: string }

const joinTomlTable = /^\s*\[\[?\s*(?:network_identity|peer|flags|proxy_network|secure_mode|vpn_portal|port_forward|file_logger)(?:\.|\s*\])/m
const joinTomlRootKey = /^\s*(?:"(?:instance_name|instance_id|hostname|ipv4|ipv6|dhcp|dhcpv6|listeners|rpc_portal|network_identity|peer|proxy_network)"|'(?:instance_name|instance_id|hostname|ipv4|ipv6|dhcp|dhcpv6|listeners|rpc_portal|network_identity|peer|proxy_network)'|(?:instance_name|instance_id|hostname|ipv4|ipv6|dhcp|dhcpv6|listeners|rpc_portal|network_identity|peer|proxy_network))\s*=/m
const misplacedIdentityKey = /^\s*(?:"(?:network_name|network_secret)"|'(?:network_name|network_secret)'|(?:network_name|network_secret))\s*=/m

export function validateJoinToml(raw: string): string {
  const toml = raw.trim()
  // The loader silently ignores misplaced identity fields, even alongside recognized options.
  const root = toml.split(/^\s*\[/m, 1)[0]
  if (misplacedIdentityKey.test(root)) throw new Error('Invalid join input')
  if (!/^\w+:\/\//.test(toml) && (joinTomlTable.test(toml) || joinTomlRootKey.test(toml))) return toml
  throw new Error('Invalid join input')
}

export function parseJoinInput(input: string): JoinInput {
  const text = input.trim()
  if (/^https?:/i.test(text)) return { kind: 'shareUrl', url: validateShareUrl(text) }
  let toml = text
  if (/^easytier:\/\//i.test(text) && !controls.test(text)) {
    const uri = new URL(text)
    if (uri.host === 'import') {
      return { kind: 'shareUrl', url: validateShareUrl(uri.searchParams.get('share') ?? '') }
    }
    if (uri.host !== 'config') throw new Error('Invalid join input')
    const encoded = uri.searchParams.get('toml') ?? ''
    toml = base64UrlToUtf8(encoded.replace(/ /g, '+'))
  }
  return { kind: 'toml', toml: validateJoinToml(toml) }
}
