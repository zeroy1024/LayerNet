import {Fragment, lazy, Suspense, useEffect, useMemo, useRef, useState} from 'react'
import {useQuery} from '@tanstack/react-query'
import {useTelemetry, useViewChoice} from './lib/runtime'
import {
  Background, Panel, ReactFlow, useNodesState,
  type Edge, type Node as FlowNode, type ReactFlowInstance,
} from '@xyflow/react'
import '@xyflow/react/dist/style.css'
import {add, bytes, history, periods, total, useSamples, type Duplex} from './lib/traffic'
import {
  CircleAlert, Activity, ArrowDown, ArrowRight, ArrowRightLeft, ArrowUp, Maximize,
  ChevronRight, Circle, Hexagon, Minus, Network as NetworkIcon, Plus,
} from 'lucide-react'
import {message, serverNowMs, type Network, type NetworkNode} from './api'
import {policyApi, type Stats, type Telemetry} from './policy'
import {branchesFor, branchLayout, coreLayout, topologyResources, type TopologyResource} from './lib/topology-layout'
import {
  LayerMenu, ResourceDetails, ResourceEdge, ResourceList, ResourceNode, type OpenResource, type ResourcePoint,
} from './topology-resources'
import {nodeChoices, nodeLabel} from './components/publish'
import {State} from './components/status'
import {nodeSummary} from './lib/node-info'
import {
  Alert, AlertDescription, Badge, Button, Empty, EmptyHeader, EmptyMedia, EmptyTitle, ScrollArea, Table,
  TableHeader, TableHead, TableBody, TableRow, TableCell, ToggleGroup, ToggleGroupItem,
  Combobox, ComboboxTrigger, ComboboxValue, ComboboxContent, ComboboxInput, ComboboxEmpty, ComboboxList, ComboboxItem,
  Tooltip, TooltipTrigger, TooltipContent, HelpTip, Select, SelectTrigger, SelectValue, SelectContent, SelectItem,
} from '@/components/ui'
import {channelSummary, connectivity, directChannel, indexTargets, lossLimit} from './lib/connectivity'
import {channelLabel, ClearFocus, FocusLinks, mapTypes, qualityEdges, millis, PeerLinks, percent, mapGateways, useTopology, type MapPoint, type OpenPath} from './topology'
import './connections.css'

const TrafficChart = lazy(()=>import('./traffic-chart'))

type Peer = Stats['peers'][number]
type Observation = Telemetry['nodes'][number]

type Reading = Map<string,Observation>
const views = ['topology','matrix','path','traffic'] as const
const metrics = ['延迟','丢包','协议'] as const
type Metric = (typeof metrics)[number]
const missing = '—'

function peerName(network: Network, readings: Reading, peerId:number) {
  return network.nodes.find(n=>readings.get(n.id)?.stats?.peer_id === peerId)?.name ?? 'Peer ' + peerId
}

function channelCounts(peers:Peer[]) {
  const punched = peers.filter(p=>p.hole_punched===true).length
  const normal = peers.filter(p=>p.hole_punched===false).length
  const unknown = peers.length - punched - normal
  return [punched && '打洞 '+punched, normal && '普通 '+normal, unknown && '方式未知 '+unknown].filter(Boolean).join(' · ')
}

function pair(from: NetworkNode, to: NetworkNode, readings: Reading) {
  return indexTargets(readings.get(from.id)?.stats)(to.ip,readings.get(to.id)?.stats?.peer_id)
}


// The legend and toolbar stay at screen size. Without branches the last
// row can also have a delay button below the bounds measured by React Flow.
const fit = {padding:{x:'3%',top:'44px',bottom:'96px'},maxZoom:1.1} as const
const branchFit={padding:{x:'3%',top:'44px',bottom:'68px'},maxZoom:1.1} as const
const smallFit = {...fit,maxZoom:1.15}
const mobileBranchFit={...branchFit,maxZoom:1.15}
const graphTypes={...mapTypes,resource:ResourceNode}
const graphEdges={...qualityEdges,branch:ResourceEdge}

function useLayer(name:string) {
  const [value,setValue]=useViewChoice('topology-'+name,['show','hide'],'show')
  return {visible:value==='show',toggle:()=>setValue(value==='show'?'hide':'show')}
}

