import {useEffect, useLayoutEffect, useReducer, useRef, useState, useSyncExternalStore, type CSSProperties} from 'react'
import {useViewChoice} from '@/hooks/use-view-choice'
import {
  BaseEdge, EdgeLabelRenderer, Handle, Position, type Edge, type EdgeProps, type Node, type NodeProps,
} from '@xyflow/react'
import {ArrowDown, ArrowRight, ArrowRightLeft, ArrowUp, ChevronRight, Circle, Hexagon, Pause, Pencil, Play, X} from 'lucide-react'
import {
  Badge, Button, Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
  Tooltip, TooltipContent, TooltipTrigger,
  ScrollPanel,
} from '@/components/ui'
import {useOverlay} from '@/hooks/use-overlay'
import {linkReading, lossLimit, type Link} from '@/lib/connectivity'
import {labelPositions, linkCurve, type LabelBox} from '@/lib/topology-layout'
import {linkIntensity, linkTraffic, packetInterval, type LinkRates} from '@/lib/link-traffic'
import {rate} from '@/lib/traffic'
import {serverNowMs, serverNowSec, type Network, type NetworkNode} from '@/api'
import type {Stats} from '@/policy'
import '@/topology.css'

export function millis(value:number|null|undefined) {
  return value == null ? '—' : Number(value.toFixed(2)) + ' ms'
}

export function percent(value:number|null) {
  return value == null ? '—' : Number((value*100).toFixed(2))+'%'
}

export function channelLabel(peer:Stats['peers'][number]) {
  const method = peer.hole_punched == null ? '直连方式未知' : peer.hole_punched ? '打洞直连' : '普通直连'
  return (peer.protocol.toUpperCase() || '协议未知') + ' · ' + method
}

type Line = {
  link:Link; peer:NetworkNode; open:()=>void
  direction:string; transport:string; delay:string; loss:number|null; worstLoss:number|null
  speed?:{tx:string;rx:string}
  labelAt?:number
}
type QualityEdge = Edge<{line:Line; packets?:LinkRates},'quality'>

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

function flowRate(link:Link,traffic:LinkRates,from:string) {
  const sample=from===link.source ? traffic.forward : traffic.reverse
  return rate(sample ? sample.bytesPerSecond*8 : null)
}

const reducedMotion=window.matchMedia('(prefers-reduced-motion: reduce)')
const canAnimate=()=>!document.hidden && !reducedMotion.matches
function watchMotion(update:()=>void) {
  document.addEventListener('visibilitychange',update)
  reducedMotion.addEventListener('change',update)
  return ()=>{
    document.removeEventListener('visibilitychange',update)
    reducedMotion.removeEventListener('change',update)
  }
}

const noTraffic:LinkRates={forward:null,reverse:null}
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
      <Badge variant="secondary">{transport}</Badge>
    </div>
    <div className="ln-link-metrics">
      <span><small>延迟</small>{delay}</span>
      {line.link.direct && <span data-degraded={loss!=null && loss>lossLimit}><small>丢包率</small>{percent(loss)}</span>}
    </div>
    {worstLoss!=null && <span data-degraded>最高通道丢包率 {percent(worstLoss)}</span>}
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
      data-degraded={line.link.loss!=null && line.link.loss>lossLimit}
      aria-label={'查看与 '+line.peer.name+' 的链路质量，'+line.delay}
      onClick={e=>{e.stopPropagation();line.open()}}>
      {line.delay}
    </TooltipTrigger>
    <LinkTooltip line={line} side="bottom"/>
  </Tooltip>
}

