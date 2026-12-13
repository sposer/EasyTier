import { beforeEach, expect, it, vi } from 'vitest'
import { parseQuickImport } from './quick_import'

const invoke = vi.hoisted(() => vi.fn())
vi.mock('@tauri-apps/api/core', () => ({ invoke }))
beforeEach(() => {
  invoke.mockReset()
})

const url = 'wss://example.org:443/team/t%2B1?x=y&v=2'
const toml = '[network_identity]\nnetwork_name = "网络🚀"'

it.each([['', true], ['&secure=0', false], ['&secure=false', false], ['&secure=true', true], ['&secure=1', true]])('imports encoded enrollment %s', async (flag, secure) => {
  expect(await parseQuickImport(`easytier://enroll?url=${encodeURIComponent(url)}${flag}`)).toEqual({ kind: 'enroll', url, secure })
})

it.each(['ws', 'wss', 'tcp', 'udp'])('accepts raw %s with a final token', async (scheme) => {
  const endpoint = `${scheme}://[::1]:22020/team/abc`
  expect(await parseQuickImport(endpoint)).toEqual({ kind: 'enroll', url: endpoint, secure: true })
})

it.each(['http', 'https'])('fetches direct %s shares once', async (scheme) => {
  const share = `${scheme}://example.org/prefix/api/v1/shares/code-123/`
  invoke.mockResolvedValue({ kind: 'config', toml_config: toml, remaining_uses: 0 })
  expect(await parseQuickImport(share)).toEqual({ kind: 'config', toml })
  expect(invoke).toHaveBeenCalledWith('fetch_share_payload', { url: share })
  expect(invoke).toHaveBeenCalledTimes(1)
})

it('preserves explicit insecure mode on a wrapped enrollment share', async () => {
  const share = 'https://example.org/api/v1/shares/code?key=a&v=2'
  invoke.mockResolvedValue({ kind: 'enroll', config_server_url: url, secure_mode: false })
  expect(await parseQuickImport(`easytier://import?share=${encodeURIComponent(share)}`)).toEqual({ kind: 'enroll', url, secure: false })
  expect(invoke).toHaveBeenCalledWith('fetch_share_payload', { url: share })
})

it('accepts a wrapped share with a deployment prefix and query', async () => {
  const share = 'https://et.heue.top/prefix/api/v1/shares/abc123?foo=1'
  invoke.mockResolvedValue({ kind: 'config', toml_config: toml })
  expect(await parseQuickImport(`easytier://import?share=${share}`)).toEqual({ kind: 'config', toml })
  expect(invoke).toHaveBeenCalledWith('fetch_share_payload', { url: share })
})

it('rejects a wrapped non-share URL before invoking the native client', async () => {
  await expect(parseQuickImport('easytier://import?share=https://example.com/admin')).rejects.toThrow()
  expect(invoke).not.toHaveBeenCalled()
})

it.each(['/api/v1/shares/', '/api/v1/shares/%20', '/api/v1/shares/a/b', '/api/v1/shares/a%2Fb', '/prefix/%2e%2e/api/v1/shares/code'])('rejects invalid direct and wrapped paths %s before fetching', async (path) => {
  const share = `https://example.com${path}`
  await expect(parseQuickImport(share)).rejects.toThrow()
  await expect(parseQuickImport(`easytier://import?share=${encodeURIComponent(share)}`)).rejects.toThrow()
  expect(invoke).not.toHaveBeenCalled()
})

it('rejects malformed or expired shares', async () => {
  const share = 'https://example.org/api/v1/shares/code'
  invoke.mockResolvedValueOnce({ kind: 'config' }).mockRejectedValueOnce(new Error('gone'))
  await expect(parseQuickImport(share)).rejects.toThrow()
  await expect(parseQuickImport(share)).rejects.toThrow()
})

it('decodes UTF-8 standard and URL-safe base64 with optional padding', async () => {
  const standard = btoa(String.fromCharCode(...new TextEncoder().encode(toml)))
  const safe = standard.replace(/\+/g, '-').replace(/\//g, '_')
  for (const encoded of [standard, safe, encodeURIComponent(standard)]) {
    for (const data of [encoded, encoded.replace(/=+$/, '')])
      expect(await parseQuickImport(`easytier://config?toml=${data}`)).toEqual({ kind: 'config', toml })
  }
})

it.each([toml, 'instance_name = "test"', '# config\nnetwork_name="test"'])('recognizes EasyTier TOML', async (input) => {
  expect(await parseQuickImport(input)).toEqual({ kind: 'config', toml: input })
})

it.each(['', 'unrelated = 1', 'tcp://server', 'ws://server/a/', 'udp://host/?token=1', 'ftp://host/a', 'https://host/home', 'easytier://import?share=file:///test', 'easytier://config?toml=_w', 'easytier://enroll?url=ws://host/key&secure=no'])('rejects invalid input %s without fetching', async (text) => {
  await expect(parseQuickImport(text)).rejects.toThrow()
  expect(invoke).not.toHaveBeenCalled()
})