function Graph({network, telemetry, selected, select, compact, inspect, configure, openPath, resources, owners, openResource}:{
  resources:TopologyResource[]; owners:Set<string>; openResource:OpenResource
  network:Network; telemetry:Telemetry; selected?:NetworkNode; select:(id:string)=>void; compact:boolean
  inspect:(id:string)=>void; configure:(id:string)=>void; openPath:OpenPath
}) {
  const {nodes} = network
  const subnet=useLayer('subnet')
  const vpn=useLayer('vpn')
  const delay=useLayer('delay')
  const [choice,setChoice]=useState<string>()
  const [narrow,setNarrow]=useState(false)
  const visible=resources.filter(r=>r.kind==='vpn'?vpn.visible:subnet.visible)
  const branches=branchesFor(visible,compact,selected?.id,narrow)
  const picked=visible.find(r=>r.kind+':'+r.id===choice)
  const details=picked && choice ? {id:choice,kind:picked.kind,gateways:picked.gateways,items:[picked]} :
    branches.find(b=>b.id===choice)
  const active=details?undefined:selected
  function layer(kind:'subnet'|'vpn') {
    const control=kind==='vpn'?vpn:subnet
    return {visible:control.visible,toggle:()=>{
      if (details?.kind===kind) setChoice(undefined)
      control.toggle()
    }}
  }
  const focus=(id:string)=>{setChoice(undefined);select(id)}
  const choose=(item:TopologyResource)=>{
    if (compact && !item.gateways.includes(selected?.id??'')) select(item.gateways[0]??'')
    setChoice(item.kind+':'+item.id)
  }
  const gatewayIds=mapGateways(network)
  const gateway=selected && (gatewayIds.has(selected.id) || owners.has(selected.id))
  const role=selected && network.resources && nodeSummary(selected,network.resources).role
  const ring=compact && nodes.length>=3 && nodes.length<=8
  const base=coreLayout(nodes,owners,compact)
  const [layout, ,changes]=useNodesState<FlowNode>(base.map(b=>({...b,data:{}})))
  const leaves=branchLayout(base,branches,compact)
  const structure=leaves.map(b=>b.id).join('|')
  const canvas = useRef<HTMLDivElement>(null)
  const inspector = useRef<HTMLElement>(null)
  useEffect(()=>{
    if (inspector.current) inspector.current.scrollTop=0
    if (choice && window.matchMedia('(max-width: 960px)').matches) inspector.current?.scrollIntoView({block:'nearest'})
  },[selected?.id,choice])
  const [flow,setFlow] = useState<ReactFlowInstance<MapPoint|ResourcePoint>>()
  const [zoom,setZoom] = useState(1)
  const fitOptions = compact ? (branches.length ? mobileBranchFit : smallFit) : (branches.length ? branchFit : fit)
  useEffect(()=>{
    if (flow) void flow.fitView(fitOptions)
  },[flow,fitOptions,structure])
  useEffect(()=>{
    const el = canvas.current
    if (!flow || !el) return
    let width = el.clientWidth
    let height = el.clientHeight
    setNarrow(width<800)
    const resize = new ResizeObserver(()=>{
      if (width!==el.clientWidth || height!==el.clientHeight) {
        width = el.clientWidth
        setNarrow(width<800)
        height = el.clientHeight
        void flow.fitView(fitOptions)
      }
    })
    resize.observe(el)
    return ()=>resize.disconnect()
  },[flow,fitOptions])
  const {edges,direct,relay}=useMemo(()=>connectivity(nodes,telemetry),[nodes,telemetry])
  const {peers,dialog,flowProps,motionControl,motionLayer}=useTopology(nodes,edges,openPath,
    {focus:active?.id,dim:!!details,layout:compact || !delay.visible?undefined:[...layout,...leaves]})
  const observation = telemetry.nodes.find(n=>n.online && n.id===selected?.id)
  const stats = observation?.stats
  const channels = stats?.peers.filter(directChannel)
  const derpRoutes = stats?.routes.filter(route=>route.via_derp).length ?? 0
  const missingReport=!selected?.online ? '节点接入后会在这里显示实时连接数据。' :
    !stats ? '正在等待客户端报告网络状态。' :
    !channels?.length && !derpRoutes ? '管理通道在线，客户端尚未上报直连通道。' : null
  const byId=new Map(nodes.map(n=>[n.id,n]))
  const current:MapPoint[]=layout.map(n=>{
    const item=byId.get(n.id)!
    const focused=n.id===active?.id
    const related=details?.gateways.includes(n.id)
    return {...n,type:'networkNode',ariaLabel:item.name,className:details?(related?'ln-owner':'ln-muted'):undefined,
      data:{node:item,gateway:gatewayIds.has(n.id)||owners.has(n.id),
        active:focused,ring,toggle:()=>focus(focused?'':n.id),line:delay.visible?peers.get(n.id):undefined}}
  })
  const links:Edge[]=[]
  const groups=new Map(branches.map(b=>[b.id,b]))
  const points:ResourcePoint[]=leaves.map(box=>{
    const group=groups.get(box.id)!
    const highlighted=details!==undefined && group.items.includes(details.items[0])
    const branch=highlighted ? details : group
    const related=highlighted || !!active && branch.gateways.includes(active.id)
    const dim=!!(active || details) && !related
    for (const id of branch.gateways) {
      links.push({id:box.id+':'+id,source:id,target:box.id,type:'branch',focusable:false,selectable:false,
        className:'ln-branch ln-'+branch.kind+(dim?' is-dim':highlighted||active?.id===id?' is-focused':'')})
    }
    return {...box,type:'resource',measured:{width:box.width,height:box.height},draggable:false,data:{branch,active:highlighted,dim,
      choose:()=>setChoice(highlighted?undefined:box.id)}}
  })
  return <div className="ln-graph">
    <div className="ln-canvas" data-ring={ring} data-small={zoom<.85} ref={canvas}>
      <ReactFlow<MapPoint|ResourcePoint> nodes={[...current,...points]} {...flowProps} nodeTypes={graphTypes}
        edges={[...flowProps.edges,...links]} edgeTypes={graphEdges}
        onNodesChange={changes} nodesConnectable={false} elevateEdgesOnSelect={false} deleteKeyCode={null}
        onPaneClick={()=>focus('')} nodesFocusable={false} elementsSelectable={false}
        onInit={setFlow} onMoveEnd={(_,view)=>setZoom(view.zoom)}
        minZoom={0.12} maxZoom={2.5} fitView fitViewOptions={fitOptions}
        preventScrolling={false} attributionPosition={compact?'top-right':'bottom-right'}>
        <Background gap={20} size={1.4} color="var(--line)" />
        <Panel position="bottom-left" className="ln-zoom" role="group" aria-label="拓扑视图">
          {[
            {label:'放大',icon:Plus,disabled:!flow || zoom>=2.5,run:()=>void flow?.zoomIn()},
            {label:'缩小',icon:Minus,disabled:!flow || zoom<=0.12,run:()=>void flow?.zoomOut()},
            {label:'适应画布',icon:Maximize,disabled:!flow,run:()=>void flow?.fitView(fitOptions)},
          ].map(({label,icon:Icon,disabled,run})=><Tooltip key={label} disabled={disabled}>
            <TooltipTrigger render={<Button variant="ghost" size="icon" aria-label={label} disabled={disabled} onClick={run}/>}>
              <Icon/>
            </TooltipTrigger>
            <TooltipContent>{label}</TooltipContent>
          </Tooltip>)}
          <LayerMenu subnet={layer('subnet')} vpn={layer('vpn')} delay={delay} motion={motionLayer}/>
          {motionControl}
        </Panel>
      </ReactFlow>
      <span className="ln-legend">{edges.length ? direct+' 对直连'+(relay?' · '+relay+' 对中继':'') : '尚无已上报的节点间链路'}</span>
      {dialog}
    </div>
    <ScrollArea viewport={<aside className="ln-inspector" ref={inspector} aria-label="拓扑节点信息"/>}>
      {compact && <Combobox {...nodeChoices(nodes,selected?.id)} onValueChange={item=>{if (item) focus(item.id)}}>
        <ComboboxTrigger render={<Button variant="outline"/>} aria-label="拓扑节点" aria-description={selected && nodeLabel(selected)}>
          <span className="min-w-0 truncate"><ComboboxValue placeholder="选择节点聚焦">{selected?.name}</ComboboxValue></span>
        </ComboboxTrigger>
        <ComboboxContent>
          <ComboboxInput showTrigger={false} aria-label="搜索拓扑节点" placeholder="搜索名称或虚拟 IP"/>
          <ComboboxEmpty>没有匹配的节点</ComboboxEmpty>
          <ComboboxList>{(n:NetworkNode)=>
            <ComboboxItem key={n.id} value={n}><span className="min-w-0 wrap-anywhere">{nodeLabel(n)}</span></ComboboxItem>}
          </ComboboxList>
        </ComboboxContent>
      </Combobox>}
      {details ? <ResourceDetails branch={details} nodes={nodes} choose={choose} focus={focus}
        clear={()=>setChoice(undefined)} open={openResource}/> : !selected ? <>
        <div className="ln-peers">
          <div className="help-caption"><h3>网络节点 <small>{nodes.length}</small></h3>
            <HelpTip label="网络节点">光点表示活跃直连的流量方向，越密集表示流量越大。网关下方的实线表示子网代理，青蓝色点线表示 VPN 关联。</HelpTip>
          </div>
          {nodes.map(n=><Button key={n.id} variant="ghost" onClick={()=>focus(n.id)}>
            <span>{n.name}</span><small>{n.ip}</small><ChevronRight/>
          </Button>)}
        </div>
        <ResourceList items={visible} choose={choose}/>
      </> : <>
        <header className="ln-node-summary">
          <div className="ln-node-identity">
            <span className="avatar" data-gateway={gateway} aria-hidden>
              {gateway ? <ArrowRightLeft/> : <Hexagon/>}
            </span>
            <div className="min-w-0">
              <div className="ln-node-title">
                <h3>{selected.name}</h3>
                {role && <small>{role}</small>}
              </div>
              <span className="mono">{network.client_dhcp?'DHCP · ':selected.state==='waiting'?'预留地址 ':''}{selected.ip}</span>
            </div>
            <ClearFocus onClick={()=>select('')}/>
          </div>
          <div className="ln-node-controls">
            <div className="ln-node-state">
              {!selected.revoked && (selected.online || selected.observing) &&
                <span className="status"><Circle className={selected.online?'dot green':'dot muted'} aria-hidden/>{selected.online?'在线':'未连接'}</span>}
              <State node={selected}/>
            </div>
            <div className="focus-actions"><FocusLinks node={selected} inspect={inspect} edit={configure}/></div>
          </div>
        </header>
        <PeerLinks peers={peers} nodes={nodes}/>
        <ResourceList items={visible.filter(item=>item.gateways.includes(selected.id))} choose={choose}/>
        <section className="ln-node-report">
          <div className="help-caption"><h3>节点连接信息</h3>
            {stats?.derp_overlay && <HelpTip label="节点连接信息">选路来自客户端路由表，不包含 DERP 服务器在线状态或独立流量计数。</HelpTip>}
          </div>
          <dl>
            <div><dt>对端 ID</dt><dd>{stats?.peer_id ?? missing}</dd></div>
            <div><dt>UDP NAT</dt><dd>{stats ? stats.udp_nat_type ?? '未知' : missing}</dd></div>
            <div><dt>TCP NAT</dt><dd>{stats ? stats.tcp_nat_type ?? '未知' : missing}</dd></div>
            <div><dt>直连通道</dt><dd>{channels?.length ?? missing}
              {!!channels?.length && <small className="ln-channel-counts">{channelCounts(channels)}</small>}
            </dd></div>
            {stats?.derp_overlay && <div><dt>DERP</dt><dd>本地适配器已上报
              <small className="ln-channel-counts">{derpRoutes ? derpRoutes+' 条选路经 DERP' : '未上报 DERP 选路'}</small>
            </dd></div>}
            <div><dt>路由表项</dt><dd>{stats?.routes.length ?? missing}</dd></div>
            <div><dt>累计收发</dt><dd className="ln-totals">
              <span className="status green"><ArrowDown/><span className="sr-only">接收</span>{bytes(stats?.rx_bytes)}</span>
              <span className="status blue"><ArrowUp/><span className="sr-only">发送</span>{bytes(stats?.tx_bytes)}</span>
            </dd></div>
            <div><dt>最近采集</dt><dd>{observation?.updated_at ? new Date(observation.updated_at*1000).toLocaleTimeString() : missing}</dd></div>
          </dl>
          {missingReport && <p className="hint">{missingReport}</p>}
        </section>
      </>}
    </ScrollArea>
  </div>
}

