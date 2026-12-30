import {read,request} from './client.ts'

export type Incident={rule:string;message:string;severity:'critical'|'warning';started:number;ended:number|null}
export type Runtime={
  health:'healthy'|'degraded'|'unavailable'|'unknown';at:number;uptime_seconds:number
  cpu_percent:number|null;rss_bytes:number|null;fds:number|null;http_p95_ms:number|null
  requests_per_second?:number;reports_per_second?:number
  streams:number;http_inflight:number;probe_ms:number;heartbeat_at:number|null;sample_at:number|null
  db_bytes:number|null;wal_bytes:number|null;disk_available_bytes:number|null;backup_at:number|null
  online?:number;synced?:number;failed?:number;pending?:number;fresh?:number
  gateway_instances:number|null;gateway_connected?:number;gateway_errors?:number;relay_bps?:number|null
  rpc_timeouts_total:number;rpc_seconds_total:number;rpc_calls_total:number;cleanup_ok:boolean|null
  convergence_ms:number|null;reconcile_ms:number|null;converging:number
  totals:Record<string,number>;alerts:Incident[]
}
type Status={sqlite:boolean;online:number;revisions:number;et:string;management_addr:string|null;management_listen?:string;version:string;runtime?:Runtime|null}
export type Measurement={at:number;cpu:number|null;rss:number|null;p95:number|null}

export type GatewaySettings = {revision:number; address:string; enabled:boolean; relay_data:boolean}
type Gateway = {listen:string; effective_address:string|null; settings:GatewaySettings}


export const systemApi = {
  async status(signal?:AbortSignal) {
    const value=await read<Status>('/status',signal)
    if(value.management_addr===undefined||!value.version||!value.et||
      !Number.isInteger(value.online)||!Number.isInteger(value.revisions)) throw Error('控制面状态不完整。')
    return value
  },
  events: (signal?:AbortSignal)=>read<{events:Incident[]}>('/status/events',signal),
  history: (range:'1h'|'24h',signal?:AbortSignal)=>
    read<{points:Measurement[]}>('/status/history?range='+range,signal),
  gateway: (signal?:AbortSignal)=>read<Gateway>('/gateway',signal),
  saveGateway: (settings:GatewaySettings)=>request<Gateway>('/gateway','PUT',settings),
}
