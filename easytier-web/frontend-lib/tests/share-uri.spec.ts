import { describe, expect, it } from 'vitest'
import {
  base64UrlToUtf8,
  buildEnrollQrUri,
  buildInlineConfigQrUri,
  buildShareImportQrUri,
  buildShareRedeemUrl,
  utf8ToBase64Url,
} from '../src/modules/shareUri'

describe('shareUri helpers', () => {
  it('round-trips UTF-8 TOML configs through unpadded base64url', () => {
    const sample = 'hostname = "节点-Alpha"\n[network_identity]\nnetwork_name = "mesh/a+b=c"\n'
    const encoded = utf8ToBase64Url(sample)
    expect(encoded).not.toMatch(/[+/=]/)
    expect(base64UrlToUtf8(encoded)).toBe(sample)
  })

  it('builds enrollment QR URIs with encoded config server URL and secure flag', () => {
    expect(buildEnrollQrUri('wss://et.heue.top/ws/gate-1/alice')).toBe(
      'easytier://enroll?url=wss%3A%2F%2Fet.heue.top%2Fws%2Fgate-1%2Falice&secure=1',
    )
    expect(buildEnrollQrUri('udp://127.0.0.1:22020/bob', false)).toBe(
      'easytier://enroll?url=udp%3A%2F%2F127.0.0.1%3A22020%2Fbob&secure=0',
    )
  })

  it('resolves share redeem URLs across same-origin, explicit host, and subpath bases', () => {
    expect(buildShareRedeemUrl('', 'abc_123', 'https://et.heue.top')).toBe(
      'https://et.heue.top/api/v1/shares/abc_123',
    )
    expect(buildShareRedeemUrl('.', 'abc_123', 'https://et.heue.top/')).toBe(
      'https://et.heue.top/api/v1/shares/abc_123',
    )
    expect(buildShareRedeemUrl('https://api.example.com:8443/', 'code-1')).toBe(
      'https://api.example.com:8443/api/v1/shares/code-1',
    )
    expect(buildShareRedeemUrl('/console/', 'code-1', 'https://et.heue.top')).toBe(
      'https://et.heue.top/console/api/v1/shares/code-1',
    )
  })

  it('builds server share import and offline inline config QR URIs', () => {
    const redeem = buildShareRedeemUrl('', 'tok123', 'https://et.heue.top')
    expect(buildShareImportQrUri(redeem)).toBe(
      'easytier://import?share=https%3A%2F%2Fet.heue.top%2Fapi%2Fv1%2Fshares%2Ftok123',
    )

    const toml = 'hostname = "node-1"\n'
    const inline = buildInlineConfigQrUri(toml)
    expect(inline.startsWith('easytier://config?toml=')).toBe(true)
    const encoded = inline.slice('easytier://config?toml='.length)
    expect(base64UrlToUtf8(encoded)).toBe(toml)
  })
})