function MatrixDetails({network,readings,from,to}:{
  network:Network; readings:Reading; from:NetworkNode; to?:NetworkNode
}) {
  if (!to) return null
  const {channels,next,route}=pair(from,to,readings)
  return <div className="ln-channel-details">
    <div><strong>{from.name} → {to.name}</strong>
      {!!channels.length && <span>{channels.length} 条通道</span>}
    </div>
    {channels.map((c,i)=><div key={i}>
      <span>{channelLabel(c)}</span>
      <strong>{millis(c.latency_ms)}</strong>
      <span>丢包 {percent(c.loss_rate)}</span>
    </div>)}
    {route?.via_derp ? <p>选路经 DERP 中继 · 路径延迟 {millis(route.latency_ms)}</p> :
      next!=null ? <p>经 {peerName(network,readings,next)} 中继</p> :
      !channels.length && <p>未上报直连通道</p>}
  </div>
}

const metricLabels={延迟:'最低延迟',丢包:'最高丢包率',协议:'通道协议'}
const matrixPageSize=16

function Matrix({network,readings,inspect,metric,setMetric}:{
  network:Network; readings:Reading; inspect:(from:string,to:string)=>void
  metric:Metric; setMetric:(value:Metric)=>void
}) {
  const [axis,setAxis]=useState<{from:string;to:string}>()
  const [sourcePage,setSourcePage]=useState(0)
  const [targetPage,setTargetPage]=useState(0)
  const total=network.nodes.length
  const pages=Math.ceil(total/matrixPageSize)
  const pageIndex=(page:number)=>Math.min(page,pages-1)
  const start=pageIndex(sourcePage)*matrixPageSize
  const left=pageIndex(targetPage)*matrixPageSize
  const targets=network.nodes.slice(left,left+matrixPageSize)
  const sources=useMemo(()=>network.nodes.slice(start,start+matrixPageSize).map(from=>({
    from,lookup:indexTargets(readings.get(from.id)?.stats),
  })),[network.nodes,readings,start])
  const ranges=Array.from({length:pages},(_,i)=>({
    value:i,label:(i*matrixPageSize+1)+' – '+Math.min(total,(i+1)*matrixPageSize),
  }))
  function pager(label:string,page:number,change:(page:number)=>void) {
    return <div className="flex items-center gap-2">
      <span className="sub">{label}</span>
      <Select items={ranges} value={pageIndex(page)} onValueChange={value=>{
        if (value!=null) {setAxis(undefined);change(value)}
      }}>
        <SelectTrigger aria-label={label+'节点范围'}><SelectValue/></SelectTrigger>
        <SelectContent>{ranges.map(r=><SelectItem key={r.value} value={r.value}>{r.label}</SelectItem>)}</SelectContent>
      </Select>
    </div>
  }
  return <>
    <div className="ln-matrix-options">
      <div className="help-caption"><h2>直连通道 <small>{readings.size} / {network.nodes.length} 节点已上报</small></h2>
        <HelpTip label="直连通道">{'行是来源，列是目标。每格显示'+metricLabels[metric]+'，角标为通道数。'}</HelpTip>
      </div>
      <ToggleGroup className="select-group" aria-label="矩阵指标" value={[metric]} spacing={1}
        onValueChange={([next])=>setMetric(metrics.find(m=>m===next) ?? metric)}>
        {metrics.map(m=><ToggleGroupItem key={m} value={m}>{m}</ToggleGroupItem>)}
      </ToggleGroup>
    </div>
    {pages>1 && <div className="flex flex-wrap items-center gap-3 mb-3">
      {pager('来源',sourcePage,setSourcePage)}
      {pager('目标',targetPage,setTargetPage)}
      <span className="hint">共 {total} 个节点</span>
    </div>}
      <Table aria-label="链路矩阵" data-layout="matrix" viewport={
        <div className="table-wrap ln-matrix" role="region" aria-label="链路矩阵滚动区域" tabIndex={0}
          onPointerLeave={()=>setAxis(undefined)} onBlur={()=>setAxis(undefined)}/>
      }><TableHeader><TableRow><TableHead scope="col">来源 / 目标</TableHead>
        {targets.map(n=><TableHead key={n.id} scope="col" data-axis={axis?.to===n.id}>{n.name}</TableHead>)}</TableRow></TableHeader>
        <TableBody>{sources.map(({from,lookup})=><Tooltip key={from.id}>{({payload})=><>
          <TableRow><TableHead scope="row" data-axis={axis?.from===from.id}>{from.name}</TableHead>
          {targets.map(to=>{
            if (to.id===from.id) return <TableCell key={to.id} className="ln-self">·</TableCell>
            const {channels,route,next} = lookup(to.ip,readings.get(to.id)?.stats?.peer_id)
            const {minLatency,maxLoss,protocols}=channelSummary(channels)
            const degraded=maxLoss!=null && maxLoss>lossLimit
            const relay=route?.via_derp ? 'DERP 中继' : '经中继'
            const value=metric==='延迟' ? millis(minLatency) : metric==='丢包' ? percent(maxLoss) :
              [next!=null && relay,protocols.join(' / ')].filter(Boolean).join(' · ')
            const fallback=next!=null ? relay : metric==='协议' && route ? '直连方式未知' : missing
            const description=channels.length ? [
              channels.length+' 条通道',metricLabels[metric]+(value===missing?'未测':value),
              degraded && metric!=='丢包' && '最高丢包率'+percent(maxLoss),
            ].filter(Boolean).join('，') : fallback===missing?'暂无直连数据':fallback
            const focus=()=>setAxis({from:from.id,to:to.id})
            return <TableCell key={to.id}>
              <TooltipTrigger payload={to.id} onPointerEnter={focus} onFocus={focus} delay={200}
                render={<Button variant="ghost" data-degraded={degraded} className={channels.length?'ln-connected':''} aria-label={from.name+' 至 '+to.name}
                  aria-description={description}
                  onClick={()=>inspect(from.id,to.id)}/>}>
                {channels.length>1 && <Badge aria-hidden="true" variant="secondary">{channels.length}</Badge>}
                <span className="ln-matrix-value">{channels.length ? value : fallback}</span>
              </TooltipTrigger>
            </TableCell>
          })}
          </TableRow>
          <TooltipContent className="ln-matrix-tip">
            <MatrixDetails network={network} readings={readings} from={from} to={targets.find(n=>n.id===payload)}/>
          </TooltipContent>
        </>}</Tooltip>)}</TableBody>
      </Table>
  </>
}

