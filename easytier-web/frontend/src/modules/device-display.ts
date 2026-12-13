import type { Utils } from 'easytier-frontend-lib';

// Alias only changes the console display label without mutating the reported hostname.
export function deviceDisplayName(device: Utils.DeviceInfo): string {
    return device.alias || device.hostname || device.machine_id;
}

export function deviceLocationText(device: Utils.DeviceInfo, unknownLabel: string): string {
    const parts = [device.location?.country, device.location?.region, device.location?.city].filter(Boolean);
    return parts.length ? parts.join(' · ') : unknownLabel;
}

export function deviceShortVersion(version?: string | null): string {
    return `v${(version || '?').split('-')[0]}`;
}

export function filterAndSortDevices(
    devices: readonly Utils.DeviceInfo[],
    searchQuery: string,
): Utils.DeviceInfo[] {
    const query = searchQuery.trim().toLocaleLowerCase();
    return devices
        .filter((device) =>
            `${device.alias ?? ''} ${device.hostname ?? ''} ${device.public_ip ?? ''}`
                .toLocaleLowerCase()
                .includes(query),
        )
        .sort((a, b) => {
            const online = Number(b.online === true) - Number(a.online === true);
            if (online !== 0) return online;
            return deviceDisplayName(a).localeCompare(deviceDisplayName(b));
        });
}
