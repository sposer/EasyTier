import { invoke } from '@tauri-apps/api/core'

export type QuickImport =
  | { kind: 'enroll', url: string, secure: boolean }
  | { kind: 'config', toml: string }

interface SharePayload {
  kind: 'enroll' | 'config'
  name?: string
  config_server_url?: string
  secure_mode?: boolean
  toml_config?: string
  expires_at?: string
  remaining_uses?: number
}

function enrollment(url: string, secure = true): QuickImport {
  const endpoint = new URL(url)
  const token = endpoint.pathname.split('/').pop()
  if (!/^(?:wss?|tcp|udp):\/\//i.test(url) || !endpoint.hostname || !token || !decodeURIComponent(token).trim() || typeof secure !== 'boolean')
    throw new Error('invalid')
  return { kind: 'enroll', url, secure }
}

function config(toml: string): QuickImport {
  if (typeof toml !== 'string' || !toml.trim())
    throw new Error('invalid')
  return { kind: 'config', toml }
}

function isShareEndpointUrl(raw: string) {
  const url = new URL(raw)
  if (!/^https?:\/\//i.test(raw) || !url.hostname || /[\t\r\n]/.test(raw))
    return false
  // URL parsers normalize parent segments away, so inspect the original path too.
  const path = raw.split(/[?#]/, 1)[0]
  if (/\\|%2f|%5c|\/(?:\.|%2e){2}(?:\/|$)/i.test(path))
    return false
  const match = /\/api\/v1\/shares\/([^/]+)\/?$/.exec(url.pathname)
  return !!match && !!decodeURIComponent(match[1]).trim()
}

async function readShare(url: string): Promise<QuickImport> {
  if (!isShareEndpointUrl(url))
    throw new Error('invalid')
  const payload = await invoke<SharePayload>('fetch_share_payload', { url }).catch(() => {
    throw new Error('shareError')
  })
  if (payload?.kind === 'enroll' && payload.config_server_url)
    return enrollment(payload.config_server_url, payload.secure_mode)
  if (payload?.kind === 'config' && payload.toml_config)
    return config(payload.toml_config)
  throw new Error('invalid')
}

function decodeToml(encoded: string) {
  // URLSearchParams interprets literal '+' in standard base64 as a space.
  const base64 = encoded.replace(/[ -]/g, '+').replace(/_/g, '/')
  const bytes = Uint8Array.from(atob(base64), char => char.charCodeAt(0))
  return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
}

export async function parseQuickImport(input: string): Promise<QuickImport> {
  const text = input.trim()
  if (!/^\w+:\/\//.test(text)) {
    const assignment = /^\s*(?:network_name|network_secret|instance_name|instance_id|hostname|ipv4|ipv6|dhcp|listeners|rpc_portal|network_identity|peer|proxy_network)\s*=/m
    const section = /^\s*\[\[?(?:network_identity|flags|peer|proxy_network|secure_mode|vpn_portal|port_forward|file_logger)\]\]?/m
    if (assignment.test(text) || section.test(text))
      return config(text)
    throw new Error('invalid')
  }

  const uri = new URL(text)
  if (uri.protocol === 'http:' || uri.protocol === 'https:')
    return readShare(text)
  if (uri.protocol !== 'easytier:')
    return enrollment(text)

  const params = uri.searchParams
  switch (uri.host) {
    case 'enroll': {
      const secure = params.get('secure') ?? 'true'
      if (!['0', '1', 'true', 'false'].includes(secure))
        throw new Error('invalid')
      return enrollment(params.get('url') ?? '', secure === '1' || secure === 'true')
    }
    case 'import':
      return readShare(params.get('share') ?? '')
    case 'config':
      return config(decodeToml(params.get('toml') ?? ''))
    default:
      throw new Error('invalid')
  }
}