function PathView({network, readings, source, target, inspect}:{
  network: Network; readings:Reading; source:NetworkNode; target?:NetworkNode; inspect:(from:string,to:string)=>void
}) {
  const from = readings.get(source.id)?.stats
  const {channels,route,next} = target ? pair(source,target,readings) : {channels:[],route:undefined,next:undefined}
  const reverse=target && pair(target,source,readings)
  const directions=target && reverse ? [
    {a:source,b:target,channels,route,next}, {a:target,b:source,...reverse},
  ] : []
  const endpoints = [
    {label:'来源节点', selected:source, nodes:network.nodes,
      select:(id:string)=>inspect(id,id===target?.id ? source.id : target?.id ?? '')},
    {label:'目标节点', selected:target, nodes:network.nodes.filter(n=>n.id!==source.id),
      select:(id:string)=>inspect(source.id,id)},
  ]
  return <>
    <div className="ln-path">
      {endpoints.map(({label,selected,nodes,select},index)=><Fragment key={label}>
        <div className="path-endpoint">
        <span className="subtle">{label}</span>
        <Combobox {...nodeChoices(nodes,selected?.id)} disabled={!selected} onValueChange={item=>{
          if (item && nodes.some(n=>n.id===item.id)) select(item.id)
        }}>
          <ComboboxTrigger render={<Button variant="outline"/>} aria-label={label} aria-description={selected && nodeLabel(selected)}>
            <span className="min-w-0 truncate"><ComboboxValue placeholder="尚无其他节点"/></span>
          </ComboboxTrigger>
          <ComboboxContent>
            <ComboboxInput showTrigger={false} aria-label={'搜索'+label} placeholder="搜索名称或虚拟 IP"/>
            <ComboboxEmpty>没有匹配的节点</ComboboxEmpty>
            <ComboboxList>{(n:NetworkNode)=>
              <ComboboxItem key={n.id} value={n}><span className="min-w-0 wrap-anywhere">{nodeLabel(n)}</span></ComboboxItem>}
            </ComboboxList>
          </ComboboxContent>
        </Combobox>
        </div>
        {index===0 && <Tooltip disabled={!target}>
          <TooltipTrigger render={<Button variant="ghost" size="icon" className="ln-swap" disabled={!target}
            aria-label="交换起点和终点" onClick={()=>target&&inspect(target.id,source.id)}/>}>
            <ArrowRightLeft/>
          </TooltipTrigger>
          <TooltipContent>交换起点和终点</TooltipContent>
        </Tooltip>}
      </Fragment>)}
    </div>
    {!target ? <p className="notice-row">需要至少两个节点来分析路径。</p> : <>
      <div className="ln-path-result">
        {directions.map(({a,b,route,next,channels})=><div key={a.id} className="path-direction">
          <div className="path-hops">
            <strong>{a.name}</strong><ArrowRight/>
            {next!=null && <><span>{route?.via_derp?'DERP':'下一跳 '+peerName(network,readings,next)}</span><ArrowRight/></>}
            <strong>{b.name}</strong>
            {route && <Badge variant="secondary" className="tag">{next!=null?'经中继':channels.length?'直连':'单跳'}</Badge>}
          </div>
          <div className="subtle">
            {!a.online?'来源节点离线':!readings.has(a.id)?'等待来源节点上报':!route?'未上报选路':<>
              路径延迟 <strong>{millis(route.latency_ms)}</strong> · 代价 {route.cost}
            </>}
          </div>
        </div>)}
      </div>
      <div className="path-channels">
        <div className="help-caption"><h2>直连通道 <small>{directions.reduce((n,d)=>n+d.channels.length,0)} 条上报</small></h2>
          <HelpTip label="直连通道">每个节点独立测量通道。路径延迟来自路由表，实际选路可能经过中继。</HelpTip>
        </div>
        {directions.some(d=>d.channels.length) ? <>
          <Table aria-label="双向通道">
            <TableHeader><TableRow>{['方向','连接方式','通道延迟','丢包率','累计发送','累计接收'].map(t=>
              <TableHead key={t}>{t}</TableHead>)}</TableRow></TableHeader>
            <TableBody>{directions.map(({a,b,channels})=>channels.map((c,i)=>
              <TableRow key={a.id+'-'+i}>
                <TableCell data-kind="title" data-label="方向"><span className="path-hops"><strong>{a.name}</strong><ArrowRight/>{b.name}</span></TableCell>
                <TableCell data-label="连接方式">{channelLabel(c)}</TableCell>
                <TableCell data-label="通道延迟">{millis(c.latency_ms)}</TableCell>
                <TableCell data-label="丢包率" className={c.loss_rate!=null && c.loss_rate>lossLimit?'notice':''}>{percent(c.loss_rate)}</TableCell>
                <TableCell data-label="累计发送">{bytes(c.tx_bytes)}</TableCell>
                <TableCell data-label="累计接收">{bytes(c.rx_bytes)}</TableCell>
              </TableRow>
            ))}</TableBody>
          </Table>
        </> : <p className="hint">双方暂无直连通道上报。</p>}
      </div>
    </>}
    <section className="ln-routes">
      <h2>{source.name} 的路由表 {from && <small>{from.routes.length} 条</small>}</h2>
      {!from?.routes.length ? <p className="hint">暂无路由上报。</p> :
      <div className="table-wrap">
        <Table aria-label="客户端路由表"><TableHeader><TableRow><TableHead>目标</TableHead><TableHead>虚拟地址</TableHead><TableHead>下一跳</TableHead><TableHead>代价</TableHead><TableHead>发布的网段</TableHead><TableHead>路径延迟</TableHead></TableRow></TableHeader>
          <TableBody>{from.routes.map((r,i)=><TableRow key={r.peer_id+'-'+i} data-result={r===route || undefined}>
            <TableCell data-label="目标" data-kind="title">{r.hostname||peerName(network,readings,r.peer_id)}</TableCell>
            <TableCell data-label="虚拟地址">{r.ip||missing}</TableCell>
            <TableCell data-label="下一跳">{r.via_derp?'DERP 中继':r.next_hop===r.peer_id?'直连':peerName(network,readings,r.next_hop)}</TableCell>
            <TableCell data-label="代价">{r.cost}</TableCell>
            <TableCell data-label="发布的网段">{r.cidrs.join(' · ')||missing}</TableCell>
            <TableCell data-label="路径延迟">{millis(r.latency_ms)}</TableCell>
          </TableRow>)}</TableBody>
        </Table>
      </div>}
    </section>
  </>
}

