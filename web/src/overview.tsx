import {useEffect, useMemo, useRef, useState, type CSSProperties} from 'react'
import {useQuery} from '@tanstack/react-query'
import {
  Background, Panel, ReactFlow,
} from '@xyflow/react'
import '@xyflow/react/dist/style.css'
import {
  ArrowRightLeft, CheckCircle2, ChevronRight, Circle, CircleAlert, Maximize,
  Network as NetworkIcon, Plus, TriangleAlert,
} from 'lucide-react'
import {
  Alert, AlertDescription, Button, Empty, EmptyHeader, EmptyMedia, EmptyTitle, Progress,
  Tooltip, TooltipTrigger, TooltipContent,
} from '@/components/ui'
import {api, message, type Network, type NetworkNode} from './api'
import {useTelemetry} from './lib/runtime'
import {connectivity, lossLimit, type Link} from './lib/connectivity'
import type {View} from './lib/navigation'
import {OverviewTraffic} from './overview-traffic'
import {FocusActions, mapTypes, mapGateways, useTopology, type MapPoint, type OpenPath} from './topology'
import './overview.css'

type OverviewProps = {
  network:Network
  go:(view:View,networkId?:string,section?:string,focus?:string)=>void
  openPath:OpenPath
  showDetail:(id:string)=>void
  configure:(id:string)=>void
  enroll:()=>void
}

const previewLimit = 8
const pointSize = {width:80,height:56}

