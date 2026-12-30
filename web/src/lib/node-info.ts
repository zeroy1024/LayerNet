import {directChannel} from './connectivity.ts'
import type { NetworkNode, Resources } from '../api'
import type { Policy, Telemetry } from '../policy'
import {block, expandRefs, resolveObjects} from './firewall.ts'
import { addressNumber } from './network-fields.ts'
import { advancedOptions, customNames, options } from './engine/fields.ts'
import { vpnBindings } from './vpn.ts'

export interface NodeInfo {
  custom: string[]
  forwardingCustom: string[]
  role: '子网及 VPN 网关'|'子网网关'|'VPN 网关'|'普通节点'
  routes: number
  services: number
  firewall: number
  routeIds: string[]
  serviceIds: string[]
  firewallIds: string[]
}

export function nodeSummary(node:NetworkNode, resources:Resources):Pick<NodeInfo,'custom'|'role'> {
  const gateway = !!resources.subnets[node.id]?.length
  const vpn = resources.gateways.includes(node.id)
  const keys = new Set(resources.overrides[node.id])
  const custom = [...options,...advancedOptions].filter(o=>keys.has(o.id)).map(o=>o.name)
  if (node.mtu_override!==null) custom.unshift('MTU')
  return {custom,role:nodeRole(gateway,vpn)}
}

function nodeRole(gateway:boolean,vpn:boolean):NodeInfo['role'] {
  return gateway ? vpn ? '子网及 VPN 网关' : '子网网关' : vpn ? 'VPN 网关' : '普通节点'
}

// A VPN gateway may be enabled before it has a visible VPN network.
// Use the same enabled resources as the node list, independent of map layers.
export function nodeRoles(nodes:NetworkNode[],resources?:Resources,policy?:Policy) {
  const roles=new Map<string,NodeInfo['role']>()
  if (!resources && !policy) return roles
  const subnets=policy && new Set(policy.routes.filter(r=>r.enabled).map(r=>r.node_id))
  const vpn=new Set(policy ? policy.vpn.filter(p=>p.enabled).map(p=>p.node_id) : resources?.gateways)
  for (const {id} of nodes) {
    roles.set(id,nodeRole(subnets ? subnets.has(id) : !!resources?.subnets[id]?.length,vpn.has(id)))
  }
  return roles
}

export function nodeCustomNames(node:NetworkNode,policy:Policy) {
  const custom=customNames(policy.overrides[node.id]??{})
  if (node.mtu_override!==null) custom.unshift('MTU')
  return custom
}

export function nodeInfo(nodes:NetworkNode[],policy:Policy):Map<string,NodeInfo> {
  const resolved=resolveObjects(policy.firewall.objects).map
  const rules=policy.firewall.rules.map(rule=>{
    const src = expandRefs(rule.sources, resolved)
    const dst = expandRefs(rule.destinations, resolved)
    return {id:rule.id,any:src.any || dst.any,refs:[...src.intervals,...dst.intervals]}
  })
  const assigned=new Map<string,string[]>()
  for (const {client,portal} of vpnBindings(policy)) {
    const ips=assigned.get(portal.node_id)??[]
    ips.push(client.ip)
    assigned.set(portal.node_id,ips)
  }
  const pools=(policy.vpn_networks??[]).map(network=>({
    portals:new Set(network.portal_ids),range:block(network.cidr),
  }))
  const routes = policy.routes.map(route=>({...route,range:block(route.mapped_cidr??route.cidr)}))
  const targets = policy.services.map(service=>({service,ip:addressNumber(service.target_ip)}))
  return new Map(nodes.map(node=>{
    const overrides = policy.overrides[node.id] ?? {}
    const custom = nodeCustomNames(node,policy)
    const adv = overrides.advanced ?? {}
    const forwardingCustom:string[] = []
    if (adv.enable_manual_routes!==undefined || adv.routes!==undefined || adv.route_ids!==undefined || adv.excluded_route_ids!==undefined) forwardingCustom.push('路由接收')
    if (adv.enable_exit_node!==undefined || adv.exit_nodes!==undefined) forwardingCustom.push('出口节点')
    if (adv.socks5_port!==undefined) forwardingCustom.push('SOCKS5 代理')
    const owned = routes.filter(r=>r.node_id===node.id)
    const portals = policy.vpn.filter(p=>p.node_id===node.id)
    const deviceIps = assigned.get(node.id)??[]
    const linkedPools = pools.filter(pool=>portals.some(p=>pool.portals.has(p.id)))
    const gateway = owned.some(r=>r.enabled)
    const vpn = portals.some(p=>p.enabled)
    const role=nodeRole(gateway,vpn)
    const ranges = [block(node.ip),...owned.map(r=>r.range),...deviceIps.map(block)]
    // Count each saved rule/service once, even when both ends refer to this node.
    const routeIds = owned.map(route=>route.id)
    // A rule covering a whole VPN pool relates to all its gateways. A host
    // address follows only the device's current portal in this inventory.
    const firewallIds = rules.filter(({any,refs})=>
      any || refs.some(ref=>ref && (
        ranges.some(range=>range && range.start<=ref.end && ref.start<=range.end) ||
        linkedPools.some(({range})=>range && ref.start<=range.start && ref.end>=range.end)
      ))).map(rule=>rule.id)
    const serviceIds = targets.filter(({service,ip})=>service.node_id===node.id ||
      service.target_ip===node.ip || deviceIps.includes(service.target_ip) ||
      owned.some(r=>r.enabled && r.range && ip!==undefined && r.range.start<=ip && ip<=r.range.end))
      .map(({service})=>service.id)
    return [node.id,{
      custom,forwardingCustom,role,routeIds,serviceIds,firewallIds,
      routes:routeIds.length,services:serviceIds.length,firewall:firewallIds.length,
    }]
  }))
}

// Same undirected pairs as the topology. A transport and a route are not
// interchangeable, and one pair may use several transports.
export function directCounts(nodes:NetworkNode[],telemetry?:Telemetry) {
  if (telemetry?.summary) return new Map(telemetry.nodes.flatMap(n=>n.direct==null?[]:[[n.id,n.direct] as const]))
  const online = new Set(nodes.filter(n=>n.online).map(n=>n.id))
  const readings = telemetry?.nodes.flatMap(({id,online:connected,stats})=>
    online.has(id) && connected && stats?.peer_id!=null ? [{id,stats}] : []) ?? []
  const owners = new Map(readings.map(n=>[n.stats.peer_id,n.id]))
  const pairs = new Map(readings.map(n=>[n.id,new Set<string>()]))
  for (const reading of readings) {
    for (const channel of reading.stats.peers) {
      if (!directChannel(channel)) continue
      const other = owners.get(channel.peer_id)
      if (!other || other===reading.id) continue
      pairs.get(reading.id)?.add(other)
      pairs.get(other)?.add(reading.id)
    }
  }
  const counts = new Map<string,number>()
  for (const {id,stats} of readings) {
    const count = pairs.get(id)?.size
    // Peers can report before their counterparts do. An unresolved peer
    // should not make the UI claim that this node has no direct links.
    if (count!==undefined && (count || !stats.peers.some(directChannel))) counts.set(id,count)
  }
  return counts
}
