import {useEffect, useMemo, useRef, useState} from 'react'
import {useViewChoice} from '@/hooks/use-view-choice'
import {
  Background, Panel, ReactFlow, useNodesState, type Edge, type Node as FlowNode,
  type ReactFlowInstance,
} from '@xyflow/react'
import {bytes} from '@/lib/traffic'
import {ArrowDown, ArrowRightLeft, ArrowUp, Maximize, ChevronRight, Circle, Hexagon, Minus, Plus} from 'lucide-react'
import type {Network, NetworkNode} from '@/api'
import type {Telemetry} from '@/policy'
import {branchesFor, branchLayout, coreLayout, type TopologyResource} from '@/lib/topology-layout'
import {
  LayerMenu, ResourceDetails, ResourceEdge, ResourceList, ResourceNode, type OpenResource,
  type ResourcePoint,
} from './topology-resources'
import {nodeChoices, nodeLabel} from '@/components/resource-fields'
import {State} from '@/components/status'
import {nodeSummary} from '@/lib/node-info'
import {
  Button, ScrollArea, Combobox, ComboboxTrigger, ComboboxValue, ComboboxContent, ComboboxInput,
  ComboboxEmpty, ComboboxList, ComboboxItem, Tooltip, TooltipTrigger, TooltipContent, HelpTip,
} from '@/components/ui'
import {connectivity, directChannel} from '@/lib/connectivity'
import {mapTypes, qualityEdges, mapGateways, type MapPoint} from '@/components/topology/map-elements'
import type {OpenPath} from '@/components/topology/link-quality'
import {useTopology} from '@/components/topology/use-topology'
import {PeerLinks, FocusLinks, ClearFocus} from './focus-links'
import {NodeTraffic} from './node-traffic'
import {channelCounts, missing} from './readings'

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

export function Graph({network, telemetry, selected, select, compact, inspect, configure, openPath, resources, owners, openResource}:{
  resources:TopologyResource[]; owners:Set<string>; openResource:OpenResource
  network:Network; telemetry?:Telemetry; selected?:NetworkNode; select:(id:string)=>void; compact:boolean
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
    if ((!selected?.id && !choice) || !window.matchMedia('(max-width: 960px)').matches) return
    // On narrow screens the inspector follows the map. Wait for the page scroll reset.
    const frame=requestAnimationFrame(()=>inspector.current?.scrollIntoView({block:'start'}))
    return ()=>cancelAnimationFrame(frame)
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
  const observation = telemetry?.nodes.find(n=>n.online && n.id===selected?.id)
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
      {telemetry && <span className="ln-legend">{edges.length ? direct+' 对直连'+(relay?' · '+relay+' 对中继':'') : '尚无已上报的节点间链路'}
        {!!telemetry.summary?.quality?.partial && <span> · 部分异常 {telemetry.summary.quality.partial} 对</span>}
        {!!telemetry.summary?.quality?.degraded && <span className="notice"> · 质量下降 {telemetry.summary.quality.degraded} 对</span>}
        {!!telemetry.summary?.quality?.critical && <span className="red"> · 严重异常 {telemetry.summary.quality.critical} 对</span>}
      </span>}
      {dialog}
    </div>
    <ScrollArea viewport={<aside className="ln-inspector" ref={inspector} aria-label="拓扑节点信息"/>}>
      {!details && <header className="ln-node-summary" data-selected={!!selected}>
        <div className="ln-node-identity">
          {selected && <span className="avatar" data-gateway={gateway} aria-hidden>
            {gateway ? <ArrowRightLeft/> : <Hexagon/>}
          </span>}
          <div className="min-w-0">
            <div className="ln-node-title">
              <h3 aria-label={selected?.name??'选择节点'}>
                <Combobox {...nodeChoices(nodes,selected?.id)} onValueChange={item=>{if (item) focus(item.id)}}>
                  <ComboboxTrigger render={<Button variant="outline"/>} aria-label="拓扑节点" aria-description={selected && nodeLabel(selected)}>
                    <span className="min-w-0 wrap-anywhere whitespace-normal text-left"><ComboboxValue placeholder="搜索或选择节点">{selected?.name}</ComboboxValue></span>
                  </ComboboxTrigger>
                  <ComboboxContent className="ln-node-menu">
                    <ComboboxInput showTrigger={false} aria-label="搜索拓扑节点" placeholder="搜索名称或虚拟 IP"/>
                    <ComboboxEmpty>没有匹配的节点</ComboboxEmpty>
                    <ComboboxList>{(n:NetworkNode)=>
                      <ComboboxItem key={n.id} value={n}><span className="min-w-0 wrap-anywhere">{nodeLabel(n)}</span></ComboboxItem>}
                    </ComboboxList>
                  </ComboboxContent>
                </Combobox>
              </h3>
              {role && <small>{role}</small>}
            </div>
            {selected && <span className="mono">{selected.state==='waiting'?'预留地址 ':''}{selected.ip}</span>}
          </div>
          {selected && <ClearFocus onClick={()=>select('')}/>}
        </div>
        {selected && <div className="ln-node-controls">
          <div className="ln-node-state">
            {!selected.revoked && (selected.online || selected.observing) &&
              <span className="status"><Circle className={selected.online?'dot green':'dot muted'} aria-hidden/>{selected.online?'在线':'未连接'}</span>}
            <State node={selected}/>
          </div>
          <div className="focus-actions"><FocusLinks node={selected} inspect={inspect} edit={configure}/></div>
        </div>}
      </header>}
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
        <NodeTraffic network={network} node={selected}/>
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
              <span className="status blue"><ArrowUp/><span className="sr-only">发送</span>{bytes(stats?.tx_bytes)}</span>
              <span className="status green"><ArrowDown/><span className="sr-only">接收</span>{bytes(stats?.rx_bytes)}</span>
            </dd></div>
            <div><dt>最近采集</dt><dd>{observation?.updated_at ? new Date(observation.updated_at*1000).toLocaleTimeString() : missing}</dd></div>
          </dl>
          {missingReport && <p className="hint">{missingReport}</p>}
        </section>
      </>}
    </ScrollArea>
  </div>
}
