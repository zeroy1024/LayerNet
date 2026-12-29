import {TableAction} from '@/components/table-action'
import {useState} from 'react'
import {CircleAlert, ChevronRight, Circle, KeyRound, Pencil, Plus, Search, Trash2, X} from 'lucide-react'
import type {Portal, VpnClient, VpnNetwork} from '../policy'
import {deviceRoutes, portalLimit, portalLoads, vpnBindings, vpnDeviceLimit, vpnStates, vpnUsage} from '@/lib/vpn'
import {NetworkEditor, NetworkSwitch, VpnNetworks, portalLabel, type OpenVpnNetwork} from './vpn-networks'
import {DeviceActions, DeviceDialog, DeviceSwitch, gatewayChoices, PortalPicker, type DeviceAction} from './vpn-device'
import {VpnNodes} from './vpn-nodes'
import {VpnGateways} from './vpn-gateways'
import {VpnClients} from './vpn-clients'
import {vpnStateName as stateName} from './vpn-profile'
import {Header, lookup, Publish, upsert, type Change, type Scope} from './publish'
import {
  Alert, AlertDescription, Button,
  Breadcrumb, BreadcrumbItem, BreadcrumbLink, BreadcrumbList, BreadcrumbPage, BreadcrumbSeparator,
  Empty, EmptyHeader, EmptyTitle, EmptyMedia, Table, TableHeader, TableHead, TableBody, TableRow,
  InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput, Collapsible, CollapsibleContent, CollapsibleTrigger,
  TableCell,
} from '@/components/ui'
import '../resources.css'

export function Vpn({scope,selected,networkId,section,openNetwork,openNode,openPortal,openGateways}: {
  scope:Scope;selected?:string;networkId?:string;section:string
  openNetwork:OpenVpnNetwork;openNode:(id:string)=>void;openPortal:(id:string)=>void;openGateways:(focus?:string)=>void
}) {
  const [editingNetwork,setEditingNetwork]=useState<VpnNetwork>()
  const [networkAction,setNetworkAction]=useState<Change>()
  const back=()=>openNetwork()
  function changeNetwork(group:VpnNetwork, action:'toggle'|'delete') {
    const groups=scope.policy.vpn_networks??[]
    const remove=action==='delete'
    const next=remove?groups.filter(n=>n.id!==group.id):upsert(groups,{...group,enabled:!group.enabled})
    const description=remove ? '将移除此网络内的设备并释放地址池，关联网关和其他网络保持不变。' :
      group.enabled ? '设备停止接入，地址和网关关联保留。' :
      group.portal_ids.length ? '已启用的设备将通过各自选择的网关接入。' : '启用后仍需关联接入网关，设备才能接入。'
    setNetworkAction({
      title:(remove?'删除':group.enabled?'停用':'启用')+' VPN 网络',
      subject:group.name, description,
      facts:[['地址池',group.cidr],['关联设备',group.clients.length+' 台'],['接入网关',group.portal_ids.length+' 个']],
      draft:{...scope.policy,vpn_networks:next},danger:remove,stop:!remove && group.enabled,
    })
  }
  const networkDialogs=<>
    {editingNetwork && <NetworkEditor scope={scope} initial={editingNetwork} close={()=>setEditingNetwork(undefined)}/>}
    {networkAction && <Publish scope={scope} {...networkAction}
      onPublished={networkId && networkAction.danger ? back : undefined} onClose={()=>setNetworkAction(undefined)}/>}
  </>
  if (!networkId && !selected) {
    if (section==='gateways')
      return <VpnGateways scope={scope} openNetwork={openNetwork} openNode={openNode} openPortal={openPortal}/>
    if (section==='clients')
      return <VpnClients scope={scope} openNetwork={openNetwork} openGateways={openGateways} openPortal={openPortal}/>
    return <>
      <VpnNetworks scope={scope} open={openNetwork} edit={setEditingNetwork} change={changeNetwork}/>
      {networkDialogs}
    </>
  }
  const group=networkId && !selected ? scope.policy.vpn_networks?.find(n=>n.id===networkId) : undefined
  const direct=selected && !networkId ? scope.policy.vpn.find(p=>p.id===selected) : undefined
  return <>
    <div className="vpn-trail">
      <Breadcrumb aria-label="VPN 层级">
        <BreadcrumbList>
          <BreadcrumbItem><BreadcrumbLink render={<Button variant="link" aria-label="返回 VPN 网络" onClick={back}/>}>VPN 网络</BreadcrumbLink></BreadcrumbItem>
          <BreadcrumbSeparator/>
          <BreadcrumbItem><BreadcrumbPage>{group?.name??direct?.name??(networkId?'网络不可用':'入口不可用')}</BreadcrumbPage></BreadcrumbItem>
        </BreadcrumbList>
      </Breadcrumb>
      {group && <>
        <span className="mono">{group.cidr}</span>
        <span className="hint">地址池剩余 {vpnUsage(group).remaining} 个地址</span>
        <div className="ml-auto flex flex-wrap items-center gap-2">
          <NetworkSwitch group={group} disabled={!!scope.unavailable} toggle={()=>changeNetwork(group,'toggle')}/>
          <Button variant="secondary" disabled={!!scope.unavailable} onClick={()=>setEditingNetwork(group)}><Pencil/>编辑 VPN 网络</Button>
          <Button variant="destructive" disabled={!!scope.unavailable} onClick={()=>changeNetwork(group,'delete')}><Trash2/>删除 VPN 网络</Button>
        </div>
      </>}
      {direct && <Button variant="link" onClick={()=>openNode(direct.node_id)}>节点详情<ChevronRight/></Button>}
    </div>
    {group ? <div className="grid gap-6">
      <div className="network-runtime-strip">
        <span className="hint">
          默认设备路由（AllowedIPs）：<strong className="mono">{deviceRoutes(scope.network.cidr, scope.policy, group).join('、')}</strong>
          {group.allowed_ips?.length ? '（指定）' : '（自动）'}
        </span>
      </div>
      <VpnDevices scope={scope} entry={group}/>
      <VpnNodes scope={scope} group={group} openGateways={openGateways}/>
    </div> : direct ? <VpnDevices scope={scope} entry={direct}/> : <Alert variant="destructive">
      <CircleAlert/><AlertDescription>{networkId?'当前主网中找不到这个 VPN 网络，请返回列表重新选择。':'当前网络中找不到这个入口，请返回接入网关列表重新选择。'}</AlertDescription>
    </Alert>}
    {networkDialogs}
  </>
}

