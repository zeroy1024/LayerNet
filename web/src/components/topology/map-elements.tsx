import {useLayoutEffect, useRef, useState} from 'react'
import {
  BaseEdge, EdgeLabelRenderer, Handle, Position, type Edge, type EdgeProps, type Node,
  type NodeProps,
} from '@xyflow/react'
import {ArrowDown, ArrowRightLeft, ArrowUp, Circle, Hexagon} from 'lucide-react'
import {Badge, Button, Tooltip, TooltipContent, TooltipTrigger} from '@/components/ui'
import {alerting,qualityName} from '@/lib/link-quality'
import type {Link} from '@/lib/connectivity'
import {linkCurve} from '@/lib/topology-layout'
import {packetInterval, type LinkRates} from '@/lib/link-traffic'
import type {Network, NetworkNode} from '@/api'
import './topology.css'
import {percent} from '@/lib/link-format'

export type Line = {
  link:Link; peer:NetworkNode; open:()=>void
  direction:string; transport:string; delay:string; loss:number|null; worstLoss:number|null
  speed?:{tx:string;rx:string}
  labelAt?:number
}
export type QualityEdge = Edge<{line:Line; packets?:LinkRates},'quality'>

export function mapGateways(network:Network) {
  return new Set([...Object.keys(network.resources?.subnets??{}),...network.resources?.gateways??[]])
}

export type MapPoint=Node<{
  node:NetworkNode; gateway:boolean; active:boolean; toggle:()=>void; line?:Line; preview?:boolean; ring?:boolean
},'networkNode'>

function NetworkPoint({data:{node,gateway,active,toggle,line,preview,ring}}:NodeProps<MapPoint>) {
  const Icon=gateway ? ArrowRightLeft : Hexagon
  const name=preview || ring ? node.name.replace(/[- ]Gateway$/i,preview?'':'-GW') : node.name
  return <>
    <Handle type="target" position={Position.Left}/>
    <Tooltip>
      <TooltipTrigger render={<Button variant="ghost" className={preview?'map-node':'map-node ln-endpoint'}/>}
        delay={400} onClick={toggle} aria-pressed={active} data-gateway={gateway} data-online={node.online}
        aria-label={'聚焦节点 '+node.name}>
        <span className="map-symbol"><Icon/><Circle className="map-status" aria-hidden/></span>
        <span className="map-caption"><strong>{name || node.name}</strong>{!preview && <small>{node.ip}</small>}</span>
      </TooltipTrigger>
      <TooltipContent>{node.name} · {node.ip} · {node.online?'在线':'未连接'}</TooltipContent>
    </Tooltip>
    {line && line.labelAt==null && <LinkDelay line={line}/>}
    <Handle type="source" position={Position.Right}/>
  </>
}

export const mapTypes={networkNode:NetworkPoint}

const reducedMotion=window.matchMedia('(prefers-reduced-motion: reduce)')
export const canAnimate=()=>!document.hidden && !reducedMotion.matches
export function watchMotion(update:()=>void) {
  document.addEventListener('visibilitychange',update)
  reducedMotion.addEventListener('change',update)
  return ()=>{
    document.removeEventListener('visibilitychange',update)
    reducedMotion.removeEventListener('change',update)
  }
}

type Pulse={id:number; duration:number}

function Packets({from,to,path,bytesPerSecond,reverse=false}:{
  from:string; to:string; path:string; bytesPerSecond:number; reverse?:boolean
}) {
  const [pulses,setPulses]=useState<Pulse[]>([])
  const sequence=useRef(0)
  const remaining=useRef<number | null>(null)
  const interval=packetInterval(bytesPerSecond)
  useLayoutEffect(()=>{
    if (!interval) {
      remaining.current=null
      return
    }
    // Each direction has its own phase. Changing the rate rescales only
    // the remaining fraction of the wait, without restarting a flight.
    let timer:number, due:number
    function schedule(fraction:number) {
      const delay=fraction*interval
      due=performance.now()+delay
      timer=window.setTimeout(()=>{
        if (!canAnimate()) return
        const pulse={id:++sequence.current,duration:3+Math.random()*2}
        setPulses(old=>[...old,pulse])
        schedule(.75+Math.random()*.5)
      },delay)
    }
    schedule(remaining.current ?? Math.random())
    return ()=>{
      window.clearTimeout(timer)
      remaining.current=Math.max(0,(due-performance.now())/interval)
    }
  },[interval])
  return pulses.map(({id,duration})=><ellipse key={id} aria-hidden="true"
    className="ln-packet" data-from={from} data-to={to} rx={3} ry={2.65}
    onAnimationEnd={()=>setPulses(old=>old.filter(p=>p.id!==id))}
    style={{offsetPath:`path("${path}")`,animationDirection:reverse?'reverse':'normal',
      animationDuration:duration+'s'}}/>)
}

function LinkTooltip({line,side}:{line:Line;side:'top'|'bottom'}) {
  const {direction,transport,delay,loss,worstLoss,speed}=line
  return <TooltipContent className="ln-link-tip" side={side}>
    <div className="ln-link-heading">
      <strong>{direction}</strong>
      <Badge variant="secondary">{transport} · {qualityName[line.link.state]}</Badge>
    </div>
    <div className="ln-link-metrics">
      <span><small>延迟</small>{delay}</span>
      {line.link.direct && <span data-degraded={alerting(line.link.state)}><small>丢包率</small>{percent(loss)}</span>}
    </div>
    {worstLoss!=null && <span data-degraded>双向最高探测丢包 {percent(worstLoss)}</span>}
    {speed && <div className="ln-link-speed">
      <span className="blue"><ArrowUp aria-hidden/><span className="sr-only">发送</span>{speed.tx}</span>
      <span className="green"><ArrowDown aria-hidden/><span className="sr-only">接收</span>{speed.rx}</span>
    </div>}
  </TooltipContent>
}

function QualityLine({data,style,interactionWidth,...points}:EdgeProps<QualityEdge>) {
  const {line,packets}=data!
  const {source,target,sourceX,sourceY,targetX,targetY}=points
  const {path,point}=linkCurve(line.link,{x:sourceX,y:sourceY},{x:targetX,y:targetY})
  const label=line.labelAt!=null && point(line.labelAt)
  return <>
    <Tooltip trackCursorAxis="both" disableHoverablePopup>
      <TooltipTrigger render={<g/>} delay={180}>
        <BaseEdge path={path} style={style} interactionWidth={interactionWidth}/>
      </TooltipTrigger>
      <LinkTooltip line={line} side="top"/>
    </Tooltip>
    {packets && <>
      <Packets from={source} to={target} path={path} bytesPerSecond={packets.forward?.bytesPerSecond??0}/>
      <Packets from={target} to={source} path={path} bytesPerSecond={packets.reverse?.bytesPerSecond??0} reverse/>
    </>}
    {label && <EdgeLabelRenderer>
      <div className="link-position" style={{left:label.x,top:label.y}}>
        <LinkDelay line={line}/>
      </div>
    </EdgeLabelRenderer>}
  </>
}
export const qualityEdges={quality:QualityLine}

function LinkDelay({line}:{line:Line}) {
  return <Tooltip>
    <TooltipTrigger render={<Button size="sm" variant="outline" className="link-delay nodrag nopan"/>}
      data-degraded={alerting(line.link.state)}
      aria-label={'查看与 '+line.peer.name+' 的链路质量，'+line.delay}
      onClick={e=>{e.stopPropagation();line.open()}}>
      {line.delay}
    </TooltipTrigger>
    <LinkTooltip line={line} side="bottom"/>
  </Tooltip>
}
