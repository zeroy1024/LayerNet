import {useState} from 'react'
import {addressError} from '@/lib/network-fields'
import {CircleAlert, ChevronRight, Circle, KeyRound, Pencil, Plus, Search, Trash2, X} from 'lucide-react'
import type {Portal, VpnClient, VpnNetwork} from '../policy'
import {vpnStates, deviceRoutes, portalLimit, portalLoads, splitRoutes, vpnAddressError,
  vpnBindings, vpnDeviceLimit, vpnNetworkLabel, vpnRoutesError, vpnUsage} from '@/lib/vpn'
import {allowedIpsHelp, NetworkEditor, NetworkStatus, VpnNetworks, portalLabel, type OpenVpnNetwork} from './vpn-networks'
import {VpnNodes} from './vpn-nodes'
import {VpnGateways} from './vpn-gateways'
import {VpnClients} from './vpn-clients'
import {Profile, profileUnavailable as unavailable, vpnStateName as stateName} from './vpn-profile'
import {Actions, Header, lookup, Publish, upsert, useQuickPublish, type Change, type Scope} from './publish'
import {
  Alert, AlertDescription, Button, Checkbox,
  Breadcrumb, BreadcrumbItem, BreadcrumbLink, BreadcrumbList, BreadcrumbPage, BreadcrumbSeparator,
  Empty, EmptyHeader, EmptyTitle, EmptyMedia, Field, FieldLabel, HelpLabel,
  FieldError, Input, Label, Switch, Table, TableHeader, TableHead, TableBody, TableRow,
  InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput, Collapsible, CollapsibleContent, CollapsibleTrigger,
  TableCell, Textarea, Select, SelectTrigger, SelectValue, SelectContent, SelectItem,
} from '@/components/ui'
import '../resources.css'

export function Vpn({scope,selected,networkId,section,openNetwork,openNode,openPortal,openGateways}: {
  scope:Scope;selected?:string;networkId?:string;section:string
  openNetwork:OpenVpnNetwork;openNode:(id:string)=>void;openPortal:(id:string)=>void;openGateways:(focus?:string)=>void
}) {
  const [editingNetwork,setEditingNetwork]=useState(false)
  const [networkAction,setNetworkAction]=useState<Change>()
  const quickNetwork=useQuickPublish(scope)
  if (!networkId && !selected) {
    if (section==='gateways')
      return <VpnGateways scope={scope} openNetwork={openNetwork} openNode={openNode} openPortal={openPortal}/>
    if (section==='clients')
      return <VpnClients scope={scope} openNetwork={openNetwork} openGateways={openGateways} openPortal={openPortal}/>
    return <VpnNetworks scope={scope} open={openNetwork}/>
  }
  const group=networkId && !selected ? scope.policy.vpn_networks?.find(n=>n.id===networkId) : undefined
  const direct=selected && !networkId ? scope.policy.vpn.find(p=>p.id===selected) : undefined
  const back=()=>openNetwork()
  const groups=scope.policy.vpn_networks??[]
  function changeNetwork(remove:boolean) {
    if (!group) return
    const next=remove?groups.filter(n=>n.id!==group.id):upsert(groups,{...group,enabled:!group.enabled})
    const change:Change={
      title:(remove?'删除':group.enabled?'停用':'启用')+' VPN 网络',
      description:group.name+' · '+group.cidr+' · '+group.clients.length+' 台设备。'+
        (remove?'将同时移除此网络内的设备并释放地址池，关联网关和其他网络保持不变。':
          group.enabled?'设备停止接入，地址和网关关联保留。':'已启用的设备将通过各自选择的网关接入。'),
      draft:{...scope.policy,vpn_networks:next},danger:remove,
    }
    if (remove) setNetworkAction(change)
    else void quickNetwork.run('vpn-net-'+group.id, change)
  }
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
        <NetworkStatus group={group}/>
        <span className="hint">地址池剩余 {vpnUsage(group).remaining} 个地址</span>
        <div className="ml-auto flex flex-wrap items-center gap-2">
          <Label className="status">
            <Switch checked={group.enabled} disabled={!!quickNetwork.busyId} aria-label={'网络开关 '+group.name} onCheckedChange={()=>changeNetwork(false)}/>
            {group.enabled?'启用':'停用'}
          </Label>
          <Button variant="secondary" onClick={()=>setEditingNetwork(true)}><Pencil/>编辑 VPN 网络</Button>
          <Button variant="ghost" className="remove" onClick={()=>changeNetwork(true)}><Trash2/>删除 VPN 网络</Button>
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
    {group && editingNetwork && <NetworkEditor scope={scope} initial={group} close={()=>setEditingNetwork(false)}/>}
    {networkAction && <Publish scope={scope} {...networkAction}
      onPublished={networkAction.danger?back:undefined} onClose={()=>setNetworkAction(undefined)}/>}
    {quickNetwork.fallback && <Publish scope={scope} {...quickNetwork.fallback} initialPreview={quickNetwork.fallback.preview}
      onClose={quickNetwork.clearFallback}/>}
  </>
}