function VpnDevices({scope,entry}:{scope:Scope;entry:Portal|VpnNetwork}) {
  const {network,policy}=scope
  const group='portal_ids' in entry ? entry : undefined
  const direct='node_id' in entry ? entry : undefined
  const portals=policy.vpn
  const clientState=vpnStates(scope)
  const loads=portalLoads(vpnBindings(policy))
  const available=group ? portals.filter(p=>group.portal_ids.includes(p.id)) : []
  const choices=gatewayChoices(network,available)
  const current=(c:VpnClient)=>direct??available.find(p=>p.id===c.portal_id)
  const full=(p:Portal)=>(loads.get(p.id)??0)>=portalLimit
  const usage=group && vpnUsage(group)
  const preferred=available.find(p=>p.enabled && !full(p))??available.find(p=>!full(p))??available[0]
  const [action,setAction]=useState<DeviceAction>()
  const [search,setSearch]=useState('')
  const query=search.trim().toLowerCase()
  const openClientEditor=(client:VpnClient)=>setAction({kind:'edit',entry,client})
  function addClient() {
    if (group && (!preferred || !usage?.next)) return
    openClientEditor({id:crypto.randomUUID(),name:'',ip:usage?.next??'',enabled:!(direct ? full(direct) : preferred && full(preferred)),
      ...(group?{portal_id:preferred.id}:{})})
  }
  function switchPortal(c:VpnClient,id:string) {
    if (!group || id===c.portal_id || !available.some(p=>p.id===id && (!c.enabled || !full(p)))) return
    setAction({kind:'switch',entry,client:{...c,portal_id:id}})
  }
  const devices = entry.clients.filter(c=>!query || [
    c.name,c.ip,current(c)?.name,...(group ? deviceRoutes(network.cidr,policy,group,c) : c.allowed_ips??[]),
  ].join(' ').toLowerCase().includes(query))
  const total = entry.clients.length
  const searchBox = total>0 && <InputGroup className="resource-search">
    <InputGroupAddon align="inline-start"><Search aria-hidden/></InputGroupAddon>
    <InputGroupInput aria-label="搜索接入设备" value={search} onChange={e=>setSearch(e.target.value)}
      placeholder="设备名称、IP 或路由"/>
    {search && <InputGroupAddon align="inline-end"><InputGroupButton
      size="icon-sm" aria-label="清除搜索" onClick={()=>setSearch('')}><X/></InputGroupButton></InputGroupAddon>}
  </InputGroup>
  const emptyMatch = !devices.length && <TableRow><TableCell colSpan={direct?6:7}>
    <p className="py-6 text-center muted"><span role="status">未找到匹配项</span> <TableAction action="clearSearch" onClick={()=>setSearch('')}/></p>
  </TableCell></TableRow>
  const addBlocked=group ? !available.length?'请先关联接入网关。':
    !usage?.next?'地址池已满，停用的设备仍占用地址。':group.clients.length>=vpnDeviceLimit?'每个 VPN 网络最多 512 台设备。':'' :
    direct && direct.clients.length>=portalLimit?'每个网关最多 64 台直连设备。':''
  return <>
    <section className="block-section vpn-section">
      <Header title="接入设备" count={entry.clients.length}
        help={(group?'新设备预填可用的固定 IP，切换网关时保留地址。':'直连设备与节点共用主网地址池。需要切换网关时，请在 VPN 网络中添加设备。')+'设备路由决定哪些流量进入 VPN，访问权限由防火墙控制。'}
        note={query ? '匹配 '+devices.length+' / '+total : direct ? lookup(network,direct.node_id)+' · UDP '+direct.listen_port+' · 主网直属设备' : ''}>
        {searchBox}
        <Button disabled={!!addBlocked} aria-describedby={addBlocked?'vpn-limit':undefined} onClick={addClient}>
          <Plus/>添加设备
        </Button>
      </Header>
      {addBlocked && (available.length>0 || direct) ? <p id="vpn-limit" className="hint">{addBlocked}</p> : null}
      {!entry.clients.length ? <Empty><EmptyHeader><EmptyMedia variant="icon"><KeyRound/></EmptyMedia>
        <EmptyTitle>{group?'此 VPN 网络还没有设备':'此入口还没有直属设备'}</EmptyTitle></EmptyHeader>
        {group && !available.length && <p className="hint" id="vpn-limit">请先关联至少一个接入网关。</p>}
      </Empty> :
        <div className="table-wrap features-table"><Table aria-label="VPN 设备" className="policy-list vpn-device-list">
          <TableHeader><TableRow><TableHead>设备名称</TableHead><TableHead>虚拟 IP</TableHead>{group && <TableHead>接入网关</TableHead>}<TableHead>设备路由</TableHead><TableHead>连接状态</TableHead><TableHead>接入权限</TableHead><TableHead>操作</TableHead></TableRow></TableHeader>
          <TableBody>{devices.map(c=>{
            const p=current(c)
            const state = clientState(entry,c)
            const routes=group ? deviceRoutes(network.cidr,policy,group,c) : c.allowed_ips??[]
            const atCapacity=!c.enabled && !!p && full(p)
            return <TableRow key={c.id} data-result={scope.focus===c.id || undefined} className={c.enabled?'':'muted-row'}>
              <TableCell data-label="设备名称" data-kind="title"><Button variant="ghost" className="row-label" onClick={()=>openClientEditor(c)}><strong>{c.name}</strong></Button></TableCell>
              <TableCell data-label="虚拟 IP" className="mono">{c.ip}</TableCell>
              {group && <TableCell data-label="当前入口">{available.length>1 ?
                <PortalPicker client={c} label={'切换入口 '+c.name} change={id=>switchPortal(c,id)} choices={choices} loads={loads}/> :
                <span className="policy-object">{p && portalLabel(network,p)}{p && !p.enabled?' · 停用':''}</span>}</TableCell>}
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
