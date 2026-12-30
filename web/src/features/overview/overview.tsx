import {NetworkAttention} from '@/components/network-attention'
import {eventsOptions} from '@/queries/networks'
import {memo, useEffect, useMemo, useRef, useState} from 'react'
import {useQuery} from '@tanstack/react-query'
import {
  Background, Panel, ReactFlow,
} from '@xyflow/react'
import '@xyflow/react/dist/style.css'
import {
  ChevronRight, Circle, CircleAlert, Maximize, Network as NetworkIcon, Plus,
} from 'lucide-react'
import {
  Alert, AlertDescription, Button, Empty, EmptyHeader, EmptyMedia, EmptyTitle, ScrollArea,
  Tooltip, TooltipTrigger, TooltipContent,
} from '@/components/ui'
import {message, type Network, type NetworkEvent, type NetworkNode} from '@/api'
import {useTelemetry} from '@/queries/telemetry'
import {linkSnapshot, type Link} from '@/lib/connectivity'
import {previewLayout} from '@/lib/topology-layout'
import type {View} from '@/lib/navigation'
import {OverviewTraffic} from './overview-traffic'
import {nodeRoles,type NodeInfo} from '@/lib/node-info'
import {mapTypes,type MapPoint} from '@/components/topology/map-elements'
import {useTopology} from '@/components/topology/use-topology'
import type {OpenPath} from '@/components/topology/link-quality'
import './overview.css'

type OverviewProps = {
  network:Network
  go:(view:View,networkId?:string,section?:string,focus?:string)=>void
  openPath:OpenPath
  showDetail:(id:string)=>void
  stale:boolean
  enroll:()=>void
}

const previewLimit = 8

function OverviewMap({nodes:shown,links,roles,focus,select,openPath}:{
  nodes:NetworkNode[]; links:Link[]; roles:ReadonlyMap<string,NodeInfo['role']>; focus?:string; select:(id?:string)=>void; openPath:OpenPath
}) {
  const container=useRef<HTMLDivElement>(null)
  const [size,setSize]=useState({width:0,height:0})
  useEffect(()=>{
    const observer=new ResizeObserver(([entry])=>{
      const {width,height}=entry.contentRect
      setSize({width,height})
    })
    observer.observe(container.current!)
    return ()=>observer.disconnect()
  },[])
  const {peers,dialog,flowProps,motionControl}=useTopology(shown,links,openPath,{focus})
  const {dense,pointSize,positions}=previewLayout(shown.length,size.width,size.height)
  const graph:MapPoint[]=shown.map((node,i)=>({
    // Preserve React Flow's measured handle bounds across telemetry updates.
    id:node.id, type:'networkNode', ...pointSize, measured:pointSize, position:positions[i],
    data:{node,preview:true,role:roles.get(node.id),active:node.id===focus,line:peers.get(node.id),
      toggle:()=>select(node.id===focus ? undefined : node.id)},
  }))
  return <div className="overview-graph" ref={container} data-dense={dense}>
    {size.width>0 && <ReactFlow nodes={graph} nodeTypes={mapTypes} {...flowProps} nodesDraggable={false}
      onPaneClick={()=>select()}
      nodesFocusable={false} edgesFocusable={false} nodesConnectable={false} elementsSelectable={false}
      panOnDrag={false} zoomOnScroll={false} zoomOnPinch={false} zoomOnDoubleClick={false}
      preventScrolling={false} disableKeyboardA11y attributionPosition="bottom-right">
      <Background gap={16} size={1.2} color="var(--line)"/>
      <Panel position="bottom-left" className="ln-playback">{motionControl}</Panel>
    </ReactFlow>}
    {dialog}
  </div>
}

const eventTime=new Intl.DateTimeFormat('zh-CN',{
  month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',hourCycle:'h23',
})

const ActivityTimeline=memo(function ActivityTimeline({events,nodes}:{events:NetworkEvent[];nodes:NetworkNode[]}) {
  const names=new Map(nodes.map(n=>[n.id,n.name]))
  return <ScrollArea className="activity-scroll">
    <ol className="activity-timeline">
      {events.map(event=>{
        const node=event.node_id ? names.get(event.node_id)??'已移除节点' : undefined
        const text=node && event.message.startsWith(node+' ') ? event.message.slice(node.length+1) : event.message
        const when=new Date(event.at*1000)
        return <li key={event.id}>
          <Circle aria-hidden className="dot"/>
          <span>{node && <strong>{node} </strong>}{text}</span>
          <time dateTime={when.toISOString()}>{eventTime.format(when)}</time>
        </li>
      })}
    </ol>
  </ScrollArea>
})