export type OpenPath = (from:string,to:string)=>void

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
    const degraded=link.loss!=null && link.loss>lossLimit
    const direction=byId.get(from)!.name+' → '+byId.get(to)!.name
    const transport=direct ? (protocol.toUpperCase()||'协议未知') :
      protocol==='derp'?'DERP 中继路径':'中继路径'
    const traffic=rates.get(link.id)
    const speed=traffic && {tx:flowRate(link,traffic,from),rx:flowRate(link,traffic,to)}
    const worstLoss=degraded && link.loss!==loss ? link.loss : null
    const description=direction+'\n延迟 '+delay+' · '+transport+(direct?' · 丢包率 '+percent(loss):'')+
      (speed?'\n发送 '+speed.tx+' · 接收 '+speed.rx:'')+
      (worstLoss!=null?'\n最高通道丢包率 '+percent(worstLoss):'')
    const line={link,peer,direction,transport,delay,loss,worstLoss,speed,open:()=>setInspected(link.id)}
    if (related) peers.set(peer.id,line)
    // Let in-flight packets finish even if this sample is zero or expires.
    const packets=direct && motion && !dim && !paused && (!focus || related) ? traffic??noTraffic : undefined
    return {
      id:link.id,source,target,type:'quality',data:{line,packets},ariaLabel:description,
      className:'ln-link'+(related?' is-related':focus || dim?' is-dim':'')+(direct?'':' is-relay')+(degraded?' is-degraded':''),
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

function LinkQuality({link,traffic,nodes,focus,onClose,openPath}:{
  link?:Link; traffic?:LinkRates; nodes:Map<string,NetworkNode>; focus?:string; onClose:()=>void; openPath:OpenPath
}) {
  const [path,setPath]=useState<{from:string;to:string}>()
  const {rootProps,close}=useOverlay(()=>{
    onClose()
    if (path) openPath(path.from,path.to)
  })
  const primary=link && linkReading(link,focus).from
  const name=(id:string)=>nodes.get(id)?.name
  const reports=link?.reports.slice().sort((a,b)=>Number(b.from===primary)-Number(a.from===primary))
  return <Dialog {...rootProps}>
    <DialogContent>
      <DialogHeader>
        <DialogTitle>链路质量</DialogTitle>
        <DialogDescription>{!link?'该链路已不在最新上报中。':
          link.direct?'按上报方向列出直连通道。图上标注首个方向的最低通道延迟。':'中继路径延迟由节点上报，未提供端到端丢包率。'}</DialogDescription>
      </DialogHeader>
      {link && <ScrollPanel className="body-fields link-readings">
        {traffic && primary && <section className="link-rates">
          <h3>直连速率</h3>
          {[primary,primary===link.source?link.target:link.source].map(from=><div key={from}>
            <span>{name(from)} → {name(from===link.source?link.target:link.source)}</span>
            <strong>{flowRate(link,traffic,from)}</strong>
          </div>)}
        </section>}
        {reports?.map(({from,to,channels,route})=><section key={from}>
          <h3><span>{name(from)}</span><ArrowRight aria-label="至"/><span>{name(to)}</span></h3>
          {channels.map((p,i)=><div key={i}>
            <span>{channelLabel(p)}</span>
            <strong>{millis(p.latency_ms)}</strong>
            <span data-degraded={p.loss_rate!=null && p.loss_rate>lossLimit}>丢包 {percent(p.loss_rate)}</span>
          </div>)}
          {route && route.next_hop!==route.peer_id && <div><span>{route.via_derp?'DERP 中继':'经中继'} · 路径延迟</span><strong>{millis(route.latency_ms)}</strong></div>}
          {!channels.length && route && route.next_hop===route.peer_id && <p className="hint">未上报直连通道</p>}
        </section>)}
        {reports?.length===1 && <p className="hint">仅收到单侧上报</p>}
      </ScrollPanel>}
      {reports?.length ? <DialogFooter>
        <Button onClick={()=>{setPath(reports[0]);close()}}>分析路径<ArrowRight/></Button>
      </DialogFooter> : null}
    </DialogContent>
  </Dialog>
}

export function FocusLinks({node,inspect,edit}:{
  node:NetworkNode; inspect:(id:string)=>void; edit:(id:string)=>void
}) {
  return <>
    <Button variant="link" onClick={()=>inspect(node.id)}><Hexagon/>详情</Button>
    <Button variant="link" onClick={()=>edit(node.id)}><Pencil/>配置</Button>
  </>
}

export function ClearFocus({onClick}:{onClick:()=>void}) {
  return <Tooltip>
    <TooltipTrigger render={<Button variant="ghost" size="icon"/>} aria-label="取消聚焦" onClick={onClick}><X/></TooltipTrigger>
    <TooltipContent>显示全部链路</TooltipContent>
  </Tooltip>
}

export function PeerLinks({peers,nodes}:{peers:Map<string,Line>;nodes:NetworkNode[]}) {
  return <div className="ln-peers">
    <h3>对端链路 <small>{peers.size}</small></h3>
    {nodes.map(n=>peers.get(n.id)).map(line=>line && <Button key={line.link.id} variant="ghost" onClick={line.open}>
      <span>{line.peer.name}</span><small>{line.link.direct?'直连':'中继'}</small>
      <strong>{line.delay}</strong><ChevronRight/>
    </Button>)}
    {!peers.size && <p className="hint">暂无已确认的链路</p>}
  </div>
}
