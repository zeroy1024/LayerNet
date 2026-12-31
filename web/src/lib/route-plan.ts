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
    return [{id:client.id,networkId:network.id,name:client.name,active:activeBinding(binding),source,custom:!!client.allowed_ips?.length}]
  })
  const networks=(policy.vpn_networks??[]).filter(n=>n.allowed_ips?.some(touches))
  return {services,rules,devices,networks}
}

// Both the table and the detail panel read the same fresh receiver reports.
// A report for a different peer or a previous revision is not confirmation.
export function routeReports(stats:Telemetry|undefined,now:number) {
  const reports=new Map<string,{peer:number|null;revision:number;prefixes:Map<number,Set<string>>}>()
  for(const row of stats?.nodes??[]){
    if(!row.online || !row.stats || !row.updated_at || Math.abs(now-row.updated_at)>=30)continue
    const prefixes=new Map<number,Set<string>>()
    for(const route of row.stats.routes) {
      if(!route.cidrs.length)continue
      const entries=prefixes.get(route.peer_id)??new Set<string>()
      // ET omits the prefix on single-host advertisements.
      for(const cidr of route.cidrs)
        entries.add(!cidr.includes('/') && addressNumber(cidr)!==undefined ? cidr+'/32' : cidr)
      prefixes.set(route.peer_id,entries)
    }
    reports.set(row.id,{peer:row.stats.peer_id,revision:row.revision,prefixes})
  }
  return reports
}

export function advertisement(reports:ReturnType<typeof routeReports>,gateway:NetworkNode|undefined,route:Route) {
  const report=gateway && reports.get(gateway.id)
  const owner=report?.peer
  const ready=route.enabled && gateway?.online && !gateway.observing && !gateway.revoked &&
    gateway.state==='applied' && gateway.applied_revision===gateway.revision && report?.revision===gateway.revision
  return (source:NetworkNode)=>{
    const reading=reports.get(source.id)
    if(!ready || owner==null || !source.online || !reading || reading.revision!==source.revision)return '暂无上报'
    return reading.prefixes.get(owner)?.has(prefixOf(route))?'已通告':'未见通告'
  }
}

export function routeSummary(receivers:NetworkNode[],reported:ReturnType<typeof advertisement>) {
  let seen=0,missing=0
  for(const node of receivers){
    const result=reported(node)
    if(result==='已通告')seen++
    else if(result==='未见通告')missing++
  }
  return {seen,missing,unknown:receivers.length-seen-missing}
}
