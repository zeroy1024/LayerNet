import type {Policy} from './policy.ts'
import {read, request} from './client.ts'

export type NodeState = 'waiting' | 'pending' | 'applied' | 'offline' | 'error'

export interface NetworkNode {
  observing: boolean
  revoked: boolean
  instance_id: string
  id: string
  name: string
  ip: string
  mtu_override: number | null
  effective_mtu: number
  revision: number
  applied_revision: number | null
  online: boolean
  state: NodeState
  observed_mtu: number | null
  observed_name: string | null
  observed_ip: string | null
  version: string | null
  error: string | null
}

type ResourceCount = {enabled:number; total:number}
export type Resources = {
  routes:ResourceCount; services:ResourceCount; firewall:ResourceCount; vpn:ResourceCount
  automatic:boolean; subnets:Record<string,string[]>; gateways:string[]
  overrides:Record<string,string[]>
}

export interface Network {
  resources?:Resources
  degraded?:number
  id: string
  name: string
  cidr: string
  mtu: number
  revision: number
  nodes: NetworkNode[]
}

export type Gateway = {address:string; relay_data:boolean}

export interface Overview {
  networks: Network[]
  management_addr: string|null
  gateway?: Gateway
}

export type NetworkEvent={id:number;node_id:string|null;at:number;message:string;kind:string}

export interface Enrollment {
  node: NetworkNode
  token: string
  management_url: string
}

export type Configuration =
  | {network: Pick<Network,'name'|'mtu'|'cidr'>}
  | {node: Pick<NetworkNode,'id'|'revision'|'name'|'ip'|'mtu_override'>}

export const pathOf = (network: Network, node?: Pick<NetworkNode,'id'>) =>
  '/networks/' + encodeURIComponent(network.id) + (node ? '/nodes/' + encodeURIComponent(node.id) : '')

export const api = {
  list: (signal?:AbortSignal) => read<Overview>('/networks', signal),
  createNetwork: (data: Pick<Network, 'name' | 'cidr' | 'mtu'>) =>
    request<Network>('/networks', 'POST', data),
  remove: (network: Network, node?: NetworkNode) =>
    request<unknown>(pathOf(network, node), 'DELETE', {revision: network.revision}),
  updateConfig: (network: Network, config: Configuration, policy: Policy) => {
    if ('network' in config)
      return request<Network>(pathOf(network), 'PATCH', {...config.network, revision:network.revision, policy})
    const {id,...fields}=config.node
    return request<NetworkNode>(pathOf(network,{id}), 'PATCH', {...fields,network_revision:network.revision,policy})
  },
}
