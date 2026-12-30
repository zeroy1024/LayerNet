import type {Network} from '../api/networks.ts'

export type View = 'overview'|'networks'|'nodes'|'connections'|'routes'|'services'|'firewall'|'vpn'
  |'activity'|'network'|'import'|'system'

export const settingsSections = [
  {section:'general',title:'常规与地址'},
  {section:'mesh',title:'组网与中继'},
  {section:'dns',title:'DNS 管理'},
  {section:'security',title:'接入与安全'},
  {section:'engine',title:'传输与性能'},
] as const
export type SettingsSection = typeof settingsSections[number]['section']

export type Page = {view:View; section?:string; title:string}
export type Group = {label:string; divider?:boolean; pages:Page[]}

export const networkManager:Group = {label:'网络管理',pages:[
  {view:'networks',title:'全部网络'}, {view:'import',title:'导入网络'},
]}

export const navigation:Group[] = [
  {label:'概览',pages:[
    {view:'overview',title:'网络概览'},
  ]},
  {label:'节点',pages:[
    {view:'nodes',title:'全部节点'},
  ]},
  {label:'连接',pages:[
    {view:'connections',section:'topology',title:'网络拓扑'},
    {view:'connections',section:'matrix',title:'链路矩阵'},
    {view:'connections',section:'path',title:'路径分析'},
  ]},
  {label:'路由',divider:true,pages:[
    {view:'routes',title:'子网路由'},
    {view:'routes',section:'exit',title:'出口网关'},
  ]},
  {label:'服务',pages:[
    {view:'services',title:'端口转发'}, {view:'services',section:'socks5',title:'SOCKS5 代理'},
  ]},
  {label:'防火墙',pages:[
    {view:'firewall',title:'访问规则'},
    {view:'firewall',section:'objects',title:'地址对象'},
  ]},
  {label:'VPN',pages:[
    {view:'vpn',title:'VPN 网络'},
    {view:'vpn',section:'gateways',title:'接入网关'},
  ]},
  {label:'活动',divider:true,pages:[
    {view:'activity',section:'events',title:'事件与日志'},
    {view:'activity',section:'versions',title:'配置版本'},
    {view:'activity',section:'incidents',title:'系统事件'},
  ]},
  {label:'设置',pages:settingsSections.map(item=>({view:'network',...item}))},
  {label:'系统',pages:[
    {view:'system',title:'控制面'},
    {view:'system',section:'gateway',title:'Gateway'},
    {view:'system',section:'account',title:'账户与安全'},
    {view:'system',section:'appearance',title:'界面外观'},
    {view:'system',section:'maintenance',title:'系统维护'},
  ]},
]

export const destinations = [...navigation, networkManager]
export const pages = destinations.flatMap(group=>group.pages)
export const standalone = (id:View) => id==='networks' || id==='import' || id==='system'
export const pageKey = (p:Page) => p.section ? p.view+'-'+p.section : p.view

export function locationFor(view:View,section?:string) {
  const group = destinations.find(g=>g.pages.some(p=>p.view===view))!
  if (view==='routes' && section==='consumers') section='exit'
  const page = group.pages.find(p=>p.view===view && p.section===section)
    ?? group.pages.find(p=>p.view===view)!
  return {group,page}
}

export type WorkspaceSearch = {
  view:View
  network:string
  section?:string
  detail?:string
  focus?:string
  peer?:string
  vpn_network?:string
}

export function validateSearch(search:Record<string,unknown>):WorkspaceSearch {
  return {
    view: pages.find(page => page.view === search.view)?.view ?? 'overview',
    ...(search.view==='nodes' && search.detail!==undefined
      ? {detail:typeof search.detail==='string' && search.detail && search.network ? search.detail : 'invalid'}
      : {}),
    ...(typeof search.focus==='string' && search.network ? {focus:search.focus} : {}),
    ...(search.view==='connections' && search.section==='path' && search.network && typeof search.peer==='string'
      ? {peer:search.peer} : {}),
    network: search.network === undefined ? '' : typeof search.network === 'string' ? search.network : 'invalid',
    ...(typeof search.section === 'string' ? {section:search.section} : {}),
    ...(search.view==='vpn' && search.vpn_network!==undefined
      ? {vpn_network:typeof search.vpn_network==='string' && search.vpn_network && search.network ? search.vpn_network : 'invalid'}
      : {}),
  }
}

export function resolvePage(search:WorkspaceSearch,available?:Network[]) {
  const networks=available??[]
  const network = search.network ? networks.find(n => n.id === search.network) : networks[0]
  const missing = !!available && !!search.network && !network && !standalone(search.view)
  const view = !network && !missing && !standalone(search.view) ? 'networks' : search.view
  const {group,page} = locationFor(view,search.vpn_network ? undefined : search.section)
  const section = (view==='routes' && (search.section==='receive'||search.section==='consumers')) ||
    (view==='firewall' && search.section==='check')
    ? search.section : page.section ?? ''
  const nodeFilter=view==='nodes' && ['online','issues','applied'].includes(search.focus??'') ? search.focus:undefined
  const waiting=view==='nodes' && search.section==='pending'
  return {networks,network,missing,view,group,page,section,nodeFilter,waiting}
}

export type WorkspaceLocation = ReturnType<typeof resolvePage>
export type Navigate = (target:WorkspaceSearch,replace?:boolean)=>void

// Always construct a fresh search so a resource ID cannot follow the user
// to a different network. Closing a linked check replaces its URL so Back returns to the source.
export function workspaceLinks({network,view,section,nodeFilter,waiting}:WorkspaceLocation,navigate:Navigate) {
  const current=network?.id??''
  const go = (view:View, network=current, section?:string, focus?:string, peer?:string) =>
    navigate({view,network,section,focus,peer})
  const visit = (target:Page) => go(target.view,current,target.section)
  const entry = (item:Group) => !network && item.pages[0].view==='overview'
    ? locationFor('networks').page : item.pages.find(p=>network || standalone(p.view))
  return {
    go,visit,entry,
    switchNetwork:(id:string)=>go(standalone(view)?'overview':view,id,standalone(view)||section==='check'?undefined:section),
    showDetail:(detail?:string,panel?:string)=>navigate({
      view:'nodes',network:current,section:panel??(waiting?'pending':undefined),detail,
      ...(!panel && nodeFilter?{focus:nodeFilter}:{}),
    }),
    openPath:(from:string,to:string)=>go('connections',current,'path',from,to),
    replaceTopologyFocus:(focus?:string)=>navigate({view:'connections',network:current,section:'topology',focus:focus||undefined},true),
    openVpnNetwork:(vpn_network?:string,focus?:string)=>navigate({view:'vpn',network:current,vpn_network,focus}),
    openGateways:(focus?:string)=>go('vpn',current,'gateways',focus),
    closeCheck:(focus?:string)=>navigate({view:'firewall',network:current,focus},true),
    openSection:(panel:string)=>view==='routes' || (view==='firewall' && section==='check')
      ? navigate({view,network:current,section:panel||undefined},true)
      : go(view,current,panel||undefined),
  }
}

export type WorkspaceLinks = ReturnType<typeof workspaceLinks>
