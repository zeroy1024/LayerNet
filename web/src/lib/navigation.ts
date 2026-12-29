import {
  Activity, ArrowRightLeft, Hexagon, KeyRound, LayoutGrid, Network, Waypoints,
  Route, Settings, ShieldCheck, SlidersHorizontal, type LucideIcon,
} from 'lucide-react'

export type View = 'overview'|'networks'|'nodes'|'connections'|'routes'|'services'|'firewall'|'vpn'
  |'activity'|'network'|'import'|'system'

export type Page = {view:View; section?:string; title:string}
type Group = {label:string; icon:LucideIcon; divider?:boolean; pages:Page[]}

export const networkManager:Group = {label:'网络管理',icon:Network,pages:[
  {view:'networks',title:'全部网络'}, {view:'import',title:'导入网络'},
]}

export const navigation:Group[] = [
  {label:'概览',icon:LayoutGrid,pages:[
    {view:'overview',title:'网络概览'},
  ]},
  {label:'节点',icon:Hexagon,pages:[
    {view:'nodes',title:'全部节点'},
  ]},
  {label:'连接',icon:Waypoints,pages:[
    {view:'connections',section:'topology',title:'网络拓扑'},
    {view:'connections',section:'matrix',title:'链路矩阵'},
    {view:'connections',section:'path',title:'路径分析'},
    {view:'connections',section:'traffic',title:'节点流量'},
  ]},
  {label:'路由',icon:Route,divider:true,pages:[
    {view:'routes',title:'子网路由'},
    {view:'routes',section:'receive',title:'路由接收'},
    {view:'routes',section:'exit',title:'出口网关'},
    {view:'routes',section:'consumers',title:'使用出口'},
  ]},
  {label:'服务',icon:ArrowRightLeft,pages:[
    {view:'services',title:'端口转发'}, {view:'services',section:'socks5',title:'SOCKS5 代理'},
  ]},
  {label:'防火墙',icon:ShieldCheck,pages:[
    {view:'firewall',title:'访问规则'},
    {view:'firewall',section:'objects',title:'地址对象'},
    {view:'firewall',section:'check',title:'访问检查'},
  ]},
  {label:'VPN',icon:KeyRound,pages:[
    {view:'vpn',title:'VPN 网络'},
    {view:'vpn',section:'clients',title:'接入终端'},
    {view:'vpn',section:'gateways',title:'接入网关'},
  ]},
  {label:'活动',icon:Activity,divider:true,pages:[
    {view:'activity',section:'events',title:'事件与日志'},
    {view:'activity',section:'versions',title:'配置版本'},
    {view:'activity',section:'incidents',title:'系统事件'},
  ]},
  {label:'设置',icon:SlidersHorizontal,pages:[
    {view:'network',section:'general',title:'常规与地址'},
    {view:'network',section:'mesh',title:'组网与中继'},
    {view:'network',section:'dns',title:'DNS 管理'},
    {view:'network',section:'security',title:'接入安全'},
    {view:'network',section:'engine',title:'引擎默认'},
  ]},
  {label:'系统',icon:Settings,pages:[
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
  if (view==='routes' && section==='manual') section='receive'
  if (view==='network') {
    if (!section || section==='defaults' || section==='allocation') section='general'
    if (section==='derp') section='mesh'
  }
  const page = group.pages.find(p=>p.view===view && p.section===section)
    ?? group.pages.find(p=>p.view===view)!
  return {group,page}
}
