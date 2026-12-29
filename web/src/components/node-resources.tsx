import { useEffect, useRef, type ReactNode, type Ref } from 'react'
import {
  ArrowRightLeft, ChevronRight, Globe, KeyRound, Monitor, Network, Route, ShieldCheck, Waypoints, type LucideIcon,
} from 'lucide-react'
import type { NetworkNode } from '../api'
import { effectiveSettings, type Policy } from '../policy'
import { forwardingSource, forwardingValues } from '@/lib/forwarding'
import type { NodeInfo } from '@/lib/node-info'
import { vpnNetworkLabel } from '@/lib/vpn'
import { Button, DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui'
import type { NodesProps } from './lists'

type Props = Pick<NodesProps,'network'|'openResource'|'openPortal'|'openVpnNetwork'|'vpnFocus'> & {
  node:NetworkNode
  policy:Policy
  info:NodeInfo
}

function summary(items:string[]) {
  return items.slice(0,2).join('、')+(items.length>2?' 等':'')
}

function ResourceRow({node,label,icon:Icon,count,description,onClick,children,ref}:{
  node:string; label:string; icon:LucideIcon; count?:number; description:string; ref?:Ref<HTMLButtonElement>
} & ({onClick:()=>void; children?:never} | {onClick?:never; children:ReactNode})) {
  const button = <Button ref={ref} variant="ghost" aria-label={node+' '+label+(count===undefined?'':' '+count)} onClick={onClick}>
    <Icon/>
    <span className="min-w-0">
      <span>{label}{count!==undefined && <> <strong>{count}</strong></>}</span>
      <small>{description}</small>
    </span>
    <ChevronRight/>
  </Button>
  return children ? <DropdownMenu>
    <DropdownMenuTrigger render={button}/>
    <DropdownMenuContent>{children}</DropdownMenuContent>
  </DropdownMenu> : button
}

export function NodeResources({network,node,info,policy,openResource,openPortal,openVpnNetwork,vpnFocus}:Props) {
  const gateway = useRef<HTMLButtonElement>(null)
  const portal = policy.vpn.find(p=>p.node_id===node.id)
  const linked = portal ? policy.vpn_networks?.filter(n=>n.portal_ids.includes(portal.id)) ?? [] : []
  useEffect(()=>{
    if (!vpnFocus || !portal) return
    const frame=requestAnimationFrame(()=>gateway.current?.scrollIntoView({block:'center'}))
    return ()=>cancelAnimationFrame(frame)
  },[vpnFocus,portal])

  const resources = ([
    {view:'routes',label:'子网路由',icon:Route,
      items:policy.routes.filter(r=>r.node_id===node.id).map(r=>r.mapped_cidr?r.cidr+' → '+r.mapped_cidr:r.cidr)},
    {view:'services',label:'端口转发',icon:ArrowRightLeft,
      items:policy.services.filter(s=>info.serviceIds.includes(s.id)).map(s=>s.name)},
    {view:'firewall',label:'防火墙规则',icon:ShieldCheck,
      items:policy.firewall.rules.filter(r=>info.firewallIds.includes(r.id)).map(r=>r.name)},
  ] as const).filter(item=>item.items.length)

  const forwarding = (() => {
    const own = policy.overrides[node.id]?.advanced
    const settings = effectiveSettings(policy,node.id).advanced
    const selected = (settings?.route_ids?.length ?? 0) + (settings?.routes?.length ?? 0)
    const excluded=settings?.excluded_route_ids?.length ?? 0
    const exits = forwardingValues('exit',settings,node.ip).addresses ?? []
    return ([
      {view:'routes', section:'receive', label:'路由接收', icon:Route,
        active:settings?.enable_manual_routes ? selected>0 : excluded>0,
        summary:settings?.enable_manual_routes ? '指定接收 · '+selected+' 项' : '自动接收 · 排除 '+excluded+' 项',
        source:forwardingSource('manual',own)},
      {view:'routes', section:'exit', label:'出口网关', icon:Globe,
        active:settings?.enable_exit_node, summary:'提供出口', source:own?.enable_exit_node===undefined?'继承':'单独设置'},
      {view:'routes', section:'consumers', label:'使用出口', icon:Globe,
        active:exits.length>0, summary:'经 '+exits.length+' 个出口', source:own?.exit_nodes===undefined?'继承':'单独设置'},
      {view:'services', section:'socks5', label:'SOCKS5 代理', icon:Waypoints,
        active:settings?.socks5_port, summary:'端口 '+settings?.socks5_port, source:forwardingSource('socks5',own)},
    ] as const).filter(item=>item.active)
  })()

  if (!resources.length && !forwarding.length && !portal) return null
  return <section className="node-related" aria-label="关联资源">
    <h3>关联资源</h3>
    <div className="node-resources">
      {resources.map(({view,label,icon,items})=>
        <ResourceRow key={view} node={node.name} label={label} icon={icon} count={items.length}
          description={summary(items)} onClick={()=>openResource(view,network.id,node.id)}/>
      )}
      {portal && <>
        <ResourceRow ref={gateway} node={node.name} label="VPN 接入网关" icon={KeyRound} count={1}
          description={portal.name+' · '+(portal.enabled?'已启用':'已停用')}
          onClick={()=>openResource('vpn',network.id,node.id)}/>
        {linked.length===1 && <ResourceRow node={node.name} label="VPN 网络" icon={Network} count={1}
          description={linked[0].name} onClick={()=>openVpnNetwork(linked[0].id,portal.id)}/>}
        {linked.length>1 && <ResourceRow node={node.name} label="VPN 网络" icon={Network} count={linked.length}
          description={summary(linked.map(n=>n.name))}>
          {linked.map(n=><DropdownMenuItem key={n.id} onClick={()=>openVpnNetwork(n.id,portal.id)}>
            <span className="wrap-anywhere">{vpnNetworkLabel(n)}</span>
          </DropdownMenuItem>)}
        </ResourceRow>}
        {portal.clients.length>0 && <ResourceRow node={node.name} label="主网直连设备" icon={Monitor}
          count={portal.clients.length} description={summary(portal.clients.map(c=>c.name))}
          onClick={()=>openPortal(portal.id)}/>}
      </>}
      {forwarding.map(({view,section,label,icon,source,summary})=>
        <ResourceRow key={label} node={node.name} label={label} icon={icon}
          description={summary+' · '+(source==='继承'?'继承默认':source)}
          onClick={()=>openResource(view,network.id,node.id,section)}/>
      )}
    </div>
  </section>
}
