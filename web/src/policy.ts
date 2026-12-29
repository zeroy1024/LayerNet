import {request, pathOf, type Configuration, type Network} from './api'
export {effectiveSettings, setAdvanced} from './lib/advanced'

export type Advanced = {
  disable_encryption?:false
  disable_ipv6?:boolean
  enable_exit_node?:boolean
  no_tun?:boolean
  use_smoltcp?:boolean
  disable_p2p?:boolean
  relay_all_peer_rpc?:boolean
  multi_thread?:boolean
  bind_device?:boolean
  enable_kcp_proxy?:boolean
  disable_kcp_input?:boolean
  proxy_forward_by_system?:boolean
  enable_private_mode?:boolean
  enable_quic_proxy?:boolean
  disable_quic_input?:boolean
  disable_sym_hole_punching?:boolean
  p2p_only?:boolean
  lazy_p2p?:boolean
  need_p2p?:boolean
  disable_upnp?:boolean
  enable_udp_broadcast_relay?:boolean
  prefer_peer_relay?:boolean
  enable_udp_fec?:boolean
  enable_udp_fec_kcp?:boolean
  enable_udp_fec_quic?:boolean
  ipv6_public_addr_auto?:boolean
  listener_urls?:string[]
  mapped_listeners?:string[]
  dev_name?:string
  instance_recv_bps_limit?:string
  relay_network_whitelist?:string[]
  enable_manual_routes?:boolean
  route_ids?:string[]
  excluded_route_ids?:string[]
  routes?:string[]
  socks5_port?:number
  exit_nodes?:string[]
  socket_mark?:number
  data_compress_algo?:'none'|'zstd'|'lzo'
  encryption_algorithm?:'aes-gcm'|'aes-256-gcm'|'chacha20'
  ipv6_public_addr_provider?:boolean
  ipv6_public_addr_prefix?:string
  dhcpv6?:boolean
  dhcp_ipv6_cidr?:string
}

export type Settings = {
  latency_first: boolean
  magic_dns: boolean
  relay: boolean
  udp_punch: boolean
  tcp_punch: boolean
  advanced?: Advanced
}
export type GatewayResource = {id: string; name: string; node_id: string; enabled: boolean}
export type Route = GatewayResource & {cidr: string; mapped_cidr?:string}
export type Service = GatewayResource & {
  protocol: 'tcp' | 'udp'
  bind_ip: string
  bind_port: number
  target_ip: string
  target_port: number
}
export type VpnClient = {allowed_ips?: string[]; id: string; name: string; ip: string; enabled: boolean; portal_id?: string}
export type Portal = GatewayResource & {endpoint?:string; listen_port: number; clients: VpnClient[]}
export type VpnNetwork = {
  id:string
  name:string
  cidr:string
  enabled:boolean
  portal_ids:string[]
  allowed_ips?:string[]
  clients:VpnClient[]
}
export type Action = 'allow' | 'deny'
export type Protocol = 'any' | 'tcp' | 'udp' | 'icmp'
export type AddressObject = {
  id: string
  name: string
  entries?: string[]
  children?: string[]
}
export type Rule = {
  id: string
  name: string
  enabled: boolean
  sources: string[]
  destinations: string[]
  protocols: Protocol[]
  source_ports?: string
  ports: string
  action: Action
}
export type Policy = {
  network_options?: import('./lib/network-options').NetworkOptions
  defaults: Settings
  overrides: Record<string, Partial<Settings>>
  peers: string[]
  peer_owners?: Record<string,string>
  listen_port?: number
  ipv4_pool?: {automatic:boolean; start:string; end:string}
  routes: Route[]
  services: Service[]
  firewall: {default_action: Action; objects?: AddressObject[]; rules: Rule[]}
  vpn: Portal[]
  vpn_networks?: VpnNetwork[]
}
export type Preview = {
  affected: string[]
  impacts: Record<string,'rebuild'|'patch'|'unchanged'>
  warnings: string[]
}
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
export type Decision = {
  revision:number; action:Action; rule_id:string|null; reason:string
  forwarding?: {
    service_id:string; matched:'listener'|'target'
    entry:{ip:string; action:Action; rule_id:string|null}|null
  }[]
}
export type TestFlow = {
  source:string; source_port:number; destination:string; port:number
  protocol:Exclude<Protocol,'any'>
}

export const policyApi = {
  read: (net: Network) => request<Policy>(pathOf(net) + '/policy'),

  preview: (net: Network, policy: Policy, config?: Configuration, reset_mtu?: string[]) =>
    request<Preview>(pathOf(net) + '/preview', 'POST', {revision: net.revision, policy, ...config, reset_mtu}),
  save: (net: Network, policy: Policy, reset_mtu?: string[]) =>
    request<Policy>(pathOf(net) + '/policy', 'PUT', {revision: net.revision, policy, reset_mtu}),
  check: (net: Network, flow: TestFlow) =>
    request<Decision>(pathOf(net) + '/check', 'POST', flow),
  profile: (net: Network, id: string) =>
    request<{config:string}>(pathOf(net) + '/vpn/' + encodeURIComponent(id) + '/profile', 'POST', {}),
}
