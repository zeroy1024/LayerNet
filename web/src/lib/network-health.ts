import type {Network,NetworkNode} from '../api/networks.ts'
import type {Telemetry} from '../api/telemetry.ts'
import {needsAttention} from './node-list.ts'
import {linkSnapshot} from './connectivity.ts'
import {alerting} from './link-quality.ts'

// The inventory counts active incidents. Event history includes recoveries
// and may cover a different time period. Never add those records to this total.
export function networkHealth(network:Network) {
  const vpn=new Set(network.resources?.gateways)
  const issues=network.nodes.filter(needsAttention).map(node=>{
    const subnets=network.resources?.subnets[node.id]?.length??0
    const role=subnets?(vpn.has(node.id)?'子网及 VPN 网关':'子网网关'):vpn.has(node.id)?'VPN 网关':''
    return {node,role,subnets}
  })
  issues.sort((a,b)=>Number(!!b.role)-Number(!!a.role) || Number(b.node.state==='error')-Number(a.node.state==='error'))
  const offline=issues.filter(item=>item.node.state==='offline').length
  const failures=issues.length-offline
  const degraded=network.degraded??0
  const gateways=issues.filter(item=>item.role).length
  const parts=[
    offline && offline+' 台离线', failures && failures+' 台同步失败', degraded && degraded+' 对通信质量异常',
  ].filter((part):part is string=>!!part)
  return {issues,gateways,degraded,parts,summary:parts.join(' · '),count:issues.length+degraded}
}

// A degraded pair is counted once. Open its worst measured direction first.
// No path is inferred from an old event or a missing peer report.
export function affectedPaths(nodes:NetworkNode[],telemetry?:Telemetry) {
  if(!telemetry)return []
  const names=new Map(nodes.map(n=>[n.id,n.name]))
  return linkSnapshot(nodes,telemetry).edges.flatMap(link=>{
    if(!alerting(link.state))return []
    const report=link.reports.filter(r=>r.quality?.state===link.state && r.quality?.alert_loss!=null)
      .sort((a,b)=>(b.quality?.alert_loss??0)-(a.quality?.alert_loss??0))[0]
    return report && report.quality?[{from:report.from,to:report.to,source:names.get(report.from),target:names.get(report.to),
      loss:report.quality.alert_loss!,quality:report.quality,at:report.updatedAt}]:[]
  }).sort((a,b)=>Number(b.quality.state==='critical')-Number(a.quality.state==='critical')||b.loss-a.loss)
}
