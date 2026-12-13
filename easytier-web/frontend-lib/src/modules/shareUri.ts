// Shared EasyTier QR & deep-link URI builders used across web console and GUI.

export const MAX_INLINE_CONFIG_QR_LENGTH = 2200;

// Quote installer arguments containing shell operators, expansions or whitespace.
export const shellQuote = (value: string): string =>
    /^[A-Za-z0-9_./:@%-]+$/.test(value) ? value : `'${value.replace(/'/g, "'\\''")}'`;

export function utf8ToBase64Url(text: string): string {
    const bytes = new TextEncoder().encode(text);
    let binary = '';
    const chunkSize = 0x8000;
    for (let i = 0; i < bytes.length; i += chunkSize) {
        binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
    }
    return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

export function base64UrlToUtf8(encoded: string): string {
    const normalized = encoded.replace(/-/g, '+').replace(/_/g, '/');
    const padLength = (4 - (normalized.length % 4)) % 4;
    const binary = atob(normalized + '='.repeat(padLength));
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
        bytes[i] = binary.charCodeAt(i);
    }
    return new TextDecoder().decode(bytes);
}

/**
 * Enrollment QR URI:
 *   easytier://enroll?url=<encodeURIComponent(configServerUrl)>&secure=1
 */
export function buildEnrollQrUri(configServerUrl: string, secureMode = true): string {
    const trimmed = configServerUrl.trim();
    return `easytier://enroll?url=${encodeURIComponent(trimmed)}&secure=${secureMode ? '1' : '0'}`;
}

/**
 * Resolve the public redeem endpoint for an ephemeral share code:
 *   <origin-or-apiBase>/api/v1/shares/<code>
 */
export function buildShareRedeemUrl(apiBase: string, code: string, fallbackOrigin?: string): string {
    const cleaned = apiBase.trim().replace(/\/+$/, '').replace(/\/api\/v1$/i, '');
    const encodedCode = encodeURIComponent(code);
    if (/^https?:\/\//i.test(cleaned)) {
        return `${cleaned}/api/v1/shares/${encodedCode}`;
    }
    const origin = (fallbackOrigin ?? (typeof window !== 'undefined' ? window.location.origin : '')).replace(/\/+$/, '');
    if (!cleaned || cleaned === '.') {
        return `${origin}/api/v1/shares/${encodedCode}`;
    }
    if (origin) {
        const resolved = new URL(cleaned.startsWith('/') ? cleaned : `/${cleaned}`, `${origin}/`);
        const prefix = resolved.pathname.replace(/\/+$/, '');
        return `${resolved.origin}${prefix}/api/v1/shares/${encodedCode}`;
    }
    const prefix = cleaned.startsWith('/') ? cleaned : `/${cleaned}`;
    return `${prefix}/api/v1/shares/${encodedCode}`;
}

/**
 * Server-backed share import QR URI:
 *   easytier://import?share=<encodeURIComponent(shareRedeemUrl)>
 */
export function buildShareImportQrUri(shareRedeemUrl: string): string {
    return `easytier://import?share=${encodeURIComponent(shareRedeemUrl.trim())}`;
}

/**
 * Offline inline config QR URI fallback (used when no server share API is available):
 *   easytier://config?toml=<base64url(utf8(toml))>
 */
export function buildInlineConfigQrUri(toml: string): string {
    return `easytier://config?toml=${utf8ToBase64Url(toml)}`;
}
