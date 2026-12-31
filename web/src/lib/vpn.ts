import type {Network} from '../api'
import type {Policy, Portal, Telemetry, VpnClient, VpnNetwork} from '../policy'
import {addressNumber, addressUsage, cidrError, networkPool, routeCidrError} from './network-fields.ts'

export const portalLimit=64
export const vpnNetworkLimit=128
export const vpnDeviceLimit=512
export const vpnNetworkLabel=(group:VpnNetwork)=>group.name+' · '+group.cidr

export type Binding = {client:VpnClient; portal:Portal; network:VpnNetwork}

// A client occupies a single portal, even when its network has many.
// Keep disabled clients for inventory and explicit address references.
export function vpnBindings(policy:Policy) {
  const portals=new Map(policy.vpn.map(p=>[p.id,p]))
  const result:Binding[]=[]
  for (const network of policy.vpn_networks??[]) {
    for (const client of network.clients) {
      const portal=portals.get(client.portal_id)
      if (portal && network.portal_ids.includes(portal.id)) result.push({client,portal,network})
    }
  }
  return result
}

export function activeBinding({client,portal,network}:Binding) {
  return client.enabled && portal.enabled && network.enabled
}

// The previous gateway can still report a live session after a switch.
// Only accept a report for the current binding, IP and applied node version.
export function vpnStates({network,policy,stats}:{network:Network;policy:Policy;stats?:Telemetry}) {
  const nodes=new Map(network.nodes.map(n=>[n.id,n]))
  const reports=new Map(stats?.nodes.filter(n=>n.online).map(n=>[n.id,n.stats?.vpn]))
  const portals=new Map(policy.vpn.map(p=>[p.id,p]))
  return (entry:VpnNetwork,client:VpnClient)=>{
    const portal=portals.get(client.portal_id)
    // A disabled binding expects no report. A missing report on an active
    // binding is unknown and must not be counted as offline.
    if (!entry.enabled || !client.enabled || !portal?.enabled) return null
    const node=nodes.get(portal.node_id)
    const report=reports.get(portal.node_id)?.[client.id]
    if (!node?.online || node.revoked || node.observing || node.state!=='applied' ||
      node.applied_revision!==node.revision || report?.ip!==client.ip) return
    return report.state
  }
}

// Capacity counts enabled device records, including those assigned to a
// disabled portal or network. Exclude the device currently being edited.
export function portalLoads(bindings:Binding[],excluding?:string) {
  const loads=new Map<string,number>()
  for (const {portal,client} of bindings) {
    if (client.enabled && client.id!==excluding) loads.set(portal.id,(loads.get(portal.id)??0)+1)
  }
  return loads
}

export function vpnUsage(network:VpnNetwork) {
  return addressUsage(networkPool(network),new Set(network.clients.map(c=>c.ip)))
}

function range(cidr:string) {
  const [ip,prefix]=cidr.split('/')
  const start=addressNumber(ip)!
  return {start,end:start+2**(32-Number(prefix))-1}
}

function overlaps(a:string,b:string) {
  const left=range(a),right=range(b)
  return left.start<=right.end && right.start<=left.end
}

// Main network and proxy editors call this after validating their own CIDR.
export function vpnOverlapError(policy:Policy,cidr:string) {
  const conflict=policy.vpn_networks?.find(n=>overlaps(cidr,n.cidr))
  return conflict ? '与 VPN 网络 '+conflict.name+' 的地址池 '+conflict.cidr+' 重叠。' : ''
}

export function vpnAddressError(network:VpnNetwork,client:VpnClient) {
  const ip=addressNumber(client.ip)
  if (ip===undefined) return '请填写完整的 IPv4 地址。'
  const {start,end}=range(network.cidr)
  if (ip<=start || ip>=end) return '请使用 VPN 地址池内的可用地址，不能使用网络地址或广播地址。'
  return network.clients.some(c=>c.ip===client.ip && c.id!==client.id) ? '此地址已被其他设备占用。' : ''
}

const advertised=(policy:Policy)=>policy.routes.filter(r=>r.enabled).map(r=>r.mapped_cidr??r.cidr)

export function vpnCidrError(et:string,policy:Policy,vpn:VpnNetwork) {
  const invalid=cidrError(vpn.cidr)
  if (invalid) return invalid
  const {start,end}=range(vpn.cidr)
  const mappedSources=policy.routes.filter(r=>r.enabled && r.mapped_cidr).map(r=>r.cidr)
  const others=[et,...advertised(policy),...mappedSources,...(policy.vpn_networks??[]).filter(n=>n.id!==vpn.id).map(n=>n.cidr)]
  const conflict=others.find(cidr=>overlaps(vpn.cidr,cidr))
  if (conflict) return '与现有网段 '+conflict+' 重叠。请使用独立的网段。'
  const outside=vpn.clients.find(c=>{
    const ip=addressNumber(c.ip)!
    return ip<=start || ip>=end
  })
  return outside ? '新地址池无法容纳设备 '+outside.name+' 的地址 '+outside.ip+'。' : ''
}

export function vpnRoutesError(et:string,policy:Policy,routes:string[]) {
  if (routes.length>128) return '最多指定 128 条路由。'
  const ranges=[et,...advertised(policy),...(policy.vpn_networks??[]).map(n=>n.cidr)].map(range)
  for (const cidr of routes) {
    const error=routeCidrError(cidr,true)
    if (error) return error
    const {start,end}=range(cidr)
    if (!ranges.some(r=>r.start<=start && r.end>=end))
      return cidr+' 不属于当前网络、已启用的代理路由或 VPN 网段。'
  }
  return ''
}

export function deviceRoutes(et:string,policy:Policy,network:VpnNetwork,client?:VpnClient) {
  if (client?.allowed_ips?.length) return client.allowed_ips
  if (network.allowed_ips?.length) return network.allowed_ips
  return [et,network.cidr,...advertised(policy)]
}

export function sameDeviceRoutes(before:string[],after:string[]) {
  const previous=new Set(before)
  return previous.size===new Set(after).size && after.every(route=>previous.has(route))
}

export const splitRoutes=(value:string)=>value.split(/[,，\s]+/).filter(Boolean)
