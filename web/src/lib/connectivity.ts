import type {DirectionQuality,LinkState} from '../api/telemetry.ts'
import {alerting,elevated} from './link-quality.ts'
import type {NetworkNode} from '../api'
import type {Stats, Telemetry} from '../policy'

type Report = {quality?:DirectionQuality;from:string; to:string; updatedAt:number; channels:Stats['peers']; route?:Stats['routes'][number]}
export type Link = {
  id:string; source:string; target:string; state:LinkState; direct:boolean; loss:number|null; reports:Report[]
}

// Internal overlay transports do not represent direct member connections.
export function directChannel(peer:Stats['peers'][number]) {
  const protocol = peer.protocol.toLowerCase()
  return protocol!=='ring' && protocol!=='derp'
}

// Index each reporting node once per sample. A current peer ID always wins
// over an address that a prior instance may also have used.
export function indexTargets(stats?:Stats|null) {
  const routes = new Map<number, Stats['routes'][number]>()
  const addresses = new Map<string, Stats['routes'][number]>()
  const channels = new Map<number, Stats['peers']>()
  for (const route of stats?.routes ?? []) {
    if (!routes.has(route.peer_id)) routes.set(route.peer_id,route)
    if (route.ip && !addresses.has(route.ip)) addresses.set(route.ip,route)
  }
  for (const peer of stats?.peers ?? []) {
    if (!directChannel(peer)) continue
    const list = channels.get(peer.peer_id)
    if (list) list.push(peer)
    else channels.set(peer.peer_id,[peer])
  }
  return (ip:string,id?:number|null)=>{
    const route = id==null ? addresses.get(ip) : routes.get(id)
    const target = id ?? route?.peer_id
    const next = route && route.next_hop!==route.peer_id ? route.next_hop : undefined
    return {channels:target==null ? [] : channels.get(target) ?? [],route,next}
  }
}

function latency(ms:number|null|undefined) {
  return ms!=null && Number.isFinite(ms) && ms>=0 ? ms : null
}

function fastestChannel(channels:Stats['peers']) {
  return channels.reduce((a,b)=>
    (latency(a.latency_ms)??Infinity) <= (latency(b.latency_ms)??Infinity) ? a : b)
}

// Each cell covers one reporting direction. A slow channel with high loss
// must remain visible as a warning even when a faster channel is healthy.
export function channelSummary(channels:Stats['peers']) {
  const best=channels.length ? fastestChannel(channels) : undefined
  let maxLoss:number|null=null
  for (const {loss_rate} of channels) {
    if (loss_rate!=null && loss_rate>=0 && loss_rate<=1) maxLoss=Math.max(maxLoss??0,loss_rate)
  }
  const protocols=new Set(channels.map(c=>c.protocol.toUpperCase() || '未知'))
  return {minLatency:latency(best?.latency_ms),maxLoss,protocols:[...protocols].sort()}
}

export type TargetOrder='nodes'|'minLatency'|'maxLoss'

// Build one row of the matrix. Direction, peer identity and missing values
// have exactly the same meaning in the grid, the target list and the path.
export function targetRows(nodes:NetworkNode[],readings:Map<string,Telemetry['nodes'][number]>,
  source:string,query:string,order:TargetOrder,lossOnly:boolean) {
  const lookup=indexTargets(readings.get(source)?.stats)
  const needle=query.toLowerCase().trim()
  const rows=nodes.flatMap(target=>{
    if (target.id===source || (needle && !target.name.toLowerCase().includes(needle) && !target.ip.includes(needle))) return []
    const {channels,route}=lookup(target.ip,readings.get(target.id)?.stats?.peer_id)
    const summary=channelSummary(channels)
    const quality=readings.get(source)?.quality?.[target.id]
    const degraded=channels.some(elevated)
    if (lossOnly && !degraded) return []
    return [{target,route,quality,count:channels.length,degraded,...summary}]
  })
  // Unknown measurements sort after all real samples, including zero.
  if(order!=='nodes')rows.sort((a,b)=>(b[order]??-1)-(a[order]??-1))
  return rows
}

