import {BaseEdge, Handle, Position, getBezierPath, type EdgeProps, type Node, type NodeProps} from '@xyflow/react'
import {ArrowUpRight, ChevronRight, Gauge, KeyRound, Layers, Network, Radio, X} from 'lucide-react'
import type {NetworkNode} from './api'
import type {Branch, ResourceKind, TopologyResource} from './lib/topology-layout'
import {
  Button, DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuTrigger, HelpTip,
} from '@/components/ui'

const kinds={
  subnet:{label:'代理子网',Icon:Network},
  vpn:{label:'VPN 网络',Icon:KeyRound},
}

type Layer={visible:boolean;toggle:()=>void}
export function LayerMenu({subnet,vpn,delay,motion}:Record<ResourceKind|'delay'|'motion',Layer>) {
  const layers=[
    {...kinds.subnet,...subnet}, {...kinds.vpn,...vpn},
    {Icon:Gauge,label:'链路延迟',...delay}, {Icon:Radio,label:'流量动画',...motion},
  ]
  return <DropdownMenu>
    <DropdownMenuTrigger render={<Button size="icon" variant="ghost" aria-label="显示图层"/>}><Layers/></DropdownMenuTrigger>
    <DropdownMenuContent className="ln-layers" side="top" sideOffset={8} aria-label="显示图层">
      {layers.map(({label,Icon,visible,toggle})=><DropdownMenuCheckboxItem key={label}
        className={Icon===Radio?'ln-animation-layer':undefined} checked={visible} onCheckedChange={toggle} closeOnClick={false}>
        <Icon/>{label}
      </DropdownMenuCheckboxItem>)}
    </DropdownMenuContent>
  </DropdownMenu>
}

export type ResourcePoint=Node<{
  branch:Branch; active:boolean; dim:boolean; choose:()=>void
},'resource'>

export function ResourceNode({data:{branch,active,dim,choose}}:NodeProps<ResourcePoint>) {
  const {kind,items}=branch
  const {label,Icon}=kinds[kind]
  const group=items.length>1
  return <>
    <Handle type="target" position={Position.Top}/>
    <Button className="ln-resource nodrag nopan" variant="ghost" data-kind={kind} data-dim={dim}
      aria-pressed={active} aria-label={group?'展开'+label+' '+items.length:'查看'+label+' '+items[0].name+' '+items[0].cidr}
      onClick={choose}>
      <Icon/>
      <span><strong>{group?label:items[0].name}</strong>
        <small>{group?items.length+' 个网络':items[0].cidr}</small></span>
      {group && <ChevronRight/>}
    </Button>
  </>
}

export function ResourceEdge({sourceX,sourceY,targetX,targetY}:EdgeProps) {
  // Start just below the gateway caption, leaving the mesh handles unchanged.
  const [path]=getBezierPath({sourceX,sourceY:sourceY+64,targetX,targetY,
    sourcePosition:Position.Bottom,targetPosition:Position.Top})
  return <BaseEdge path={path} interactionWidth={0}/>
}

export function ResourceList({items,choose}:{items:TopologyResource[];choose:(item:TopologyResource)=>void}) {
  return (['subnet','vpn'] as const).map(kind=>{
    const rows=items.filter(item=>item.kind===kind)
    if (!rows.length) return null
    const {label,Icon}=kinds[kind]
    return <section className="ln-peers ln-resources" key={kind}>
      <h3>{label} <small>{rows.length}</small></h3>
      {rows.map(r=><Button key={r.id} variant="ghost" data-kind={kind} onClick={()=>choose(r)}>
        <Icon/><span>{r.name}</span><small>{r.cidr}</small><ChevronRight/>
      </Button>)}
    </section>
  })
}

export type OpenResource=(kind:ResourceKind,id:string)=>void

export function ResourceDetails({branch,nodes,choose,focus,clear,open}:{
  branch:Branch;nodes:NetworkNode[];choose:(item:TopologyResource)=>void
  focus:(id:string)=>void;clear:()=>void;open:OpenResource
}) {
  const {items,kind,gateways}=branch
  const [resource]=items
  const {label,Icon}=kinds[kind]
  const group=items.length>1
  return <>
    <div className="focus-actions ln-resource-heading" data-kind={kind}>
      <Icon/><h3>{group?label+' · '+items.length:resource.name}</h3>
      <Button variant="ghost" size="icon" aria-label="关闭资源详情" onClick={clear}><X/></Button>
    </div>
    {!group && <>
      <dl>
        <div><dt>资源类型</dt><dd>{label}</dd></div>
        <div><dt>{kind==='vpn'?'VPN 网段':'通告网段'}</dt><dd className="mono">{resource.cidr}</dd></div>
        {resource.actual && <div><dt>实际网段</dt><dd className="mono">{resource.actual}</dd></div>}
      </dl>
      <Button variant="link" onClick={()=>open(kind,resource.id)}>
        {kind==='vpn'?'查看 VPN 网络':'查看子网路由'}<ArrowUpRight/>
      </Button>
    </>}
    <div className="ln-peers ln-resources">
      <div className="help-caption"><h3>关联网关 <small>{gateways.length}</small></h3>
        <HelpTip label="关联网关">连线表示已启用的配置关联。网关在线状态不代表业务可达。</HelpTip>
      </div>
      {nodes.filter(n=>gateways.includes(n.id)).map(n=>
        <Button key={n.id} variant="ghost" onClick={()=>focus(n.id)}>
          <span>{n.name}</span><small>{n.online?'在线':'离线'}</small><ChevronRight/>
        </Button>)}
      {!gateways.length && <p className="notice">暂无已启用的接入网关</p>}
    </div>
    {group && <ResourceList items={items} choose={choose}/>}
  </>
}