function Traffic({network,node,select,inspect}:{
  network:Network; node:NetworkNode; select:(id:string)=>void; inspect:(id:string)=>void
}) {
  const samples = useSamples(network,node.id)
  const [minute,setMinute]=useState(()=>Math.floor(serverNowMs()/60_000))
  useEffect(()=>{
    const update=()=>setMinute(Math.floor(serverNowMs()/60_000))
    update()
    const timer=window.setInterval(update,30_000)
    return ()=>window.clearInterval(timer)
  },[samples.dataUpdatedAt])
  const {points} = useMemo(()=>history(samples.data?.samples??[],[node.id],minute), [samples.data,node.id,minute])
  const [range,setRange]=useViewChoice('traffic-range',Object.keys(periods),'')
  const start=points.findIndex(p=>total(p)!=null)
  const span=start<0 ? 0 : points.length-start
  const period=range || Object.keys(periods).find(k=>Number(k)>=span) || '1440'
  const slice=points.slice(-Number(period))
  const sum:Duplex={rx:null,tx:null}
  let coverage=0
  for (const point of slice) {
    if (total(point)==null) continue
    add(sum,point)
    coverage++
  }
  return <section className="ln-traffic">
    <div className="feature-head">
      <div>
        <div className="help-caption"><h2>收发流量 <small>{node.ip}</small></h2>
          <HelpTip label="收发流量">按分钟统计。缺少相邻采样或计数器归零的分钟留空，未计入总量。</HelpTip>
        </div>
        <p>{node.online?'在线':'离线'}{coverage>0?' · 采样覆盖 '+coverage+' / '+period+' 分钟':''}</p>
      </div>
      <div className="feature-actions">
        <Combobox {...nodeChoices(network.nodes,node.id)} onValueChange={item=>{if (item) select(item.id)}}>
          <ComboboxTrigger render={<Button variant="outline"/>} aria-label="流量节点" aria-description={nodeLabel(node)}>
            <span className="min-w-0 truncate"><ComboboxValue>{node.name}</ComboboxValue></span>
          </ComboboxTrigger>
          <ComboboxContent>
            <ComboboxInput showTrigger={false} aria-label="搜索流量节点" placeholder="搜索名称或虚拟 IP"/>
            <ComboboxEmpty>没有匹配的节点</ComboboxEmpty>
            <ComboboxList>{(n:NetworkNode)=>
              <ComboboxItem key={n.id} value={n}><span className="min-w-0 wrap-anywhere">{nodeLabel(n)}</span></ComboboxItem>}
            </ComboboxList>
          </ComboboxContent>
        </Combobox>
        <Select items={periods} value={period} onValueChange={n=>{if(n)setRange(n)}}>
          <SelectTrigger aria-label="节点流量时间范围"><SelectValue/></SelectTrigger>
          <SelectContent align="end">
            {Object.entries(periods).map(([value,label])=><SelectItem key={value} value={value}>{label}</SelectItem>)}
          </SelectContent>
        </Select>
        <Button variant="link" onClick={()=>inspect(node.id)}>节点详情</Button>
      </div>
    </div>
    <div className="traffic-measures">
      <span>区间总量 <strong>{bytes(total(sum))}</strong></span>
      <span className="blue"><ArrowUp/>发送 <strong>{bytes(sum.tx)}</strong></span>
      <span className="green"><ArrowDown/>接收 <strong>{bytes(sum.rx)}</strong></span>
    </div>
    {samples.error && <Alert variant="destructive"><CircleAlert/><AlertDescription>
      {message(samples.error)}{coverage>0 && ' 当前显示上次读取的流量。'}
      <Button variant="link" disabled={samples.isFetching} onClick={()=>void samples.refetch()}>重试</Button>
    </AlertDescription></Alert>}
    {coverage>0 ?
      <Suspense fallback={<div className="ln-no-samples" role="status">正在载入流量图…</div>}>
        <TrafficChart name={node.name} data={slice}/>
      </Suspense> :
      !samples.error && <div className="ln-no-samples" role="status">
        <span><Activity size="var(--icon-md)"/>{samples.isPaused?'等待网络恢复…':samples.isPending?'正在加载历史流量…':'该时段暂无连续两分钟的采样'}</span>
        {span>0 && <Button variant="link" onClick={()=>setRange('1440')}>查看近 24 小时</Button>}
      </div>}
  </section>
}

