import type {Advanced} from './engine.ts'
import {read,request} from './client.ts'
import {pathOf,type Configuration,type Network} from './networks.ts'
import type {DerpMap} from '../lib/derp.ts'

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
export type VpnClient = {allowed_ips?: string[]; id: string; name: string; ip: string; enabled: boolean; portal_id: string}
export type Portal = GatewayResource & {endpoint?:string; listen_port: number}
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
  network_options?: import('../lib/network-options.ts').NetworkOptions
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
  read: (net: Network,signal?:AbortSignal) => read<Policy>(pathOf(net) + '/policy',signal),
  derpMap: (net:Network,source:string) => request<DerpMap>(pathOf(net)+'/derp-map','POST',{source}),

  preview: (net: Network, policy: Policy, config?: Configuration, reset_mtu?: string[]) =>
    request<Preview>(pathOf(net) + '/preview', 'POST', {revision: net.revision, policy, ...config, reset_mtu}),
  save: (net: Network, policy: Policy, reset_mtu?: string[]) =>
    request<Policy>(pathOf(net) + '/policy', 'PUT', {revision: net.revision, policy, reset_mtu}),
  check: (net: Network, flow: TestFlow) =>
    request<Decision>(pathOf(net) + '/check', 'POST', flow),
  profile: (net: Network, id: string) =>
    request<{config:string}>(pathOf(net) + '/vpn/' + encodeURIComponent(id) + '/profile', 'POST', {}),
}
