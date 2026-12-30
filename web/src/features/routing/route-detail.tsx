import {useState} from 'react'
import {ArrowUpRight, Pencil} from 'lucide-react'
import type {Route, Policy} from '@/policy'
import type {ListProps} from './forwarding-list'
import {useOverlay} from '@/hooks/use-overlay'
import {defaultReceives} from '@/lib/route-assignment'
import {type advertisement, prefixOf, recipients, references} from '@/lib/route-plan'
import {
  Button, HelpTip,
  Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle,
  ScrollPanel,
} from '@/components/ui'
import {State} from '@/components/status'
import type {Scope} from '@/components/policy-scope'

export function RoutePreview({scope,route,draft,remove=false}:{
  scope:Scope;route:Route;draft:Policy;remove?:boolean
}) {
  const {network,policy}=scope
  const prev=policy.routes.find(r=>r.id===route.id)
  const replacing=prev && (remove || (prev.enabled && !route.enabled) || prefixOf(prev)!==prefixOf(route))
  const impacted=prev && (replacing || route.node_id!==prev.node_id) ? references(policy,prev) : null
  const next=remove?[]:recipients(network.nodes,draft,route)
  const paused=!remove && !route.enabled ? recipients(network.nodes,draft,{...route,enabled:true}) : []
  const byDefault=defaultReceives(draft,route)
  const defaultChanged=!remove && defaultReceives(policy,prev??route)!==byDefault
  const excluded=(p:Policy,n:string)=>{
    const local=p.overrides[n]?.advanced, defaults=p.defaults.advanced
    return !(local?.enable_manual_routes ?? defaults?.enable_manual_routes) &&
      (local?.excluded_route_ids ?? defaults?.excluded_route_ids)?.includes(route.id)
  }
  const newlyExcluded=!remove && route.enabled && network.nodes.some(n=>n.id!==route.node_id &&
    excluded(draft,n.id) && (!prev?.enabled || !excluded(policy,n.id)))
  const selected=new Set(next)
  const lost=prev ? recipients(network.nodes,policy,prev).filter(n=>!selected.has(n)) : []
  const cleared=(remove ? [policy.defaults,...Object.values(policy.overrides)] : [policy.overrides[route.node_id]])
    .filter(s=>s?.advanced?.route_ids?.includes(route.id) || s?.advanced?.excluded_route_ids?.includes(route.id)).length
  return <section className="route-preview">
    {!remove && route.enabled && (next.length ? <div>
      <h3>预计 {next.length} 台节点接收此通告</h3>
      <p className="hint">{next.map(n=>n.name).join('、')}</p>
    </div> : <p className="hint">当前没有其他节点接收此路由。</p>)}
    {!!lost.length && <div>
      <h3>预计 {lost.length} 台节点停止接收此通告</h3>
      <p className="hint">{lost.map(n=>n.name).join('、')}</p>
    </div>}
    {!remove && !route.enabled && <p className="hint">启用后预计 {paused.length} 台节点接收{paused.length?' · '+paused.map(n=>n.name).join('、'):''}</p>}
    {defaultChanged && <p className="notice">继承网络默认策略的新节点将{byDefault?'接收':'不接收'}此路由。</p>}
    {newlyExcluded && <p className="notice">排除此路由的自动接收节点将只跟随控制面管理的通告，未纳管节点的动态通告不会自动加入。</p>}
    {!!cleared && <p className="notice">将同步移除 {cleared} 处对该路由的指定接收或排除设置，保留其他选择及独立填写的网段。</p>}
    {prev && prefixOf(prev)!==prefixOf(route) && !remove && <p className="hint">勾选此路由的节点会跟随变更，手填网段保持原值。</p>}
    {impacted && !!impacted.rules.length && <p className="notice">涉及 {impacted.rules.length} 条按地址匹配的防火墙规则，请核对原地址范围。</p>}
    {impacted && !!(impacted.devices.length+impacted.networks.length) &&
      <p className="notice">涉及 VPN 路由范围。请核对自定义 AllowedIPs，路由变化后需重新导入设备配置。</p>}
  </section>
}

type DetailProps = {
  scope:Scope; route:Route; reported:ReturnType<typeof advertisement>; edit:()=>void; dismiss:()=>void
  links:ListProps['links']
}

