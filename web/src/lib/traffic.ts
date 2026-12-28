import {useQuery} from '@tanstack/react-query'
import {pathOf, request, type Network} from '../api.ts'
import type {Telemetry} from '../policy'

export const periods = {'15':'近 15 分钟','60':'近 1 小时','360':'近 6 小时','1440':'近 24 小时'}

export type Sample = {node_id:string; minute:number; rx:number; tx:number; counter_epoch?:string|null}
export type Duplex = {rx:number|null; tx:number|null}
export type Point = Duplex & {minute:number}

export function useSamples(network:Network,nodeId:string) {
  return useQuery({
    queryKey:['samples',network.id,nodeId],
    queryFn:()=>request<{samples:Sample[]}>(pathOf(network)+'/samples?node_id='+encodeURIComponent(nodeId)),
    enabled:network.nodes.length>0,
    staleTime:15_000,refetchInterval:30_000,
  })
}

type OverviewSamples = {peaks:Record<string,Duplex>;points:Point[];nodes:(NodeHistory & {node_id:string})[]}

export function useOverviewSamples(network:Network) {
  return useQuery({
    queryKey:['samples',network.id,'overview',network.nodes.map(n=>n.id)],
    queryFn:()=>request<OverviewSamples>(pathOf(network)+'/samples?overview=true'),
    enabled:network.nodes.length>0,
    staleTime:15_000,refetchInterval:30_000,
  })
}

function format(n:number|null|undefined, base:number, units:string[]) {
  if (n==null || !Number.isFinite(n) || n<0) return '—'
  const unit = Math.min(units.length-1, Math.floor(Math.log(Math.max(1,n)) / Math.log(base)))
  return Number((n / base ** unit).toFixed(2))+' '+units[unit]
}

export const bytes = (n:number|null|undefined)=>format(n,1024,['B','KB','MB','GB','TB','PB'])
export const rate = (bps:number|null|undefined)=>format(bps,1000,['bps','Kbps','Mbps','Gbps','Tbps'])
export const total = ({rx,tx}:Duplex)=>rx==null && tx==null ? null : (rx??0)+(tx??0)
const empty = ():Duplex=>({rx:null,tx:null})

export function add(sum:Duplex,delta:Duplex) {
  if (delta.rx!=null) sum.rx=(sum.rx??0)+delta.rx
  if (delta.tx!=null) sum.tx=(sum.tx??0)+delta.tx
}

function difference(before:number,after:number,scale:number) {
  return Number.isFinite(before) && Number.isFinite(after) && before>=0 && after>=before ? (after-before)*scale : null
}

type NodeHistory = {day:Duplex; recent:Point[]}

// The API returns the last counter reading of each minute in chronological
// order. Require adjacent readings per node before adding to the network.
export function history(samples:Sample[], ids:string[], now:number) {
  const previous = new Map<string,Sample>()
  const points:Point[] = Array.from({length:1440},(_,i)=>({minute:now-1439+i,...empty()}))
  const nodes = new Map<string,NodeHistory>(ids.map(id=>[id,{
    day:empty(), recent:points.slice(-15).map(p=>({...p})),
  }]))
  const day=empty()
  for (const sample of samples) {
    const row = nodes.get(sample.node_id)
    if (!row || sample.minute>now || sample.minute<now-1440) continue
    const prior = previous.get(sample.node_id)
    previous.set(sample.node_id,sample)
    if (!prior || prior.minute!==sample.minute-1 || prior.counter_epoch!==sample.counter_epoch) continue
    const delta={
      rx:difference(prior.rx,sample.rx,1),
      tx:difference(prior.tx,sample.tx,1),
    }
    const age=now-sample.minute
    add(day,delta)
    add(row.day,delta)
    add(points[1439-age],delta)
    if (age<15) add(row.recent[14-age],delta)
  }
  return {day,nodes,points}
}

// The server omits unmeasured intervals. Place each returned point by timestamp
// so a missing report remains a gap, including while the next fetch is pending.
export function overviewHistory(data:OverviewSamples|undefined,ids:string[],now:number) {
  const result=history([],ids,now)
  if (!data) return result
  for (const point of data.points) {
    const slot=result.points.at(point.minute-now+1439)
    if (slot?.minute===point.minute) add(slot,point)
  }
  for (const {node_id,day,recent} of data.nodes) {
    const row=result.nodes.get(node_id)
    if (!row) continue
    add(result.day,day)
    add(row.day,day)
    for (const point of recent) {
      const slot=row.recent.at(point.minute-now+14)
      if (slot?.minute===point.minute) add(slot,point)
    }
  }
  return result
}

// Rates arrive with the first snapshot. Never derive a speed from browser time.
export function nodeSpeed(row?:Telemetry['nodes'][number]):Duplex {
  const stats=row?.online ? row.stats : null
  return {
    rx:stats?.rx_bytes_per_sec==null ? null : stats.rx_bytes_per_sec*8,
    tx:stats?.tx_bytes_per_sec==null ? null : stats.tx_bytes_per_sec*8,
  }
}

export function shortRates(points:Point[], now:number) {
  const end=Math.floor(now/5)
  const bySlot=new Map(points.map(p=>[Math.round(p.minute*12),p]))
  return Array.from({length:180},(_,i)=>{
    const slot=end-179+i
    return bySlot.get(slot)??{minute:slot/12,...empty()}
  })
}

// The current minute is still being written. Only place a real live rate
// at the end of the chart, never treat a partial minute as a full one.
export function throughput(points:Point[], minutes:number, current:Duplex) {
  return points.slice(-minutes).map(({minute,rx,tx},i)=>i===minutes-1 ?
    {minute,...current} :
    {minute,rx:rx==null?null:rx*8/60,tx:tx==null?null:tx*8/60})
}
