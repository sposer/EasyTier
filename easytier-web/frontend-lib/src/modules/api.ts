import { UUID } from './utils';
import { NetworkConfig, NetworkInstanceRunningInfo, VpnPortalInfo } from '../types/network';

export interface ValidateConfigResponse {
    toml_config: string;
}

export interface ListNetworkInstanceIdResponse {
    running_inst_ids: Array<UUID>,
    disabled_inst_ids: Array<UUID>,
}

export interface GenerateConfigResponse {
    toml_config?: string;
    error?: string;
}

export interface ParseConfigResponse {
    config?: NetworkConfig;
    error?: string;
}

export interface CollectNetworkInfoResponse {
    info: {
        map: Record<string, NetworkInstanceRunningInfo | undefined>;
    }
}

export namespace ConfigFilePermission {
    export type Flags = number;
    export const READ_ONLY: Flags = 1 << 0;
    export const NO_DELETE: Flags = 1 << 1;
    export function hasPermission(perm: Flags, flag: Flags): boolean {
        return (perm & flag) === flag;
    }
    export function isRemoveSaveable(perm: Flags): boolean {
        return !hasPermission(perm, NO_DELETE);
    }
    export function isEditable(perm: Flags): boolean {
        return !hasPermission(perm, READ_ONLY);
    }
    export function isDeletable(perm: Flags): boolean {
        return !hasPermission(perm, NO_DELETE);
    }
}

export interface NetworkMeta {
    network_name: string;
    config_permission: ConfigFilePermission.Flags;
}

export interface GetNetworkMetasResponse {
    metas: Record<string, NetworkMeta>;
}

export type ShareKind = 'config' | 'enroll';

export interface CreateShareRequest {
    kind: ShareKind;
    name?: string;
    toml_config?: string;
    config_server_url?: string;
    secure_mode?: boolean;
    ttl_seconds?: number;
    max_uses?: number;
}

export interface ShareSummary {
    code: string;
    kind: ShareKind;
    name?: string | null;
    expires_at: string;
    max_uses: number;
    remaining_uses: number;
}

export interface MachineStreamError {
    message: string;
    offline: boolean;
}

export interface EventStreamErrorInfo {
    closed: boolean;
}

export interface MachineEventHandlers {
    onInstances?: (resp: ListNetworkInstanceIdResponse) => void;
    onNetworkInfo?: (resp: CollectNetworkInfoResponse) => void;
    onStreamError?: (err: MachineStreamError) => void;
    onOpen?: () => void;
    onError?: (err?: Event, info?: EventStreamErrorInfo) => void;
}

export interface JoinNetworkSource {
    deviceId: string;
    deviceLabel: string;
    instanceId: string;
    networkName?: string;
    online?: boolean;
}

export interface RemoteClient {
    get_node_toml_config?(inst_id: string): Promise<string>;
    validate_config(config: NetworkConfig): Promise<ValidateConfigResponse>;
    run_network(config: NetworkConfig, save: boolean): Promise<undefined>;
    get_network_info(inst_id: string): Promise<NetworkInstanceRunningInfo | undefined>;
    get_vpn_portal_info(inst_id: string): Promise<VpnPortalInfo | undefined>;
    add_vpn_portal_client(inst_id: string, client: { name: string, virtual_ip: string, groups: string[] }): Promise<undefined>;
    remove_vpn_portal_client(inst_id: string, name: string): Promise<undefined>;
    clear_vpn_portal_clients(inst_id: string): Promise<undefined>;
    list_network_instance_ids(): Promise<ListNetworkInstanceIdResponse>;
    delete_network(inst_id: string): Promise<undefined>;
    update_network_instance_state(inst_id: string, disabled: boolean): Promise<undefined>;
    save_config(config: NetworkConfig): Promise<undefined>;
    get_network_config(inst_id: string): Promise<NetworkConfig>;
    generate_config(config: NetworkConfig): Promise<GenerateConfigResponse>;
    parse_config(toml_config: string): Promise<ParseConfigResponse>;
    get_network_metas(instance_ids: string[]): Promise<GetNetworkMetasResponse>;
    subscribe_machine_events?(instId: string | undefined, handlers: MachineEventHandlers): () => void;
    create_share?(req: CreateShareRequest): Promise<ShareSummary>;
    revoke_share?(code: string): Promise<void>;
    share_base_url?(): string;
}
