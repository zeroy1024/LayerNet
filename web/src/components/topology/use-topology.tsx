import {useEffect, useReducer, useState, useSyncExternalStore, type CSSProperties} from 'react'
import {useViewChoice} from '@/hooks/use-view-choice'
import type {Edge} from '@xyflow/react'
import {Pause, Play} from 'lucide-react'
import {Button, Tooltip, TooltipContent, TooltipTrigger} from '@/components/ui'
import {alerting,qualityName} from '@/lib/link-quality'
import {linkReading, type Link} from '@/lib/connectivity'
import {labelPositions, type LabelBox} from '@/lib/topology-layout'
import {linkIntensity, linkTraffic, type LinkRates} from '@/lib/link-traffic'
import {serverNowMs, serverNowSec, type NetworkNode} from '@/api'
import {flowRate, millis, percent} from '@/lib/link-format'
import {qualityEdges, canAnimate, watchMotion, type Line, type QualityEdge} from '@/components/topology/map-elements'
import {LinkQuality, type OpenPath} from '@/components/topology/link-quality'

const noTraffic:LinkRates={forward:null,reverse:null}

export function useTopology(nodes:NetworkNode[],links:Link[],openPath:OpenPath,
  {focus,layout,dim=false}:{focus?:string; layout?:LabelBox[]; dim?:boolean}) {
  const [inspected,setInspected]=useState<string>()
  const [motionMode,setMotionMode]=useViewChoice('motion',['paused','playing'],'playing')
  const paused=motionMode==='paused'
  const motion=useSyncExternalStore(watchMotion,canAnimate)
  const [,expire]=useReducer(n=>n+1,0)
  const {rates,expires}=linkTraffic(links,serverNowSec())
  // A failed or stalled refresh must not keep the last packets moving.
  useEffect(()=>{
    if (!Number.isFinite(expires)) return
    const timer=window.setTimeout(expire,Math.max(0,expires*1000-serverNowMs())+1)
    return ()=>window.clearTimeout(timer)
  },[expires])
  const byId=new Map(nodes.map(n=>[n.id,n]))
  const peers=new Map<string,Line>()
  const edges:QualityEdge[]=links.map(link=>{
    const {source,target,direct}=link
    const related=focus===source || focus===target
    const peer=byId.get(source===focus?target:source)!
    const {latency,from,protocol,loss}=linkReading(link,focus)
    const to=from===source ? target : source
    const delay=millis(latency)
    const degraded=alerting(link.state)
    const direction=byId.get(from)!.name+' → '+byId.get(to)!.name
    const transport=direct ? (protocol.toUpperCase()||'协议未知') :
      protocol==='derp'?'DERP 中继路径':'中继路径'
    const traffic=rates.get(link.id)
    const speed=traffic && {tx:flowRate(link,traffic,from),rx:flowRate(link,traffic,to)}
    const worstLoss=(degraded||link.state==='partial') && link.direct && link.loss!==loss ? link.loss : null
    const description=direction+' · '+qualityName[link.state]+'\n延迟 '+delay+' · '+transport+(direct?' · 丢包率 '+percent(loss):'')+
      (speed?'\n发送 '+speed.tx+' · 接收 '+speed.rx:'')+
      (worstLoss!=null?'\n双向最高探测丢包 '+percent(worstLoss):'')
    const line={link,peer,direction,transport,delay,loss,worstLoss,speed,open:()=>setInspected(link.id)}
    if (related) peers.set(peer.id,line)
    // Let in-flight packets finish even if this sample is zero or expires.
    const packets=direct && motion && !dim && !paused && (!focus || related) ? traffic??noTraffic : undefined
    return {
      id:link.id,source,target,type:'quality',data:{line,packets},ariaLabel:description,
      className:'ln-link'+(related?' is-related':focus || dim?' is-dim':'')+(direct?'':' is-relay')+' is-'+link.state,
      style:{strokeDasharray:direct?undefined:'5 4','--link-load':linkIntensity(traffic)} as CSSProperties,
      interactionWidth:related?20:12,zIndex:related?1:0,selectable:false,focusable:false,
    }
  })
  if (focus && layout && peers.size) {
    const positions=labelPositions([...peers.values()].map(line=>line.link),layout,focus)
    for (const line of peers.values()) line.labelAt=positions.get(line.link.id)
  }
  const dialog=inspected && <LinkQuality link={links.find(l=>l.id===inspected)} traffic={rates.get(inspected)} nodes={byId}
    focus={focus} openPath={openPath} onClose={()=>setInspected(undefined)}/>
  const label=paused?'播放流量动画':'暂停流量动画'
  const toggleMotion=()=>setMotionMode(paused?'playing':'paused')
  const motionControl=links.some(l=>l.direct) && <Tooltip>
    <TooltipTrigger render={<Button className="ln-motion" variant="ghost" size="icon"/>}
      aria-label={label} onClick={toggleMotion}>{paused?<Play/>:<Pause/>}</TooltipTrigger>
    <TooltipContent>{label} · 光点方向表示流向，越密集表示流量越大</TooltipContent>
  </Tooltip>
  return {peers,dialog,motionControl,motionLayer:{visible:!paused,toggle:toggleMotion},flowProps:{edges,edgeTypes:qualityEdges,
    onEdgeClick:(_:unknown,edge:Edge)=>{if(edge.type==='quality')setInspected(edge.id)}}}
}