interface ConnectionProps {
  inspect:(id:string)=>void
  configure:(id:string)=>void
  network:Network
  section:string
  openPath:OpenPath
  openResource:OpenResource
  selectTraffic?:(id:string)=>void
  initialPeer?:string
  initialNode?:string
}

export function Connections(props:ConnectionProps) {
  return <ConnectionView key={props.network.id} {...props}/>
}

function ConnectionView({network,section,openPath,openResource,selectTraffic,initialNode,initialPeer,inspect,configure}:ConnectionProps) {
  const view = views.find(id=>id===section) ?? 'topology'
  const nodes = network.nodes
  const telemetry = useTelemetry(network,nodes.length>0 && view!=='traffic')
  const policy=useQuery({
    queryKey:['policy',network.id,network.revision],queryFn:()=>policyApi.read(network),staleTime:Infinity,
    enabled:view==='topology' && !!nodes.length && (!network.resources || !!network.resources.routes.enabled || !!network.resources.vpn.enabled),
  })
  const resources=useMemo(()=>policy.data?topologyResources(nodes,policy.data):[],[nodes,policy.data])
  const owners=useMemo(()=>new Set(resources.flatMap(r=>r.gateways)),[resources])
  const [metric,setMetric]=useViewChoice<Metric>('matrix',metrics,'延迟')
  const [from,setFrom] = useState(initialNode??'')
  const [traffic,setTraffic]=useState(initialNode??'')
  useEffect(()=>{
    if (!initialNode) return
    setFrom(initialNode)
    setTraffic(initialNode)
  },[initialNode])
  const [compact,setCompact] = useState(()=>window.matchMedia('(max-width: 760px)').matches)
  useEffect(()=>{
    const media = window.matchMedia('(max-width: 760px)')
    const update = ()=>setCompact(media.matches)
    media.addEventListener('change',update)
    return ()=>media.removeEventListener('change',update)
  },[])
  const source = nodes.find(n=>n.id===(view==='path'?initialNode??from:from))??nodes.find(n=>n.online)??nodes[0]
  const target = nodes.find(n=>n.id===initialPeer && n.id!==source?.id)??nodes.find(n=>n.id!==source?.id)
  const readings = useMemo(()=>new Map((telemetry.data?.nodes??[]).filter(n=>n.online && n.stats).map(n=>[n.id,n])),[telemetry.data])
  function panel() {
    if (view==='traffic' && initialNode && !nodes.some(n=>n.id===initialNode)) {
      return <Alert variant="destructive"><CircleAlert/><AlertDescription>
        流量链接中的节点已移除或不属于此网络。
        {source && selectTraffic && <Button variant="link" onClick={()=>selectTraffic(source.id)}>查看 {source.name} 的流量</Button>}
      </AlertDescription></Alert>
    }
    if (!source) return <Empty>
      <EmptyHeader><EmptyMedia variant="icon"><NetworkIcon/></EmptyMedia><EmptyTitle>尚无网络节点</EmptyTitle></EmptyHeader>
      <p>在节点页创建并接入客户端，查看连接和流量。</p>
    </Empty>
    if (view==='traffic') return <Traffic network={network} node={nodes.find(n=>n.id===(initialNode??traffic))??source}
      select={id=>{setTraffic(id);selectTraffic?.(id)}} inspect={inspect}/>
    if (view==='path' && ((initialNode && initialNode!==source.id) || (initialPeer && initialPeer!==target?.id))) {
      return <Alert variant="destructive"><CircleAlert/><AlertDescription>
        该路径包含已移除或不属于此网络的节点。
        <Button variant="link" onClick={()=>openPath(nodes[0].id,nodes[1]?.id??'')}>重新选择路径</Button>
      </AlertDescription></Alert>
    }
    if (telemetry.isPending) return <p className="muted" role="status">{telemetry.isPaused?'等待网络恢复…':'正在读取节点连接状态…'}</p>
    return <>
      {telemetry.error && <Alert variant="destructive"><CircleAlert/><AlertDescription>
        {message(telemetry.error)}{telemetry.data && ' 当前显示上次上报的快照。'}
        <Button variant="link" disabled={telemetry.isFetching} onClick={()=>void telemetry.refetch()}>重试</Button>
      </AlertDescription></Alert>}
      {telemetry.data && view==='topology' && <>
        <p className="subtle">{nodes.filter(n=>n.online).length} / {nodes.length} 个节点在线 · {readings.size} 个节点已上报</p>
        {policy.error && <Alert variant="destructive"><CircleAlert/><AlertDescription>
          无法读取拓扑资源。{message(policy.error)}
          <Button variant="link" disabled={policy.isFetching} onClick={()=>void policy.refetch()}>重试</Button>
        </AlertDescription></Alert>}
        <Graph key={String(compact)+nodes.map(n=>n.id+(owners.has(n.id)?'*':'')).join(',')}
          network={network} compact={compact} resources={resources} owners={owners} openResource={openResource}
          telemetry={telemetry.data} selected={nodes.find(n=>n.id===from)} select={setFrom} inspect={inspect} configure={configure} openPath={openPath}/>
      </>}
      {telemetry.data && view==='matrix' && <Matrix network={network} readings={readings}
        metric={metric} setMetric={setMetric} inspect={openPath}/>}
      {telemetry.data && view==='path' && <PathView network={network} readings={readings}
        source={source} target={target} inspect={openPath}/>}
    </>
  }

  return <section className="block-section ln-connect">
    <h2 className="sr-only">网络连接</h2>
    {panel()}
  </section>
}
