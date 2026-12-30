import type {NetworkNode} from '../api'
import type {Policy,Route,Telemetry} from '../policy'
import {expandRefs, resolveObjects} from './firewall.ts'
import {addressNumber} from './network-fields.ts'
import {receives} from './route-selection.ts'
import {activeBinding,vpnBindings} from './vpn.ts'

export const prefixOf = (route:Route)=>route.mapped_cidr ?? route.cidr

export function recipients(nodes:NetworkNode[],policy:Policy,route:Route) {
  return nodes.filter(n=>!n.revoked && !n.observing && receives(policy,n,route))
}

// Only remove an ID selection, never an independent literal prefix. Preserve []
// so dropping the last selection cannot silently re-enable inherited routes.
export function updateRoute(policy:Policy,route:Route,remove=false) {
  const exists=policy.routes.some(r=>r.id===route.id)
  const routes=remove ? policy.routes.filter(r=>r.id!==route.id)
    : exists ? policy.routes.map(r=>r.id===route.id?route:r) : [...policy.routes,route]
  const next={...policy,routes}
  const without=(ids:string[])=>ids.filter(id=>id!==route.id)
  for (const key of ['route_ids','excluded_route_ids'] as const) {
    const defaults=next.defaults.advanced
    if (remove && defaults?.[key]?.includes(route.id)) {
      next.defaults={...next.defaults,advanced:{...defaults,[key]:without(defaults[key])}}
    }
    for (const [id,settings] of Object.entries(next.overrides)) {
      const advanced=settings.advanced
      if ((!remove && id!==route.node_id) || !advanced?.[key]?.includes(route.id)) continue
      if (next.overrides===policy.overrides) next.overrides={...policy.overrides}
      next.overrides[id]={...settings,advanced:{...advanced,[key]:without(advanced[key])}}
    }
  }
  return next
}

// References to literal addresses are informational. A matching CIDR does
// not prove a firewall match, a device's installed route or reachability.
export function references(policy:Policy,route:Route) {
  const [network,bits]=prefixOf(route).split('/')
  const first=addressNumber(network)!
  const end=first+2**(32-Number(bits))
  const touches=(text:string)=>{
    const [ip,mask='32']=text.split('/')
    const start=addressNumber(ip)
    return start!==undefined && start<end && start+2**(32-Number(mask))>first
  }
  const services=policy.services.filter(s=>touches(s.target_ip))
  const resolved=resolveObjects(policy.firewall.objects).map
  const rules=policy.firewall.rules.filter(r=>{
    const src=expandRefs(r.sources, resolved)
    const dst=expandRefs(r.destinations, resolved)
    return [...src.intervals,...dst.intervals].some(iv=>iv.start<end && iv.end>=first)
  })
  const devices=vpnBindings(policy).flatMap(binding=>{
    const {client,network}=binding
    const allowed=client.allowed_ips?.length ? client.allowed_ips : network.allowed_ips
    if (allowed?.length ? !allowed.some(touches) : !route.enabled) return []
    const source=client.allowed_ips?.length ? '设备指定' : network.allowed_ips?.length ? 'VPN 网络指定' :
      '默认路由范围'
    return [{id:client.id,name:client.name,active:activeBinding(binding),source}]
  })
  const networks=(policy.vpn_networks??[]).filter(n=>n.allowed_ips?.some(touches))
  return {services,rules,devices,networks}
}

export function advertisement(stats:Telemetry|undefined, gateway:NetworkNode, route:Route, now:number) {
  const reports=new Map(stats?.nodes.filter(n=>n.online && n.updated_at>0 && now-n.updated_at<30)
    .map(n=>[n.id,n.stats]))
  const owner=reports.get(gateway.id)?.peer_id
  // ET peers and routes belong to one snapshot. Never infer a gateway from
  // display names or a stale IP after a session restart.
  return (source:NetworkNode)=>{
    const reading=reports.get(source.id)
    if (!route.enabled || !gateway.online || gateway.observing || gateway.revoked ||
      gateway.state!=='applied' || gateway.applied_revision!==gateway.revision ||
      !source.online || owner==null || !reading) return '暂无上报'
    return reading.routes.some(r=>r.peer_id===owner && r.cidrs.includes(prefixOf(route))) ? '已通告' : '未见通告'
  }
}
