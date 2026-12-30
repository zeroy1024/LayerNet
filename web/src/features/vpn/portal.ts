import type {Network} from '../../api/networks.ts'
import type {Policy,Portal,VpnClient,VpnNetwork} from '../../api/policy.ts'
import {lookup} from '../../lib/policy/resources.ts'

type Context={network:Network;policy:Policy}
export type OpenVpnNetwork = (id?:string,focus?:string)=>void

export const linkedNetworks=(policy:Policy,id:string)=>policy.vpn_networks?.filter(n=>n.portal_ids.includes(id))??[]

export function portalLabel(network:Network,portal:Portal) {
  const node=lookup(network,portal.node_id)
  return portal.name===node ? node : portal.name+' · '+node
}

export const allowedIpsHelp='支持主网、VPN 网段、已启用的代理网段及其子网，用逗号或换行分隔。'

export function endpointError(value?:string) {
  if (!value) return ''
  const port=Number(value.split(':').at(-1))
  return value.length>260 || !/^(\[[\da-f:]+\]|[^\s:/?#@]+):\d+$/i.test(value) ||
    /^(0\.0\.0\.0|\[::\]):/.test(value) || !port || port>65535
    ? '请填写外部主机和端口，例如 vpn.example.org:51820。' : ''
}

function restriction({policy}:Context,nodeId:string,enabled:boolean) {
  if (enabled && policy.network_options?.credentials?.[nodeId])
    return '限时凭证节点不能启用 WireGuard 接入网关，请改用正式节点。'
  return ''
}

export function portalError(scope:Context,value:Portal):string {
  const {network,policy}=scope
  if (!network.nodes.some(n=>n.id===value.node_id)) return '请选择当前网络中的节点。'
  if (policy.vpn.some(p=>p.node_id===value.node_id && p.id!==value.id)) return '每个节点只能配置一个 WireGuard 接入网关。'
  if (policy.vpn.length>=128 && !policy.vpn.some(p=>p.id===value.id)) return '已达 128 个接入网关上限。'
  const blocked=restriction(scope,value.node_id,value.enabled)
  if (blocked) return blocked
  if (!value.name.trim() || [...value.name.trim()].length>48 || /\p{Cc}/u.test(value.name))
    return '网关名称须为 1 至 48 个字符，不能只含空白或包含控制字符。'
  if (!Number.isInteger(value.listen_port) || value.listen_port<1 || value.listen_port>65535)
    return 'UDP 监听端口须为 1 至 65535 的整数。'
  return endpointError(value.endpoint)
}

export const vpnStateName = {online:'在线', offline:'离线', connecting:'连接中', error:'异常', unknown:'未知'}

export function profileUnavailable(scope:Context, portal:Portal|undefined, client:VpnClient, group:VpnNetwork) {
  if (!group.enabled) return 'VPN 网络已停用'
  if (!portal) return '请先关联接入网关'
  const node = scope.network.nodes.find(n=>n.id===portal.node_id)
  if (!portal.enabled) return '网关已停用'
  if (!client.enabled) return '设备已停用'
  if (!portal.endpoint) return '请先配置外部接入地址'
  if (node?.revoked) return '网关已撤销授权'
  if (node?.observing) return '网关待接管'
  if (!node?.online) return '网关未连接'
  if (node.state!=='applied' || node.applied_revision!==node.revision) return '等待网关同步当前版本'
  return ''
}
