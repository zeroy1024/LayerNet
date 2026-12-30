import type {DirectionQuality,LinkState,Stats,LinkPoint,LinkMeasure} from '../api/telemetry.ts'
import {percent} from './link-format.ts'

type Peer=Stats['peers'][number]
export const qualityName:Record<LinkState,string>={
  healthy:'正常',unknown:'未知',partial:'部分通道异常',degraded:'通信质量下降',critical:'严重异常',
}
export const reasonName:Record<DirectionQuality['reason'],string>={
  measured:'直连通道正常',unmeasured:'测量不足',pending:'丢包待确认',alternate:'部分直连通道持续丢包',
  default:'默认通道持续丢包',active:'活跃通道持续丢包',all:'全部直连通道持续丢包',relayed:'选路经中继',switching:'通道切换观察中',
}
export function alerting(state?:LinkState){return state==='degraded'||state==='critical'}
export function elevated(c:Peer){
  return c.loss_band==='mild'||c.loss_band==='high'||c.loss_band==='severe'||c.loss_band==='extreme'
}
export function qualityLabel(q?:DirectionQuality){
  if(!q)return qualityName.unknown
  if(q.recovering)return '恢复观察'
  if(q.reason==='pending')return '待确认'
  return qualityName[q.state]
}
export function role(c:Peer){
  const flags=[c.is_default && '默认',c.active===true?'活跃':c.active===false?'低流量':''].filter(Boolean)
  return flags.join(' · ')
}
export function fecLabel(c:Peer){
  if(c.protocol.toLowerCase()!=='udp')return '—'
  return !c.fec?'未知':c.fec.active?'已激活':c.fec.supported?'未激活':'对端未声明支持'
}
export function overhead(f?:{tx_source_bytes:number;tx_repair_bytes:number}|null){
  return f && f.tx_source_bytes>0?percent(f.tx_repair_bytes/f.tx_source_bytes):'—'
}
export function recoveryShare(f:{rx_sources:number;recovered:number}){
  const received=f.rx_sources+f.recovered
  return percent(received>0?f.recovered/received:null)
}
export function fecCount(channels:Peer[]){
  const udp=channels.filter(c=>c.protocol.toLowerCase()==='udp')
  const known=udp.filter(c=>c.fec)
  if(!known.length)return '—'
  return known.filter(c=>c.fec?.active).length+' / '+udp.length+(known.length===udp.length?'':' · '+(udp.length-known.length)+' 未知')
}

export function channelLoss(channels:Peer[],scope:string){
  let result:number|null=null
  for(const c of channels){
    if(scope==='默认' && !c.is_default || scope==='活跃' && !c.active)continue
    if(c.loss_rate!=null && c.loss_rate>=0 && c.loss_rate<=1)result=Math.max(result??0,c.loss_rate)
  }
  return result
}

export type QualityMetric='loss'|'rtt_ms'|'jitter_ms'|'bytes_per_sec'|'recovered'|'overhead'
const tones:Record<string,string>={TCP:'blue',UDP:'teal',QUIC:'orange',WG:'green',WS:'red',WSS:'signal',FakeTCP:'primary'}
export function protocolTone(protocol:string){return Object.hasOwn(tones,protocol)?tones[protocol]:'muted'}
export function measure(m:LinkMeasure|undefined,key:QualityMetric):number|null{
  if(!m)return null
  if(key==='recovered')return m.fec?.recovered??null
  if(key==='overhead')return m.fec && m.fec.tx_source_bytes>0?m.fec.tx_repair_bytes/m.fec.tx_source_bytes:null
  return m[key]??null
}

export function series(points:LinkPoint[],span:number,protocol:string,key:QualityMetric){
  const result:{at:number;value:number|null}[]=[]
  let previous:number|undefined
  for(const p of points){
    if(previous!=null && (p.gap || p.at-previous>(span===5?15:span))) {
      result.push({at:(previous+p.at)/2,value:null})
    }
    result.push({at:p.at,value:measure(p.protocols[protocol],key)})
    previous=p.at
  }
  return result
}
