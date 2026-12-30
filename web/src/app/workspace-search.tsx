import {pageIcons} from './navigation-icons'
import {useEffect, useState} from 'react'
import {useQuery} from '@tanstack/react-query'
import {ArrowRightLeft, Hexagon, KeyRound, Network as NetworkIcon, Route, Search, ShieldCheck, type LucideIcon} from 'lucide-react'
import type {Network} from '../api'
import {transport} from '@/lib/firewall'
import {policyOptions} from '@/queries/policy'
import {destinations, pageKey, standalone, type View} from '@/lib/navigation'
import {
  Button, Combobox, ComboboxTrigger, ComboboxInput, ComboboxList, ComboboxContent, ComboboxItem, ComboboxEmpty,
  Tooltip, TooltipTrigger, TooltipContent,
} from '@/components/ui'

type Destination = {
  key:string
  label:string
  hint:string
  keywords?:string
  icon:LucideIcon
  visit:()=>void
}

export function WorkspaceSearch({network,networks,go,inspect,openVpnNetwork}:{
  network?:Network
  networks:Network[]
  go:(view:View,networkId?:string,section?:string,focus?:string)=>void
  inspect:(id:string)=>void
  openVpnNetwork:(id:string,device?:string)=>void
}) {
  const [open,setOpen] = useState(false)
  const policy = useQuery({
    ...policyOptions(network),
    enabled:open && !!network,
    staleTime:Infinity,
    retry:false,
  })
  useEffect(()=>{
    function keydown(e:KeyboardEvent) {
      if (e.key.toLowerCase()!=='k' || (!e.metaKey && !e.ctrlKey) || e.repeat || e.isComposing) return
      if (document.querySelector('[data-slot=dialog-content],[data-slot=alert-dialog-content],[data-slot=sheet-content]')) return
      e.preventDefault()
      setOpen(true)
    }
    document.addEventListener('keydown',keydown)
    return ()=>document.removeEventListener('keydown',keydown)
  },[])
  const items:Destination[] = []
  if (open) {
    for (const n of networks) items.push({
      key:'network-'+n.id,label:n.name,hint:'网络 · '+n.cidr,icon:NetworkIcon,visit:()=>go('overview',n.id),
    })
    for (const n of network?.nodes ?? []) items.push({
      key:'node-'+n.id,label:n.name,hint:'节点 · '+n.ip+' · '+(n.revoked?'已撤销授权':n.state==='waiting'?'待接入':n.online?'在线':'离线'),icon:Hexagon,visit:()=>inspect(n.id),
    })
    if (network) items.push({key:'firewall-check',label:'访问检查',hint:'防火墙 · 工具',icon:ShieldCheck,
      visit:()=>go('firewall',network.id,'check')})
    if (policy.data && network) {
      const {routes,services,vpn,firewall} = policy.data
      const owner=(id:string)=>network.nodes.find(n=>n.id===id)?.name ?? '节点已移除'
      for (const r of routes) items.push({key:'route-'+r.id,label:r.name,hint:'路由 · '+r.cidr+(r.mapped_cidr?' → '+r.mapped_cidr:'')+' · '+owner(r.node_id),icon:Route,
        visit:()=>go('routes',network.id,undefined,r.id)})
      for (const s of services) items.push({key:'service-'+s.id,label:s.name,icon:ArrowRightLeft,
        hint:'服务 · '+owner(s.node_id)+' · '+s.protocol.toUpperCase()+' '+s.bind_ip+':'+s.bind_port+' → '+s.target_ip+':'+s.target_port,
        visit:()=>go('services',network.id,undefined,s.id)})
      for (const obj of firewall.objects ?? []) items.push({key:'object-'+obj.id,label:obj.name,icon:ShieldCheck,
        keywords:obj.entries?.join(' '),hint:'地址对象 · '+[...(obj.entries??[]),...((obj.children??[]).length?[(obj.children??[]).length+' 个子对象']:[])].slice(0,3).join('、'),
        visit:()=>go('firewall',network.id,'objects',obj.id)})
      for (const rule of firewall.rules) items.push({key:'rule-'+rule.id,label:rule.name,icon:ShieldCheck,
        keywords:[...rule.sources,...rule.destinations].filter(text=>!text.startsWith('object:')).join(' '),
        hint:'防火墙 · '+(rule.enabled?rule.action==='allow'?'允许':'拒绝':'停用')+' · '+transport(rule),visit:()=>go('firewall',network.id,undefined,rule.id)})
      for (const v of policy.data.vpn_networks??[]) {
        items.push({key:'vpn-network-'+v.id,label:v.name,hint:'VPN 网络 · '+v.cidr,icon:KeyRound,visit:()=>openVpnNetwork(v.id)})
        for (const c of v.clients) items.push({key:'client-'+c.id,label:c.name,hint:v.name+' · '+c.ip,icon:KeyRound,visit:()=>openVpnNetwork(v.id,c.id)})
      }
      for (const v of vpn) {
        items.push({key:'vpn-'+v.id,label:v.name,hint:'VPN 接入网关 · '+owner(v.node_id)+' · UDP '+v.listen_port,icon:KeyRound,visit:()=>go('vpn',network.id,'gateways',v.node_id)})
      }
    }
    for (const group of destinations) for (const page of group.pages) {
      if (network || standalone(page.view)) items.push({key:pageKey(page),label:page.title,icon:pageIcons[page.view],
        hint:group.label+' · 页面',visit:()=>go(page.view,network?.id,page.section)})
    }
  }
  return <Combobox<Destination> items={items} value={null} open={open} onOpenChange={setOpen}
    autoHighlight itemToStringValue={item=>item.key} itemToStringLabel={item=>item.label+' '+item.hint+(item.keywords?' '+item.keywords:'')}
    onValueChange={item=>{if (item) {setOpen(false);item.visit()}}}>
    <Tooltip disabled={open}>
      <TooltipTrigger render={<ComboboxTrigger aria-label="全局搜索" aria-keyshortcuts="Meta+k Control+k"
        className="search-shortcut" render={<Button variant="ghost" size="icon"/>}/>}>
        <Search/>
      </TooltipTrigger>
      <TooltipContent>全局搜索 <kbd>{/Mac|iPhone|iPad|iPod/i.test(navigator.userAgent)?'⌘ K':'Ctrl K'}</kbd></TooltipContent>
    </Tooltip>
    <ComboboxContent align="end" className="workspace-search">
      <ComboboxInput aria-label="搜索网络、节点或功能" placeholder="搜索节点、IP、网段或功能" showTrigger={false}/>
      {policy.isError && <p className="notice p-2">资源读取失败，暂时只能查找网络、节点和页面。</p>}
      <ComboboxEmpty>{policy.isLoading?'正在读取网络资源…':'没有匹配的结果'}</ComboboxEmpty>
      <ComboboxList>{(item:Destination)=><ComboboxItem key={item.key} value={item}>
        <item.icon aria-hidden/><span className="min-w-0">{item.label}<small className="block">{item.hint}</small></span>
      </ComboboxItem>}</ComboboxList>
    </ComboboxContent>
  </Combobox>
}