export function RouteDetail({scope,route,reported,edit,dismiss,links}:DetailProps) {
  const {policy,network}=scope
  const {go,openPath,openVpnNetwork,showDetail}=links
  const gateway=network.nodes.find(n=>n.id===route.node_id)
  const receivers=recipients(network.nodes,policy,route)
  const {services,rules,networks,devices}=references(policy,route)
  const [after,setAfter]=useState<()=>void>()
  const {rootProps,close}=useOverlay(after??dismiss)
  const failure = !gateway ? '网关节点已移除' : gateway.revoked ? '网关授权已撤销' :
    gateway.observing ? '网关待接管，暂未下发配置' : gateway.error || (!gateway.online ? '网关未连接，暂时无法确认通告。' : '')
  return <Sheet {...rootProps}>
    <SheetContent>
      <SheetHeader>
        <SheetTitle className="wrap-anywhere">{route.name}</SheetTitle>
        <SheetDescription className="sr-only">子网路由详情</SheetDescription>
      </SheetHeader>
      <ScrollPanel className="body-fields route-detail">
        <section>
          <div className="split-line"><h3>发布配置</h3><span className={route.enabled?'green':'muted'}>{route.enabled?'已启用':'已停用'}</span></div>
          <dl>
            <div><dt>通告网段</dt><dd className="mono">{prefixOf(route)}</dd></div>
            {route.mapped_cidr && <div><dt>实际网段</dt><dd className="mono">{route.cidr}</dd></div>}
            <div><dt>网关节点</dt><dd>{gateway?<Button variant="link" className="resource-link"
              onClick={()=>showDetail(gateway.id)}>{gateway.name}<ArrowUpRight/></Button>:'已移除'}</dd></div>
            {gateway && <div><dt>网关同步</dt><dd><State node={gateway}/></dd></div>}
          </dl>
          {failure && <p className="notice">{failure}</p>}
        </section>
        <section>
          <div className="help-caption"><h3>预计接收 <small>{receivers.length} 台</small></h3>
            <HelpTip label="预计接收">通告状态来自接收端实时路由表。确认业务连通性时，还需核对宿主机路由。</HelpTip>
          </div>
          {!route.enabled ? <p className="hint">路由已停用，重新启用后恢复指定接收。</p> :
            !receivers.length && <p className="hint">当前策略下没有其他托管节点接收此路由。</p>}
          {!!receivers.length && gateway?.online && !scope.statsPending && !scope.stats && !scope.unavailable && <p className="notice" role="status">暂时无法读取 ET 路由表，将自动重试。</p>}
          {receivers.map(n=><div key={n.id} className="route-recipient">
            <div><strong>{n.name}</strong><small className="micro">{scope.statsPending ? '正在读取路由表…' : reported(n)}</small></div>
            <State node={n}/>
            <Button size="sm" variant="link" aria-label={'查看 '+n.name+' 到 '+gateway?.name+' 的路径'}
              disabled={!gateway} onClick={()=>openPath(n.id,route.node_id)}>查看路径<ArrowUpRight/></Button>
          </div>)}
        </section>
        {!!(services.length+rules.length+networks.length+devices.length) && <section>
          <div className="help-caption"><h3>关联配置</h3>
            <HelpTip label="关联配置">按通告网段匹配服务目标、防火墙规则中的 IP 或网段，以及 VPN 设备的路由范围。</HelpTip>
          </div>
          <dl>
            {services.map(s=><div key={s.id}><dt>端口转发</dt><dd>
              <Button className="resource-link" variant="link" onClick={()=>go('services',network.id,undefined,s.id)}>
                {s.name}<ArrowUpRight/>
              </Button>{!s.enabled&&'（停用）'}<small className="micro">{s.target_ip}:{s.target_port}</small></dd></div>)}
            {rules.map(r=><div key={r.id}><dt>防火墙</dt><dd>
              <Button className="resource-link" variant="link" onClick={()=>go('firewall',network.id,undefined,r.id)}>
                {r.name}<ArrowUpRight/>
              </Button> · {r.action==='allow'?'允许':'拒绝'}{!r.enabled&&'（停用）'}</dd></div>)}
            {networks.map(n=><div key={n.id}><dt>VPN 网络</dt><dd>
              <Button className="resource-link" variant="link" onClick={()=>openVpnNetwork(n.id)}>
                {n.name}<ArrowUpRight/>
              </Button>{!n.enabled&&'（停用）'}</dd></div>)}
          </dl>
          {devices.length>0 && <section>
            <h3>VPN 设备 · {devices.length} 台</h3>
            <dl>{devices.map(d=><div key={d.id}><dt>{d.source}</dt><dd>
              <Button className="resource-link" variant="link" onClick={()=>openVpnNetwork(d.networkId,d.id)}>
                {d.name}<ArrowUpRight/>
              </Button>{!d.active&&'（停用）'}</dd></div>)}</dl>
          </section>}
        </section>}
      </ScrollPanel>
      <SheetFooter><Button variant="secondary" onClick={close}>关闭详情</Button>
        <Button disabled={!!scope.unavailable} onClick={()=>{setAfter(()=>edit);close()}}><Pencil/>编辑路由</Button>
      </SheetFooter>
    </SheetContent>
  </Sheet>
}
