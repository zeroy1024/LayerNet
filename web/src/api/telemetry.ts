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