export function NetworkOverview({network,go,enroll,openPath,showDetail,stale}:OverviewProps) {
  const {nodes,id}=network
  const [focus,select]=useState<string>()
  const shown=useMemo(()=>nodes.slice(0,previewLimit),[nodes])
  const focused=shown.find(n=>n.id===focus)
  const roles=useMemo(()=>nodeRoles(nodes,network.resources),[nodes,network.resources])
  const telemetry=useTelemetry(network,!!nodes.length)
  const activity=useQuery({...eventsOptions(network),enabled:!!nodes.length})
  // Keep the last topology through a transient poll failure. The motion
  // clock stops emitting when the individual measurements expire.
  const readings=telemetry.data
  const quality=readings?.summary?.quality
  const summary=useMemo(()=>linkSnapshot(nodes,readings,new Set(shown.map(n=>n.id))),[nodes,readings,shown])
  const applied=nodes.filter(n=>!n.observing && n.state==='applied' && n.applied_revision===n.revision).length
  const waiting=nodes.filter(n=>n.state==='waiting').length

  if (!nodes.length) return <Empty className="empty-state">
    <EmptyHeader><EmptyMedia variant="icon"><NetworkIcon/></EmptyMedia><EmptyTitle>接入第一个节点</EmptyTitle></EmptyHeader>
    <p>当前网络还没有节点。接入客户端后，可在这里查看连接和流量。</p>
    <Button onClick={enroll}><Plus/>接入节点</Button>
  </Empty>
  return <>
    {telemetry.error && <Alert variant="destructive"><CircleAlert/><AlertDescription>
      暂时无法读取节点连接。{message(telemetry.error)}{readings && ' 当前显示上次上报的快照。'}
      <Button variant="link" disabled={telemetry.isFetching} onClick={()=>void telemetry.refetch()}>重试</Button>
    </AlertDescription></Alert>}
    <NetworkAttention network={network} events={activity.data?.events} openPath={openPath} showDetail={showDetail} stale={stale}/>
    <div className="network-overview">
      <section className="overview-map">
        <div className="overview-heading">
          <h2>网络拓扑</h2>
          <Button variant="ghost" className="status map-node-stat" aria-label="查看在线节点" onClick={()=>go('nodes',id,undefined,'online')}><Circle className={'dot '+(summary.online===nodes.length?'green':'muted')}/>
            {summary.online} / {nodes.length} 在线
          </Button>
          <Button variant="ghost" className="status map-node-stat" aria-label="查看已同步节点" onClick={()=>go('nodes',id,undefined,'applied')}>
            {applied} 已同步
          </Button>
          <Tooltip>
            <TooltipTrigger render={<Button size="icon" variant="ghost"/>} aria-label="查看完整拓扑"
              onClick={()=>go('connections',id,'topology',focused?.id)}><Maximize/></TooltipTrigger>
            <TooltipContent>查看完整拓扑</TooltipContent>
          </Tooltip>
        </div>
        {telemetry.isPending ? <p className="hint" role="status">正在读取网络拓扑…</p> :
        <OverviewMap nodes={shown} links={summary.edges} roles={roles} focus={focused?.id} select={select} openPath={openPath}/>}
        <div className="map-legend">
          <span>直连</span><span>中继</span>
          {!!quality?.partial && <span className="ln-key-partial">部分异常 {quality.partial} 对</span>}
          {!!quality?.degraded && <span className="ln-key-degraded">质量下降 {quality.degraded} 对</span>}
          {!!quality?.critical && <span className="ln-key-critical">严重异常 {quality.critical} 对</span>}
          {!!quality?.unknown && <span className="ln-key-unknown">未知 {quality.unknown} 对</span>}
          <span className="ln-flow-key">流量</span>
          {waiting>0 && <Button variant="link" onClick={()=>go('nodes',id,'pending')}>{waiting} 个节点待接入<ChevronRight/></Button>}
          {nodes.length>previewLimit && <Button variant="link" onClick={()=>go('connections',id,'topology',focused?.id)}>全部 {nodes.length} 个节点</Button>}
        </div>
      </section>

      <section className="overview-events" aria-label="事件与日志">
        <div className="overview-heading">
          <h2>事件与日志</h2>
          <Button variant="link" onClick={()=>go('activity',id,'events')}>查看全部<ChevronRight/></Button>
        </div>
        {activity.isError ? <Alert variant="destructive"><CircleAlert/><AlertDescription>
          {message(activity.error)}<Button variant="link" disabled={activity.isFetching} onClick={()=>void activity.refetch()}>重试</Button>
        </AlertDescription></Alert> : activity.isPending ? <p className="hint">正在读取事件…</p> :
        !activity.data.events.length ? <p className="hint">暂无网络事件</p> :
          <ActivityTimeline events={activity.data.events} nodes={nodes}/>}
      </section>
      <OverviewTraffic network={network} roles={roles} telemetry={readings} onNode={node=>go('connections',id,'topology',node)}/>
    </div>
  </>
}
