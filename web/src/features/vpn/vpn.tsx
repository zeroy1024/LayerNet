import {TableAction} from '@/components/table-action'
import {useState} from 'react'
import {CircleAlert, ChevronRight, Circle, KeyRound, Plus, Search, X} from 'lucide-react'
import type {Portal, VpnClient, VpnNetwork} from '@/policy'
import {deviceRoutes, portalLimit, portalLoads, vpnBindings, vpnDeviceLimit, vpnStates, vpnUsage} from '@/lib/vpn'
import {VpnNetworks, portalLabel, type OpenVpnNetwork} from './vpn-networks'
import {DeviceActions, DeviceDialog, DeviceSwitch, gatewayChoices, PortalPicker, type DeviceAction} from './vpn-device'
import {VpnGateways} from './vpn-gateways'
import {vpnStateName as stateName} from './vpn-profile'
import type {Scope} from '@/components/policy-scope'
import {Header} from '@/components/feature-header'
import {
  Alert, AlertDescription, Button,
  Breadcrumb, BreadcrumbItem, BreadcrumbLink, BreadcrumbList, BreadcrumbPage, BreadcrumbSeparator,
  Empty, EmptyHeader, EmptyTitle, EmptyMedia, Table, TableHeader, TableHead, TableBody, TableRow,
  InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput, Collapsible, CollapsibleContent, CollapsibleTrigger,
  TableCell,
} from '@/components/ui'
import '@/resources.css'

export function Vpn({scope,networkId,section,openNetwork,openNode,openGateways}: {
  scope:Scope;networkId?:string;section:string
  openNetwork:OpenVpnNetwork;openNode:(id:string)=>void;openGateways:(focus?:string)=>void
}) {
  if (!networkId) {
    if (section==='gateways')
      return <VpnGateways scope={scope} openNetwork={openNetwork} openNode={openNode}/>
    return <VpnNetworks scope={scope} open={openNetwork} openGateways={openGateways}/>
  }
  const group=scope.policy.vpn_networks?.find(n=>n.id===networkId)
  return <>
    <div className="vpn-trail">
      <Breadcrumb aria-label="VPN 层级">
        <BreadcrumbList>
          <BreadcrumbItem>
            <BreadcrumbLink render={<Button variant="link" aria-label="返回 VPN 网络" onClick={()=>openNetwork()}/>}>VPN 网络</BreadcrumbLink>
          </BreadcrumbItem>
          <BreadcrumbSeparator/>
          <BreadcrumbItem><BreadcrumbPage>{group?.name??'网络不可用'}</BreadcrumbPage></BreadcrumbItem>
        </BreadcrumbList>
      </Breadcrumb>
      {group && <span className="mono">{group.cidr}</span>}
    </div>
    {group ? <VpnDevices scope={scope} entry={group}/> : <Alert variant="destructive">
      <CircleAlert/><AlertDescription>当前主网中找不到这个 VPN 网络，请返回列表重新选择。</AlertDescription>
    </Alert>}
  </>
}

