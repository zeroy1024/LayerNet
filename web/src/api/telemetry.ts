import {read} from './client.ts'
import {pathOf,type Network} from './networks.ts'

export type NatType = 'OpenInternet' | 'NoPAT' | 'FullCone' | 'Restricted' | 'PortRestricted'
  | 'Symmetric' | 'SymUdpFirewall' | 'SymmetricEasyInc' | 'SymmetricEasyDec'
export type Stats = {
  counter_epoch?: string
  rx_bytes_per_sec: number|null
  tx_bytes_per_sec: number|null
  // A local adapter was observed, not proof of an established server session.
  derp_overlay?:boolean
  gateway?: 'connected'|'connecting'|'error'
  peer_id: number|null
  udp_nat_type: NatType | null
  tcp_nat_type: NatType | null
  rx_bytes: number
  tx_bytes: number
  peers: {
    peer_id:number; protocol:string; hole_punched:boolean|null; latency_ms:number|null; loss_rate:number|null
    rx_bytes:number; tx_bytes:number; rx_bytes_per_sec:number|null; tx_bytes_per_sec:number|null
  }[]
  routes: {peer_id:number; ip:string; hostname:string; next_hop:number; cost:number; latency_ms:number; cidrs:string[]; via_derp?:boolean}[]
  firewall: Record<string, {packets:number; bytes:number}> | null
  vpn: Record<string, {state:'online'|'offline'|'connecting'|'error'|'unknown'; ip:string}> | null
}
type Speed = {rx:number|null; tx:number|null}
export type Telemetry = {
  at:number
  nodes: {
    id:string; revision:number; online:boolean; updated_at:number; stats:Stats|null
    direct?:number; rank?:number; trend:[number,number][]
  }[]
  summary?: {
    current:Speed; peak:Speed; points:(Speed & {minute:number})[]
    direct:number; relay:number; firewall:Record<string,{packets:number; reporting:number}>
  }
}

export type Sample = {node_id:string; minute:number; rx:number; tx:number; counter_epoch:string}
export type Duplex = {rx:number|null; tx:number|null}
export type Point = Duplex & {minute:number}

export type NodeHistory = {day:Duplex; recent:Point[]}

export type OverviewSamples = {peaks:Record<string,Duplex>;points:Point[];nodes:(NodeHistory & {node_id:string})[]}

// The server sends the aggregate and trend on every complete response.
// A client-side projection may subsequently remove invalid aggregates.
export type TelemetryResponse = Telemetry & {
  summary:NonNullable<Telemetry['summary']>
  nodes:Array<Telemetry['nodes'][number] & {trend:[number,number][]}>
}

export const telemetryApi = {
  stats:(net:Network,signal?:AbortSignal)=>read<TelemetryResponse>(pathOf(net)+'/telemetry',signal),
  samples:(net:Network,node:string,signal?:AbortSignal)=>
    read<{samples:Sample[]}>(pathOf(net)+'/samples?node_id='+encodeURIComponent(node),signal),
  overview:(net:Network,signal?:AbortSignal)=>read<OverviewSamples>(pathOf(net)+'/samples?overview=true',signal),
}
