import type {Policy} from './policy'

export type NodeState = 'waiting' | 'pending' | 'applied' | 'offline' | 'error'

export interface NetworkNode {
  reserved_ip?:string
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
  automatic:boolean; devices:number; subnets:Record<string,string[]>; gateways:string[]
  overrides:Record<string,string[]>
}

export interface Network {
  resources?:Resources
  degraded?:number
  client_dhcp?:boolean
  id: string
  name: string
  cidr: string
  mtu: number
  revision: number
  nodes: NetworkNode[]
}

export type Coordinator = {address:string; relay_data:boolean}

export interface Overview {
  networks: Network[]
  management_addr: string|null
  coordinator?: Coordinator
}

export type NetworkEvent={id:number;node_id:string|null;at:number;message:string;kind:string}

export interface Enrollment {
  node: NetworkNode
  token: string
  management_url: string
}

// Only embed the native management URL issued by the server in a shell command.
export function clientCommand(address: string) {
  if (!/^tcp:\/\/[a-zA-Z0-9.-]+:[0-9]{1,5}\/[a-f0-9]{64}$/.test(address)) {
    throw new Error('管理地址格式错误')
  }
  return `ET_CONFIG_SERVER='${address}' easytier-core --secure-mode=true`
}

export type Configuration =
  | {network: Pick<Network,'name'|'mtu'|'cidr'>}
  | {node: Pick<NetworkNode,'id'|'revision'|'name'|'ip'|'mtu_override'>}

export const pathOf = (network: Network, node?: Pick<NetworkNode,'id'>) =>
  '/networks/' + encodeURIComponent(network.id) + (node ? '/nodes/' + encodeURIComponent(node.id) : '')

let clockOffsetMs = 0

export const serverNowMs = () => Date.now() + clockOffsetMs
export const serverNowSec = () => serverNowMs() / 1000

export function syncServerClock(response: Response) {
  const raw = response.headers.get('x-layernet-time')
  const parsed = raw ? Number(raw) : NaN
  const serverMs = Number.isFinite(parsed) && parsed > 0
    ? parsed
    : Date.parse(response.headers.get('date') ?? '')
  if (Number.isFinite(serverMs) && serverMs > 0) {
    clockOffsetMs = serverMs - Date.now()
  }
}

export async function request<T>(path: string, method = 'GET', body?: unknown, timeout = 15_000): Promise<T> {
  const response = await fetch('/api/v1' + path, {
    method,
    cache: 'no-store',
    redirect: 'error',
    headers: { 'Content-Type': 'application/json', 'X-LayerNet': '1' },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(timeout),
  })
  syncServerClock(response)
  if (response.status === 401 && path !== '/login') window.dispatchEvent(new Event('layernet-login'))
  if (response.status === 204) return undefined as T
  const json = await response.json().catch(() => null)
  if (!response.ok) throw new Error(json?.error || `控制面请求失败（HTTP ${response.status}）`)
  if (!json) throw new Error('控制面没有返回有效的 JSON 数据。')
  return json as T
}

export const api = {
  events: (network:Network) => request<{events:NetworkEvent[]}>(pathOf(network)+'/events'),
  list: async () => {
    const overview=await request<Overview>('/networks')
    // Addresses in a blueprint remain stable when ET negotiates leases.
    // Operational views display only leases verified for this revision.
    for (const network of overview.networks) {
      if (!network.client_dhcp) continue
      network.nodes=network.nodes.map(node=>({...node,reserved_ip:node.ip,
        ip:node.state==='applied' && node.observed_ip ? node.observed_ip : '待分配'}))
    }
    return overview
  },
  createNetwork: (data: Pick<Network, 'name' | 'cidr' | 'mtu'>) =>
    request<Network>('/networks', 'POST', data),
  addNode: (network: Network, data: {name: string; ip?: string; mtu_override?: number | null; revision?: number}) =>
    request<Enrollment>(pathOf(network) + '/nodes', 'POST', data),
  rotate: (network: Network, node: NetworkNode) =>
    request<Enrollment>(pathOf(network, node) + '/rotate', 'POST', {revision: network.revision}),
  revoke: (network: Network, node: NetworkNode) =>
    request<void>(pathOf(network, node) + '/revoke', 'POST', {revision: network.revision}),
  remove: (network: Network, node?: NetworkNode) =>
    request<unknown>(pathOf(network, node), 'DELETE', {revision: network.revision}),
  updateConfig: (network: Network, config: Configuration, policy: Policy) => {
    if ('network' in config)
      return request<Network>(pathOf(network), 'PATCH', {...config.network, revision:network.revision, policy})
    const {id,...fields}=config.node
    return request<NetworkNode>(pathOf(network,{id}), 'PATCH', {...fields,network_revision:network.revision,policy})
  },
}

export function message(error: unknown) {
  if (error instanceof TypeError) return '无法连接本地控制面，请确认 LayerNet 服务正在运行。'
  if (error instanceof DOMException && error.name === 'TimeoutError')
    return '请求超时。请刷新并确认当前数据后再操作。'
  return error instanceof Error ? error.message : '操作未完成，请稍后重试。'
}