// Prefer ET's reported default, then an active connection. The fastest
// reading is only a visual fallback and is never labeled as the default.
export function linkReading(link:Link, focus?:string) {
  const reports=link.direct ? link.reports.filter(r=>r.channels.length) : link.reports
  const report=reports.find(r=>r.from===(focus??link.source)) ?? reports[0]
  const from=report.from
  if (!link.direct) return {from,latency:latency(report.route?.latency_ms),protocol:report.route?.via_derp?'derp':'',loss:null}
  const active=report.channels.filter(c=>c.active)
  const best=report.channels.find(c=>c.is_default)??fastestChannel(active.length?active:report.channels)
  return {from,latency:latency(best.latency_ms),protocol:best.protocol,loss:best.loss_rate}
}

// Count unordered node pairs, not transports. Ignore the gateway's external
// peers and self routes. A missing report alone never proves a relay or outage.
export function linkSnapshot(nodes:NetworkNode[],telemetry?:Telemetry,visible?:ReadonlySet<string>) {
  const online = nodes.filter(n=>n.online)
  const live = new Set(online.map(n=>n.id))
  const readings = telemetry?.nodes.filter(n=>n.online && live.has(n.id) && n.stats) ?? []
  const byPeer = new Map(readings.filter(n=>n.stats!.peer_id!=null).map(n=>[n.stats!.peer_id,n.id]))
  const identified = new Set(byPeer.values())
  const byIP = new Map(online.filter(n=>!identified.has(n.id)).map(n=>[n.ip,n.id]))
  // Resolve identities across the whole network before limiting the overview
  // to its visible pairs. An off-screen peer ID must still win over an old IP.
  const shown=visible ? readings.filter(n=>visible.has(n.id)) : readings
  const observations=new Map(readings.map(r=>[r.id,r]))
  const links = new Map<string,Link>()
  function record(from:string,to:string,updatedAt:number,sample:Stats['routes'][number]|Stats['peers'][number]) {
    if (visible && !visible.has(to)) return
    const [source,target]=from < to ? [from,to] : [to,from]
    const id=source+':'+target
    let link=links.get(id)
    // A one-hop route alone is not evidence of an observed channel.
    const isRoute='next_hop' in sample
    if (isRoute && sample.next_hop===sample.peer_id && !link?.direct) return
    if (!link) {
      link={id,source,target,direct:false,loss:null,reports:[],state:'unknown'}
      links.set(id,link)
    }
    let report=link.reports.find(r=>r.from===from)
    if (!report) {
      const quality=observations.has(to)?observations.get(from)?.quality?.[to]:undefined
      if(quality)link.state=quality.pair_state
      report={from,to,updatedAt,channels:[],quality}
      link.reports.push(report)
    }
    if (isRoute) report.route=sample
    else {
      report.channels.push(sample)
      link.direct=true
      if (sample.loss_rate!=null) link.loss=Math.max(link.loss??0,sample.loss_rate)
    }
  }
  for (const {id,stats,updated_at} of shown) {
    if (!stats) continue
    for (const peer of stats.peers) {
      if (!directChannel(peer)) continue
      const target=byPeer.get(peer.peer_id)
      if (!target || id===target) continue
      record(id,target,updated_at,peer)
    }
  }
  for (const {id,stats,updated_at} of shown) {
    if (!stats) continue
    for (const route of stats.routes) {
      const target=byPeer.get(route.peer_id) ?? byIP.get(route.ip)
      if (!target || target===id) continue
      record(id,target,updated_at,route)
    }
  }
  return {edges:Array.from(links.values()),online:online.length,liveCount:live.size}
}

export function connectivity(nodes:NetworkNode[], telemetry?:Telemetry) {
  const {edges,online,liveCount}=linkSnapshot(nodes,telemetry)
  const direct=telemetry?.summary?.direct ?? edges.filter(p=>p.direct).length
  const relay=telemetry?.summary?.relay ?? edges.length-direct
  const pairs=(n:number)=>n*(n-1)/2
  const total=pairs(nodes.length)
  return {
    edges, total, direct, relay, online,
    offline:total-pairs(liveCount), unknown:pairs(liveCount)-direct-relay,
    degraded:edges.filter(p=>alerting(p.state)),
    partial:edges.filter(p=>p.state==='partial'),
  }
}
