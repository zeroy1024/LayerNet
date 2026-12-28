import {useEffect, useLayoutEffect, useReducer, useRef, useState, useSyncExternalStore, type CSSProperties} from 'react'
import {useViewChoice} from './lib/runtime'
import {
  BaseEdge, EdgeLabelRenderer, Handle, Position, type Edge, type EdgeProps, type Node, type NodeProps, type XYPosition,
} from '@xyflow/react'
import {ArrowRight, ArrowRightLeft, ChevronRight, Circle, Hexagon, Pause, Pencil, Play, X} from 'lucide-react'
import {
  Button, Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
  Tooltip, TooltipContent, TooltipTrigger,
} from '@/components/ui'
import {useOverlay} from '@/lib/use-overlay'
import {linkReading, lossLimit, type Link} from '@/lib/connectivity'
import {linkIntensity, linkTraffic, packetInterval, type LinkRates} from '@/lib/link-traffic'
import {rate} from '@/lib/traffic'
import {serverNowMs, serverNowSec, type Network, type NetworkNode} from './api'
import type {Stats} from './policy'
import './topology.css'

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
  link:Link; peer:NetworkNode; description:string; delay:string; open:()=>void
}
type QualityEdge = Edge<{line:Line; labelAt?:number; packets?:LinkRates},'quality'>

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
    {line && <LinkDelay line={line}/>}
    <Handle type="source" position={Position.Right}/>
  </>
}

export const mapTypes={networkNode:NetworkPoint}

function flowRate(link:Link,traffic:LinkRates,from:string) {
  const sample=from===link.source ? traffic.forward : traffic.reverse
  return rate(sample ? sample.bytesPerSecond*8 : null)
}

// NetworkFirst's quadratic bend, capped for very long spans. Hit testing,
// motion in both directions and label placement all use this same curve.
function linkCurve({source,target}:Link,a:XYPosition,b:XYPosition) {
  const dx=b.x-a.x, dy=b.y-a.y
  const sign=(source.charCodeAt(0)+target.charCodeAt(0))%2 ? 1 : -1
  const bend=sign*Math.min(3/49,40/Math.hypot(dx,dy))
  const x=(a.x+b.x)/2-dy*bend, y=(a.y+b.y)/2+dx*bend
  return {
    path:`M${a.x} ${a.y} Q${x} ${y} ${b.x} ${b.y}`,
    point:(t:number)=>({
      x:a.x+dx*t-2*t*(1-t)*dy*bend,
      y:a.y+dy*t+2*t*(1-t)*dx*bend,
    }),
  }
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

function QualityLine({data,style,interactionWidth,...points}:EdgeProps<QualityEdge>) {
  const {line,labelAt,packets}=data!
  const {source,target,sourceX,sourceY,targetX,targetY}=points
  const {path,point}=linkCurve(line.link,{x:sourceX,y:sourceY},{x:targetX,y:targetY})
  const label=labelAt!=null && point(labelAt)
  return <>
    <Tooltip trackCursorAxis="both" disableHoverablePopup>
      <TooltipTrigger render={<g/>} delay={180}>
        <BaseEdge path={path} style={style} interactionWidth={interactionWidth}/>
      </TooltipTrigger>
      <TooltipContent className="whitespace-pre-line">{line.description}</TooltipContent>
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
    <TooltipContent className="whitespace-pre-line">{line.description}</TooltipContent>
  </Tooltip>
}

// Place short spans first; long ones have more room to move along the line.
// If the user drags nodes together, keep the measurement in the peer list.
type LabelBox=Pick<Node,'id'|'position'|'width'|'height'>
function labelPositions(lines:Line[],layout:LabelBox[]) {
  const boxes=layout.map(n=>({x:n.position.x+n.width!/2,y:n.position.y+n.height!/2,w:n.width!,h:n.height!}))
  // Full-size nodes connect at the centre of the 48px symbol, above the IP.
  const centers=new Map(layout.map((n,i)=>[n.id,{x:boxes[i].x,y:n.position.y+24}]))
  const spans=lines.map(({link})=>{
    const a=centers.get(link.source)!, b=centers.get(link.target)!
    return {id:link.id,length:Math.hypot(b.x-a.x,b.y-a.y),point:linkCurve(link,a,b).point}
  })
  const positions=new Map<string,number>()
  for (const {id,point} of spans.sort((p,q)=>p.length-q.length)) {
    for (const t of [.5,.58,.42,.66,.34,.74,.26,.82,.18]) {
      const {x,y}=point(t)
      if (boxes.some(b=>Math.abs(x-b.x)<b.w/2+42 && Math.abs(y-b.y)<b.h/2+16)) continue
      boxes.push({x,y,w:80,h:28})
      positions.set(id,t)
      break
    }
  }
  return positions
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
    const quality=direct ? (protocol.toUpperCase()||'协议未知')+' · 丢包 '+percent(loss) :
      protocol==='derp'?'DERP 中继路径':'中继路径'
    const traffic=rates.get(link.id)
    const description=byId.get(from)!.name+' → '+byId.get(to)!.name+'\n'+delay+' · '+quality+
      (traffic?'\n发送 '+flowRate(link,traffic,from)+' · 接收 '+flowRate(link,traffic,to):'')+
      (degraded && link.loss!==loss?'\n最高通道丢包 '+percent(link.loss):'')
    const line={link,peer,description,delay,open:()=>setInspected(link.id)}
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
  if (layout && peers.size) {
    const positions=labelPositions([...peers.values()],layout)
    for (const edge of edges) edge.data!.labelAt=positions.get(edge.id)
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
      {link && <div className="body-fields link-readings">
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
      </div>}
      {reports?.length ? <DialogFooter>
        <Button onClick={()=>{setPath(reports[0]);close()}}>分析路径<ArrowRight/></Button>
      </DialogFooter> : null}
    </DialogContent>
  </Dialog>
}

export function FocusActions({node,inspect,edit,clear}:{
  node:NetworkNode; inspect?:(id:string)=>void; edit:(id:string)=>void; clear:()=>void
}) {
  return <div className="focus-actions">
    <strong>{node.name}</strong>
    {inspect && <Button variant="link" onClick={()=>inspect(node.id)}><Hexagon/>详情</Button>}
    <Button variant="link" onClick={()=>edit(node.id)}><Pencil/>配置</Button>
    <Tooltip>
      <TooltipTrigger render={<Button variant="ghost" size="icon"/>} aria-label="取消聚焦" onClick={clear}><X/></TooltipTrigger>
      <TooltipContent>显示全部链路</TooltipContent>
    </Tooltip>
  </div>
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