function VpnDevices({scope,entry}:{scope:Scope;entry:Portal|VpnNetwork}) {
  const {network,policy}=scope
  const groups=policy.vpn_networks??[]
  const group='portal_ids' in entry ? entry : undefined
  const direct='node_id' in entry ? entry : undefined
  const portals=policy.vpn
  const clientState=vpnStates(scope)
  const bindings=vpnBindings(policy)
  const loads=portalLoads(bindings)
  const available=group ? portals.filter(p=>group.portal_ids.includes(p.id)) : []
  const choices=available.map(p=>({value:p.id,label:portalLabel(network,p)+(p.enabled?'':' · 停用')}))
  const current=(c:VpnClient)=>direct??available.find(p=>p.id===c.portal_id)
  const full=(p:Portal)=>(loads.get(p.id)??0)>=portalLimit
  const usage=group && vpnUsage(group)
  const preferred=available.find(p=>p.enabled && !full(p))??available.find(p=>!full(p))??available[0]
  const [client, setClient] = useState<VpnClient>()
  const editingLoads=client ? portalLoads(bindings,client.id) : loads
  const [routesText, setRoutesText] = useState('')
  const [profile, setProfile] = useState<VpnClient>()
  const [action, setAction] = useState<Change>()
  const quickPublish = useQuickPublish(scope)
  const [search,setSearch] = useState('')
  const query=search.trim().toLowerCase()
  const openClientEditor = (next: VpnClient) => {
    setRoutesText(next.allowed_ips?.join(', ') ?? '')
    setClient(next)
  }
  const saveClients=(clients:VpnClient[])=>'portal_ids' in entry
    ? {...policy,vpn_networks:upsert(groups,{...entry,clients})}
    : {...policy,vpn:upsert(portals,{...entry,clients})}
  const clientSummary=(c:VpnClient)=>{
    const p=current(c)
    const routes=group ? deviceRoutes(network.cidr,policy,group,c) : c.allowed_ips
    const previous=group?.clients.find(d=>d.id===c.id)?.portal_id
    const changed=previous && previous!==c.portal_id
    return [group && vpnNetworkLabel(group),c.name.trim(),c.ip,c.enabled?'启用':'停用',
      p && '入口 '+(changed?available.find(item=>item.id===previous)?.name+' → ':'')+portalLabel(network,p),
      'AllowedIPs '+(routes?.join('、')||'由 EasyTier 自动生成')].filter(Boolean).join(' · ')+
      (p && !p.enabled?'。所选入口已停用，启用后才能接入。':'')+
      (changed?'。切换会中断原连接。请等新旧网关都同步后，再重新下载并切换设备配置。':'')
  }
  function addClient() {
    if (group && (!preferred || !usage?.next)) return
    openClientEditor({id:crypto.randomUUID(),name:'',ip:usage?.next??'',enabled:!(direct ? full(direct) : preferred && full(preferred)),
      ...(group?{portal_id:preferred.id}:{})})
  }
  function switchPortal(c:VpnClient,id:string) {
    if (!group || id===c.portal_id || !available.some(p=>p.id===id && (!c.enabled || !full(p)))) return
    const updated={...c,portal_id:id}
    setAction({title:'切换接入网关',description:clientSummary(updated),draft:saveClients(upsert(group.clients,updated))})
  }
  function portalPicker(c:VpnClient,label:string,change:(id:string)=>void,capacity=loads,fieldId?:string) {
    return <Select items={choices} value={c.portal_id??null} onValueChange={id=>{if (id) change(id)}}>
      <SelectTrigger className="vpn-choice" aria-label={label} id={fieldId}
        aria-describedby={fieldId && fieldId+'-help'}><SelectValue placeholder="选择网关"/></SelectTrigger>
      <SelectContent>{available.map((p,i)=>{
        const blocked=c.enabled && p.id!==c.portal_id && (capacity.get(p.id)??0)>=portalLimit
        return <SelectItem key={p.id} value={p.id} disabled={blocked}>{choices[i].label}{blocked?' · 已满':''}</SelectItem>
      })}</SelectContent>
    </Select>
  }
  function updateClient(c:VpnClient, remove:boolean) {
    const clients = remove ? entry.clients.filter(x=>x.id!==c.id) : upsert(entry.clients,{...c,enabled:!c.enabled})
    const change: Change = {
      title: (remove ? '撤销并删除' : c.enabled ? '停用' : '启用') + ' VPN 设备',
      description:clientSummary(remove?c:{...c,enabled:!c.enabled})+(remove?'。删除后原配置将无法继续接入。':''),
      draft:saveClients(clients), danger:remove,
    }
    if (remove) setAction(change)
    else void quickPublish.run(c.id, change)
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
    <p className="py-6 text-center muted"><span role="status">未找到匹配项</span> <Button variant="link" onClick={()=>setSearch('')}>清空搜索</Button></p>
  </TableCell></TableRow>
  const nameError = client && entry.clients.some(c=>c.id!==client.id && c.name.toLowerCase()===client.name.trim().toLowerCase())
    ? (group?'同一 VPN 网络':'同一入口')+'内已有同名设备。' : ''
  const ipError = group && client ? vpnAddressError(group,client) : client?.ip && !entry.clients.some(c=>c.id===client.id && c.ip===client.ip)
    ? addressError(client.ip,network,policy) : ''
  const routesError = client && vpnRoutesError(network.cidr,policy,client.allowed_ips??[])
  const destination=client && current(client)
  const saved=client && entry.clients.find(c=>c.id===client.id)
  const gatewayChanged=saved && saved.portal_id!==client?.portal_id
  const profileChanged=saved && client && (saved.ip!==client.ip || (saved.allowed_ips??[]).join()!==(client.allowed_ips??[]).join())
  const limitError=client && (!destination?'请选择已关联的接入网关。':
    client.enabled && (editingLoads.get(destination.id)??0)>=portalLimit ? '此网关已有 64 台启用设备，请更换网关或停用设备。':'')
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
            const reason = unavailable(scope,p,c,group)
            const routes=group ? deviceRoutes(network.cidr,policy,group,c) : c.allowed_ips??[]
            const atCapacity=!c.enabled && !!p && full(p)
            return <TableRow key={c.id} data-result={scope.focus===c.id || undefined} className={c.enabled?'':'muted-row'}>
              <TableCell data-label="设备名称" data-kind="title"><Button variant="ghost" className="row-label" onClick={()=>openClientEditor(c)}><strong>{c.name}</strong></Button></TableCell>
              <TableCell data-label="虚拟 IP" className="mono">{c.ip}</TableCell>
              {group && <TableCell data-label="当前入口">{available.length>1 ? portalPicker(c,'切换入口 '+c.name,id=>switchPortal(c,id)) :
                <span className="policy-object">{p && portalLabel(network,p)}{p && !p.enabled?' · 停用':''}</span>}</TableCell>}
              <TableCell data-label="设备路由">{routes.length>1 ? <Collapsible className="policy-details">
                <CollapsibleTrigger render={<Button variant="link"/>} aria-label={c.name+' 的设备路由'}>{routes.length} 个网段<ChevronRight/></CollapsibleTrigger>
                <CollapsibleContent>{routes.map((cidr,i)=><div key={i} className="mono">{cidr}</div>)}</CollapsibleContent>
              </Collapsible> : routes[0] ? <span className="mono">{routes[0]}</span> : <span className="muted">自动生成</span>}</TableCell>
              <TableCell data-label="连接状态"><span className={'status '+(state==='online'?'green':state==='error'?'red':state==='connecting'?'blue':'muted')}>
                {state && <Circle aria-hidden className="dot"/>}{state ? stateName[state] : state===null ? '—' : scope.statsPending ? '正在读取…' : '暂无上报'}
              </span></TableCell>
              <TableCell data-label="接入权限"><Label className="status"><Switch aria-label={c.name} disabled={atCapacity || quickPublish.busyId===c.id} checked={c.enabled} onCheckedChange={()=>updateClient(c,false)} />{c.enabled ? "启用" : "停用"}</Label>
                {atCapacity && <small className="micro">入口已满</small>}</TableCell>
              <TableCell data-label="操作" data-kind="actions"><Actions name={c.name} edit={()=>openClientEditor(c)} remove={()=>updateClient(c,true)}>
                <Button variant="link" disabled={!!reason || !!scope.unavailable} aria-describedby={reason?'vpn-disabled-'+c.id:undefined}
                  onClick={()=>setProfile(c)}>配置文件</Button>
              </Actions>
                {reason && <small id={'vpn-disabled-'+c.id} className="micro">{reason}</small>}
              </TableCell>
            </TableRow>
          })}{emptyMatch}</TableBody>
        </Table></div>}
    </section>
    {action && <Publish scope={scope} {...action} onClose={()=>setAction(undefined)}/>}
    {quickPublish.fallback && <Publish scope={scope} {...quickPublish.fallback} initialPreview={quickPublish.fallback.preview}
      onClose={quickPublish.clearFallback}/>}
    {client && <Publish scope={scope} fast={!gatewayChanged}
      title={saved ? '编辑设备' : '添加设备'}
      description={clientSummary(client)} disabled={!!(nameError || ipError || routesError || limitError)}
      draft={saveClients(upsert(entry.clients,{...client,name:client.name.trim()}))} onClose={()=>setClient(undefined)}>
      <Field data-invalid={!!nameError}>
        <FieldLabel htmlFor="vpn-name">设备名称</FieldLabel>
        <Input id="vpn-name" value={client.name} maxLength={48} pattern=".*\S.*" required
          aria-invalid={!!nameError} aria-describedby={nameError?'vpn-name-error':undefined}
          placeholder="例如 phone-01" onChange={e=>setClient({...client,name:e.target.value})}/>
        {nameError && <FieldError id="vpn-name-error">{nameError}</FieldError>}
      </Field>
      {group && <Field>
        <HelpLabel htmlFor="vpn-portal" label="接入网关" descriptionId="vpn-portal-help"
          help={'每个网关合计最多启用 '+portalLimit+' 台设备。'}/>
        {portalPicker(client,'接入网关',portal_id=>setClient({...client,portal_id}),editingLoads,'vpn-portal')}
        {gatewayChanged && <p className="notice" role="status">切换将中断原连接。新旧网关都同步后，请重新下载并导入配置。</p>}
      </Field>}
      {limitError && <p className="notice" role="alert">{limitError}</p>}
      {!client.enabled && destination && (editingLoads.get(destination.id)??0)>=portalLimit &&
        <p className="notice">此网关已满。设备可以保存为停用状态。</p>}
      {destination && !destination.enabled && <p className="notice">当前网关已停用，设备暂时无法接入。</p>}
      <Field data-invalid={!!ipError}>
        <HelpLabel htmlFor="vpn-ip" label="虚拟 IPv4" descriptionId="vpn-ip-help"
          help={'选择 '+(group?.cidr??network.cidr)+' 中尚未分配的地址。'}/>
        <Input id="vpn-ip" required value={client.ip} aria-invalid={!!ipError} aria-describedby={ipError?'vpn-ip-help vpn-ip-error':'vpn-ip-help'}
          onChange={e=>setClient({...client,ip:e.target.value.trim()})}/>
        {ipError && <FieldError id="vpn-ip-error">{ipError}</FieldError>}</Field>
      <Field data-invalid={!!routesError}>
        <HelpLabel htmlFor="vpn-routes" label="设备路由（AllowedIPs）" descriptionId="vpn-routes-help"
          help={allowedIpsHelp+(group?'留空继承 VPN 网络默认路由。':'留空由 EasyTier 自动生成。')}/>
        <Textarea id="vpn-routes" placeholder={group?'留空继承 VPN 网络默认路由':network.cidr} value={routesText}
          aria-invalid={!!routesError} aria-describedby={routesError?'vpn-routes-help vpn-routes-error':'vpn-routes-help'}
          onChange={e=>{
            setRoutesText(e.target.value)
            setClient({...client,allowed_ips:splitRoutes(e.target.value)})
          }}/>
        {routesError && <FieldError id="vpn-routes-error">{routesError}</FieldError>}</Field>
      {profileChanged && !gatewayChanged && !routesError && !ipError &&
        <p className="notice" role="status">修改地址或路由后，请重新下载并导入设备配置。</p>}
      <Label><Checkbox checked={client.enabled} onCheckedChange={enabled=>setClient({...client,enabled})}/>启用</Label>
    </Publish>}
    {profile && <Profile scope={scope} client={profile} close={()=>setProfile(undefined)}/>}
  </>
}
