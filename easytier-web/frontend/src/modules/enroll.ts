import { ShareUri } from 'easytier-frontend-lib';
import type { ConsoleInfo } from './api';
import { getApiBase } from './api-host';

export interface EnrollOptions {
    apiBase?: string;
    origin?: string;
}

// Devices reach the console through whatever address the deployment exposes,
// which is not necessarily the host the dashboard is opened with (reverse
// proxy, port mapping, NAT). Operators can pin that address with
// --config-server-host, given as host, host:port or a full URL such as
// udp://et.example.com:22020 or wss://et.heue.top/ws/<gate>.
const configuredHost = (info: ConsoleInfo): string => info.config_server_host?.trim() ?? '';

// An authority already carrying a port wins over --config-server-port, so
// host:443 keeps working when the console itself listens on 22020.
const hasExplicitPort = (authority: string): boolean =>
    authority.startsWith('[') ? /^\[[^\]]*\]:\d+$/.test(authority) : /^[^:]+:\d+$/.test(authority);

const splitAuthorityAndPath = (input: string): { authority: string; path: string } => {
    const slashIndex = input.indexOf('/');
    if (slashIndex === -1) {
        return { authority: input, path: '' };
    }
    const authority = input.slice(0, slashIndex);
    const path = input.slice(slashIndex).replace(/\/+$/, '');
    return { authority, path };
};

// The config-server base URL (without the trailing /<username> token).
export const enrollEndpoint = (info: ConsoleInfo, options?: EnrollOptions): string => {
    const configured = configuredHost(info);
    if (configured) {
        const scheme = configured.match(/^([a-z][a-z0-9+.-]*):\/\/(.*)$/i);
        const hasExplicitScheme = Boolean(scheme);
        const protocol = (scheme ? scheme[1] : info.config_server_protocol).toLowerCase();
        const { authority, path } = splitAuthorityAndPath(scheme ? scheme[2] : configured);
        // Explicit ws:// and wss:// endpoints without a port rely on standard
        // reverse-proxy ports (80/443), so do not append --config-server-port.
        const omitPort = hasExplicitScheme && (protocol === 'ws' || protocol === 'wss');
        const hostPart = hasExplicitPort(authority) || omitPort
            ? authority
            : `${authority}:${info.config_server_port}`;
        return `${protocol}://${hostPart}${path}`;
    }
    const apiBase = options?.apiBase ?? getApiBase();
    const origin = options?.origin ?? (typeof window !== 'undefined' ? window.location.href : 'http://127.0.0.1/');
    const host = new URL(apiBase || '.', origin).hostname;
    return `${info.config_server_protocol}://${host}:${info.config_server_port}`;
};

// Percent-encode a single URL path segment per RFC 3986 (also escaping
// sub-delims such as `'`, `!`, `(`, `)`, `*` that encodeURIComponent leaves raw).
const encodePathSegment = (value: string): string =>
    encodeURIComponent(value).replace(/[!'()*]/g, (ch) =>
        `%${ch.charCodeAt(0).toString(16).toUpperCase()}`,
    );

// Full enrollment server URL including the percent-encoded user token path segment.
export const enrollUrl = (info: ConsoleInfo, options?: EnrollOptions): string =>
    `${enrollEndpoint(info, options)}/${encodePathSegment(info.username)}`;

// Characters guaranteed not to trigger word splitting, globbing, parameter
// expansion, history expansion, or operator parsing in POSIX shells / zsh.
const SAFE_SHELL_TOKEN = /^[A-Za-z0-9_./:@%-]+$/;

export const shellQuote = (value: string): string =>
    value.length > 0 && SAFE_SHELL_TOKEN.test(value)
        ? value
        : `'${value.replace(/'/g, "'\\''")}'`;

// The command a device runs to enroll into this console.
export const enrollCommand = (info: ConsoleInfo, options?: EnrollOptions): string =>
    `easytier-core --config-server ${shellQuote(enrollUrl(info, options))} --secure-mode true`;

// Deep-link QR URI consumed by EasyTier GUI and Android apps.
export const enrollQrUri = (info: ConsoleInfo, secure = true, options?: EnrollOptions): string =>
    ShareUri.buildEnrollQrUri(enrollUrl(info, options), secure);

// One-line Linux installer command matching scripts/install-linux.sh CLI flags
// (--version <TAG|latest> and optional --web-url <URL>).
export const linuxInstallCommand = (
    scriptUrl: string,
    configServerUrl?: string | null,
    version?: string | null,
): string => {
    const targetVersion = version?.trim() || 'latest';
    const args = ['--version', shellQuote(targetVersion)];
    const trimmedServer = configServerUrl?.trim();
    if (trimmedServer) {
        args.push('--web-url', shellQuote(trimmedServer));
    }
    return `curl -fsSL ${shellQuote(scriptUrl)} | sudo bash -s -- ${args.join(' ')}`;
};