function VpnDevices({scope,entry}:{scope:Scope;entry:VpnNetwork}) {
  const {network,policy}=scope
  const clientState=vpnStates(scope)
  const loads=portalLoads(vpnBindings(policy))
  const available=policy.vpn.filter(p=>entry.portal_ids.includes(p.id))
  const focusedGateway=available.find(p=>p.id===scope.focus)
  const choices=gatewayChoices(network,available)
  const current=(c:VpnClient)=>available.find(p=>p.id===c.portal_id)
  const full=(p:Portal)=>(loads.get(p.id)??0)>=portalLimit
  const usage=vpnUsage(entry)
  const preferred=available.find(p=>p.enabled && !full(p))??available.find(p=>!full(p))??available[0]
  const [action,setAction]=useState<DeviceAction>()
  const [search,setSearch]=useState('')
  const query=search.trim().toLowerCase()
  const openClientEditor=(client:VpnClient)=>setAction({kind:'edit',entry,client})
  function addClient() {
    if (!preferred || !usage.next) return
    openClientEditor({id:crypto.randomUUID(),name:'',ip:usage.next,enabled:!full(preferred),portal_id:preferred.id})
  }
  function switchPortal(c:VpnClient,id:string) {
    if (id===c.portal_id || !available.some(p=>p.id===id && (!c.enabled || !full(p)))) return
    setAction({kind:'switch',entry,client:{...c,portal_id:id}})
  }
  const devices = entry.clients.filter(c=>!query || [
    c.name,c.ip,current(c)?.name,...deviceRoutes(network.cidr,policy,entry,c),
  ].join(' ').toLowerCase().includes(query))
  const total = entry.clients.length
  const searchBox = total>0 && <InputGroup className="resource-search">
    <InputGroupAddon align="inline-start"><Search aria-hidden/></InputGroupAddon>
    <InputGroupInput aria-label="搜索接入设备" value={search} onChange={e=>setSearch(e.target.value)}
      placeholder="设备名称、IP 或路由"/>
    {search && <InputGroupAddon align="inline-end"><InputGroupButton
      size="icon-sm" aria-label="清除搜索" onClick={()=>setSearch('')}><X/></InputGroupButton></InputGroupAddon>}
  </InputGroup>
  const emptyMatch = !devices.length && <TableRow><TableCell colSpan={7}>
    <p className="py-6 text-center muted"><span role="status">未找到匹配项</span> <TableAction action="clearSearch" onClick={()=>setSearch('')}/></p>
  </TableCell></TableRow>
  const addBlocked=!available.length?'请先在 VPN 网络列表中编辑此网络，关联接入网关。':
    !usage.next?'地址池已满，停用的设备仍占用地址。':entry.clients.length>=vpnDeviceLimit?'每个 VPN 网络最多 512 台设备。':''
  return <>
    <section className="block-section vpn-section">
      <Header title="接入设备" count={entry.clients.length}
        help="新设备预填可用的固定 IP，切换网关时保留地址。设备路由决定哪些流量进入 VPN，访问权限由防火墙控制。"
        note={query ? '匹配 '+devices.length+' / '+total :
          focusedGateway ? portalLabel(network,focusedGateway)+' · 本网络分配 '+entry.clients.filter(c=>c.portal_id===focusedGateway.id).length+' 台设备' : ''}>
        {searchBox}
        <Button disabled={!!addBlocked} aria-describedby={addBlocked?'vpn-limit':undefined} onClick={addClient}>
          <Plus/>添加设备
        </Button>
      </Header>
      {addBlocked && available.length>0 ? <p id="vpn-limit" className="hint">{addBlocked}</p> : null}
      {!entry.clients.length ? <Empty><EmptyHeader><EmptyMedia variant="icon"><KeyRound/></EmptyMedia>
        <EmptyTitle>此 VPN 网络还没有设备</EmptyTitle></EmptyHeader>
        {!available.length && <p className="hint" id="vpn-limit">{addBlocked}</p>}
      </Empty> :
        <div className="table-wrap features-table"><Table aria-label="VPN 设备" className="policy-list vpn-device-list">
          <TableHeader><TableRow><TableHead>设备名称</TableHead><TableHead>虚拟 IP</TableHead><TableHead>接入网关</TableHead><TableHead>设备路由</TableHead><TableHead>连接状态</TableHead><TableHead>接入权限</TableHead><TableHead>操作</TableHead></TableRow></TableHeader>
          <TableBody>{devices.map(c=>{
            const p=current(c)
            const state = clientState(entry,c)
            const routes=deviceRoutes(network.cidr,policy,entry,c)
            const atCapacity=!c.enabled && !!p && full(p)
            return <TableRow key={c.id} data-result={scope.focus===c.id || undefined}
              data-associated={focusedGateway && focusedGateway.id===c.portal_id || undefined} className={c.enabled?'':'muted-row'}>
              <TableCell data-label="设备名称" data-kind="title"><Button variant="ghost" className="row-label" onClick={()=>openClientEditor(c)}><strong>{c.name}</strong></Button></TableCell>
              <TableCell data-label="虚拟 IP" className="mono">{c.ip}</TableCell>
              <TableCell data-label="当前入口">{available.length>1 ?
                <PortalPicker client={c} label={'切换入口 '+c.name} change={id=>switchPortal(c,id)} choices={choices} loads={loads}/> :
                <span className="policy-object">{p && portalLabel(network,p)}{p && !p.enabled?' · 停用':''}</span>}</TableCell>
              <TableCell data-label="设备路由">{routes.length>1 ? <Collapsible className="policy-details">
                <CollapsibleTrigger render={<Button variant="link"/>} aria-label={c.name+' 的设备路由'}>{routes.length} 个网段<ChevronRight/></CollapsibleTrigger>
                <CollapsibleContent>{routes.map((cidr,i)=><div key={i} className="mono">{cidr}</div>)}</CollapsibleContent>
              </Collapsible> : routes[0] ? <span className="mono">{routes[0]}</span> : <span className="muted">自动生成</span>}</TableCell>
              <TableCell data-label="连接状态"><span className={'status '+(state==='online'?'green':state==='error'?'red':state==='connecting'?'blue':'muted')}>
                {state && <Circle aria-hidden className="dot"/>}{state ? stateName[state] : state===null ? '—' : scope.statsPending ? '正在读取…' : '暂无上报'}
              </span></TableCell>
              <TableCell data-label="接入权限" data-kind="toggle">
                <DeviceSwitch name={c.name} scope={scope} entry={entry} client={c} atCapacity={atCapacity} open={setAction}/>
              </TableCell>
              <TableCell data-label="操作" data-kind="actions">
                <DeviceActions scope={scope} entry={entry} client={c} portal={p} open={setAction}/>
              </TableCell>
            </TableRow>
          })}{emptyMatch}</TableBody>
        </Table></div>}
    </section>
    {action && <DeviceDialog scope={scope} action={action} close={()=>setAction(undefined)}/>}
  </>
}
