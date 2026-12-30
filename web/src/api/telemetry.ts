import {read} from './client.ts'
import {pathOf,type Network} from './networks.ts'

export type LinkState='healthy'|'unknown'|'partial'|'degraded'|'critical'
export type DirectionQuality={
  state:LinkState; pair_state:LinkState
  reason:'measured'|'unmeasured'|'pending'|'alternate'|'default'|'active'|'all'|'relayed'|'switching'
  healthy_channels:number; recovering:boolean
  worst_loss:number|null; alert_loss:number|null; detected_at:number|null; since:number|null; peak_loss:number|null
  reconnects:number; default_switches:number; active_switches:number
}
export type FecCounters={
  tx_sources:number; tx_repairs:number; tx_source_bytes:number; tx_repair_bytes:number
  rx_sources:number; rx_repairs:number; recovered:number; duplicates:number; invalid_packets:number
}
export type ChannelFec=FecCounters & {active:boolean; supported:boolean; delta:FecCounters|null}
export type LinkRange='15m'|'1h'|'24h'|'7d'
export type LinkMeasure={
  loss:number|null; rtt_ms:number|null; jitter_ms:number|null; bytes_per_sec:number|null
  fec?:Pick<FecCounters,'recovered'|'rx_sources'|'tx_source_bytes'|'tx_repair_bytes'> & {sources:number; repairs:number}
}
export type LinkPoint={
  at:number; gap:boolean; protocols:Record<string,LinkMeasure>
  reconnects:number; changes:{at:number;text:string}[]; omitted:number
}
export type LinkHistory={at:number;span:number;points:LinkPoint[]}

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
    channel?:number|null; observed_seconds?:number|null; is_default?:boolean|null
    active?:boolean|null; jitter_ms?:number|null; fec?:ChannelFec|null
    loss_band?:'unknown'|'normal'|'mild'|'high'|'severe'|'extreme'; confirmed_level?:number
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
    quality?:Record<string,DirectionQuality>
    direct?:number; rank?:number; trend:[number,number][]
  }[]
  summary?: {
    quality?:Record<LinkState,number>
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
  linkHistory:(net:Network,source:string,target:string,range:LinkRange,signal?:AbortSignal)=>
    read<LinkHistory>(pathOf(net)+'/link-history?'+new URLSearchParams({source,target,range}),signal),
  stats:(net:Network,signal?:AbortSignal)=>read<TelemetryResponse>(pathOf(net)+'/telemetry',signal),
  samples:(net:Network,node:string,signal?:AbortSignal)=>
    read<{samples:Sample[]}>(pathOf(net)+'/samples?node_id='+encodeURIComponent(node),signal),
  overview:(net:Network,signal?:AbortSignal)=>read<OverviewSamples>(pathOf(net)+'/samples?overview=true',signal),
}
