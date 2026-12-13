export type DownloadPlatform = 'windows' | 'android' | 'linux';
export type DetectedPlatform = DownloadPlatform | 'other';
export type DownloadArtifactKind = 'gui' | 'cli' | 'apk' | string;

export interface ReleaseArtifact {
    id: string;
    platform: DownloadPlatform | string;
    arch: string;
    kind: DownloadArtifactKind;
    recommended: boolean;
    filename: string;
    path: string;
    size: number;
    sha256: string;
}

export interface ReleaseManifest {
    schema_version: number;
    version: string;
    tag: string;
    built_at: string;
    commit: string;
    install_script?: {
        linux?: string;
    };
    artifacts: ReleaseArtifact[];
}

export const DEFAULT_DOWNLOADS_BASE = '/releases';

export const normalizeDownloadsBase = (baseUrl?: string | null): string => {
    const trimmed = baseUrl?.trim();
    if (!trimmed) return DEFAULT_DOWNLOADS_BASE;
    if (trimmed === '/') return '';
    return trimmed.replace(/\/+$/, '');
};

export const manifestUrlFor = (baseUrl?: string | null): string => {
    const base = normalizeDownloadsBase(baseUrl);
    return `${base}/manifest.json`;
};

export const browseReleasesUrlFor = (baseUrl?: string | null): string => {
    const base = normalizeDownloadsBase(baseUrl);
    return `${base}/`;
};

export const resolveReleaseAssetUrl = (
    assetPath: string,
    baseUrl?: string | null,
    origin?: string,
): string => {
    const trimmed = assetPath.trim();
    let relativeOrAbs: string;
    if (/^https?:\/\//i.test(trimmed)) {
        return trimmed;
    }
    if (trimmed.startsWith('/')) {
        relativeOrAbs = trimmed;
    } else {
        const base = normalizeDownloadsBase(baseUrl);
        relativeOrAbs = `${base}/${trimmed.replace(/^\/+/, '')}`;
    }
    if (!origin) {
        return relativeOrAbs;
    }
    try {
        return new URL(relativeOrAbs, origin).toString();
    } catch {
        return relativeOrAbs;
    }
};

export const resolveLinuxInstallScriptUrl = (
    manifest?: ReleaseManifest | null,
    baseUrl?: string | null,
    origin?: string,
): string => {
    const scriptPath = manifest?.install_script?.linux?.trim() || `${normalizeDownloadsBase(baseUrl)}/scripts/install-linux.sh`;
    return resolveReleaseAssetUrl(scriptPath, baseUrl, origin);
};

export const detectPlatform = (userAgent?: string, platform?: string): DetectedPlatform => {
    const ua = (userAgent ?? (typeof navigator !== 'undefined' ? navigator.userAgent : '')).toLowerCase();
    const navPlatform = (platform ?? (typeof navigator !== 'undefined' ? navigator.platform : '')).toLowerCase();
    const combined = `${ua} ${navPlatform}`;
    if (combined.includes('android')) return 'android';
    if (combined.includes('win')) return 'windows';
    if (combined.includes('linux') && !combined.includes('iphone') && !combined.includes('ipad')) return 'linux';
    return 'other';
};

export const formatBytes = (bytes: number): string => {
    if (!Number.isFinite(bytes) || bytes < 0) return '—';
    if (bytes < 1024) return `${bytes} B`;
    const units = ['KB', 'MB', 'GB', 'TB'];
    let value = bytes / 1024;
    let index = 0;
    while (value >= 1024 && index < units.length - 1) {
        value /= 1024;
        index++;
    }
    return `${value >= 100 ? value.toFixed(0) : value.toFixed(1)} ${units[index]}`;
};

export const isValidManifest = (value: unknown): value is ReleaseManifest => {
    if (!value || typeof value !== 'object') return false;
    const candidate = value as Partial<ReleaseManifest>;
    return candidate.schema_version === 1
        && typeof candidate.version === 'string'
        && Array.isArray(candidate.artifacts);
};