function OverviewMap({nodes,links,gatewayIds,focus,select,openPath}:{
  nodes:NetworkNode[]; links:Link[]; gatewayIds:ReadonlySet<string>; focus?:string; select:(id?:string)=>void; openPath:OpenPath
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
  const shown = nodes.slice(0,previewLimit)
  const ids = new Set(shown.map(n=>n.id))
  const {peers,dialog,flowProps,motionControl}=useTopology(shown,
    links.filter(l=>ids.has(l.source)&&ids.has(l.target)),openPath,{focus})
  const graph:MapPoint[]=shown.map((node,i)=>{
    const angle=shown.length===2 ? Math.PI*i : (2*i-1)*Math.PI/shown.length - Math.PI/2
    const x=shown.length===1 ? 0 : Math.cos(angle)*(size.width-pointSize.width)/2
    const y=shown.length===1 ? 0 : Math.sin(angle)*(size.height-84)/2
    return {
      // These nodes have a fixed box. Preserve React Flow's measured handle
      // bounds across data updates so it never unmounts all incident edges.
      id:node.id, type:'networkNode', ...pointSize, measured:pointSize,
      position:{x:(size.width-pointSize.width)/2+x,y:(size.height-76)/2+y},
      data:{node,preview:true,gateway:gatewayIds.has(node.id),active:node.id===focus,line:peers.get(node.id),
        toggle:()=>select(node.id===focus ? undefined : node.id)},
    }
  })
  return <div className="overview-graph" ref={container}>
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

export function NetworkOverview({network,go,showDetail,configure,enroll,openPath}:OverviewProps) {
  const {nodes,id}=network
  const [focus,select]=useState<string>()
  const focused=nodes.slice(0,previewLimit).find(n=>n.id===focus)
  const gatewayIds=mapGateways(network)
  const telemetry=useTelemetry(network,!!nodes.length)
  const activity=useQuery({queryKey:['events',id],queryFn:()=>api.events(network),
    enabled:!!nodes.length,refetchInterval:30_000})
  const counts=network.resources
  const resources=counts && [
    ['routes','子网路由',counts.routes], ['services','端口转发',counts.services],
    ['firewall','访问规则',counts.firewall], ['vpn','VPN 网络',counts.vpn],
  ] as const
  // Keep the last topology through a transient poll failure. The motion
  // clock stops emitting when the individual measurements expire.
  const readings=telemetry.data
  const summary=useMemo(()=>connectivity(nodes,readings),[nodes,readings])
  const applied=nodes.filter(n=>!n.observing && n.state==='applied' && n.applied_revision===n.revision).length
  const waiting=nodes.filter(n=>n.state==='waiting').length
  const [showAll,setShowAll]=useState(false)

  const gateways=nodes.filter(n=>counts?.subnets[n.id]?.length)
  const names=new Map(nodes.map(n=>[n.id,n.name]))
  const alerts=[
    ...nodes.filter(n=>!n.revoked && (n.state==='error'||n.state==='offline')).map(n=>({
      name:n.name, note:n.state==='error'?'配置同步失败':'管理连接离线', visit:()=>showDetail(n.id),
    })),
    ...summary.degraded.map(link=>({
      name:names.get(link.source)+' ↔ '+names.get(link.target),
      note:'通道丢包率 '+Number((link.loss!*100).toFixed(2))+'%，超过 '+lossLimit*100+'%',
      visit:()=>{
        const worst=link.reports.find(r=>r.channels.some(c=>c.loss_rate===link.loss))
        if (worst) openPath(worst.from,worst.to)
      },
    })),
  ]
  const distribution=[
    ['直连',summary.direct,'blue'],['中继',summary.relay,'relay'],['离线',summary.offline,'idle'],
    ...(summary.unknown?[['待确认',summary.unknown,'unknown']]:[]),
  ]
  const percent = (n:number)=>100*n/(summary.total||1)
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
        <OverviewMap nodes={nodes} links={summary.edges} gatewayIds={gatewayIds} focus={focused?.id} select={select} openPath={openPath}/>}
        {focused ? <FocusActions node={focused} inspect={showDetail} edit={configure} clear={()=>select(undefined)}/> :
        <div className="map-legend">
          <span>直连</span><span>中继</span><span>质量下降</span><span className="ln-flow-key">流量</span>
          {nodes.length>previewLimit && <Button variant="link" onClick={()=>go('connections',id,'topology')}>全部 {nodes.length} 个节点</Button>}
        </div>}
      </section>

      <section className="overview-digest" aria-label="网络状态">
        <div>
          <div className="overview-heading">
            <h2>连接分布</h2>
            <Button variant="link" onClick={()=>go('connections',id,'matrix')}>链路矩阵<ChevronRight/></Button>
          </div>
          {telemetry.isPending ? <p className="hint">正在读取连接分布…</p> : summary.total ? <>
            <Progress value={summary.direct} max={summary.total} aria-label="直连节点对"
              style={{'--relay-stop':percent(summary.direct+summary.relay)+'%',
                '--offline-stop':percent(summary.total-summary.unknown)+'%'} as CSSProperties}/>
            <div className="overview-counts">{distribution.map(([label,count,tone])=>
              <span key={label}><Circle className={'dot '+tone}/>{label}<strong>{count}</strong></span>)}
            </div>
          </> : <p className="hint">再接入一个节点后可查看连接分布。</p>}
          {waiting>0 && <Button variant="link" onClick={()=>go('nodes',id,'pending')}>{waiting} 个节点待接入<ChevronRight/></Button>}
        </div>
        <div>
          <div className="overview-heading">
            <h2>当前告警 <small>{alerts.length || null}</small></h2>
            <Button variant="link" onClick={()=>go('activity',id,'alerts')}>告警记录<ChevronRight/></Button>
          </div>
          {alerts.length ? alerts.slice(0,showAll?alerts.length:3).map(alert=>
            <Button variant="ghost" className="digest-row" key={alert.name} onClick={alert.visit}>
              <TriangleAlert className="issue"/><span className="digest-title">{alert.name}<small>{alert.note}</small></span><ChevronRight/>
            </Button>) : <p className="health">
              {readings && !summary.unknown && <CheckCircle2 className="green"/>}
              {telemetry.error ? '连接数据不可用' : !readings ? '等待节点上报连接状态' : summary.unknown ? '部分节点间连接尚未确认' : '暂无告警'}
            </p>}
          {alerts.length>3 && <Button variant="link" onClick={()=>setShowAll(v=>!v)}>
            {showAll?'收起告警':'查看全部 '+alerts.length+' 条告警'}
          </Button>}
        </div>
        <div>
          <div className="overview-heading">
            <h2>路由网关 <small>{gateways.length || null}</small></h2>
          </div>
          {!counts ? <p role="status" className="hint">正在读取路由…</p> :
            gateways.length ? gateways.map(n=>
              <Button key={n.id} variant="ghost" className="digest-row"
                onClick={()=>go('routes',id,undefined,n.id)}>
                <span className="avatar round gateway-symbol"><ArrowRightLeft/></span>
                <span className="digest-title"><strong>{n.name}</strong>
                  <small>{counts.subnets[n.id].join(' · ')}</small>
                </span>
                <span className={n.state==='error'?'red':n.online && !n.observing && n.state==='applied'?'green':'muted'}>
                  {n.revoked?'已撤销授权':!n.online?'未连接':n.observing?'待接管':n.state==='error'?'同步失败':n.state==='applied'?'已同步':'同步中'}
                </span><ChevronRight/>
              </Button>) : <p className="hint">暂无启用的路由</p>}
        </div>
      </section>
      <OverviewTraffic network={network} gatewayIds={gatewayIds} telemetry={readings} onNode={node=>go('connections',id,'traffic',node)}/>
      <section className="overview-resources">
        <div className="overview-heading"><h2>网络资源</h2><small>已启用 / 全部</small></div>
        {resources ? <div className="resource-summary">{resources.map(([view,name,items])=>
          items.total ? <Button variant="ghost" key={view} onClick={()=>go(view,id)}>
            <span>{name}</span><strong>{items.enabled} <small>/ {items.total}</small></strong><ChevronRight/>
          </Button> : <div key={view}><span>{name}</span><strong>0 <small>/ 0</small></strong></div>)}</div> : <p className="hint">正在读取资源…</p>}
      </section>
      <section className="overview-events">
        <div className="overview-heading"><h2>近期活动</h2>
          <Button variant="link" onClick={()=>go('activity',id,'events')}>全部事件<ChevronRight/></Button>
        </div>
        {activity.isError?<Alert variant="destructive"><CircleAlert/><AlertDescription>
          {message(activity.error)}<Button variant="link" disabled={activity.isFetching} onClick={()=>void activity.refetch()}>重试</Button>
        </AlertDescription></Alert>:activity.isPending?<p className="hint">正在读取事件…</p>:
        !activity.data.events.length?<p className="hint">暂无网络事件</p>:<ul>
          {activity.data.events.slice(0,4).map(event=><li key={event.id}>
            <span>{event.node_id && <strong>{names.get(event.node_id)??'已移除节点'} · </strong>}{event.message}</span>
            <time dateTime={new Date(event.at*1000).toISOString()}>{new Date(event.at*1000).toLocaleString('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',hour12:false})}</time>
          </li>)}
        </ul>}
      </section>
    </div>
  </>
}
