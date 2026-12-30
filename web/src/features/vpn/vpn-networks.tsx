import {EnableSwitch} from '@/components/confirm-action'
import {useId, useRef, useState} from 'react'
import {ChevronRight, LockKeyhole, Network, Plus, Search, X} from 'lucide-react'
import type {Portal,VpnNetwork} from '@/policy'
import {deviceRoutes, portalLimit, portalLoads, vpnBindings, splitRoutes, vpnCidrError, vpnNetworkLimit, vpnRoutesError, vpnStates, vpnUsage} from '@/lib/vpn'
import {addressCapacity, networkHints} from '@/lib/network-fields'
import {
  Button, Checkbox, Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle,
  Badge, Combobox, ComboboxContent, ComboboxEmpty, ComboboxInput, ComboboxItem, ComboboxList, ComboboxTrigger,
  Field, FieldError, FieldLabel, HelpLabel, HelpTip, Input, InputGroup, Tooltip, TooltipContent, TooltipTrigger,
  InputGroupAddon, InputGroupButton, InputGroupInput, Label, Table, TableBody, TableCell,
  TableHead, TableHeader, TableRow, Textarea,
} from '@/components/ui'
import type {Scope} from '@/components/policy-scope'
import {lookup, upsert} from '@/lib/policy/resources'
import {Header} from '@/components/feature-header'
import {Actions} from '@/components/table-action'
import {Publish, type Change} from '@/components/publish'

export function portalLabel(network:Scope['network'],portal:Portal) {
  const node=lookup(network,portal.node_id)
  return portal.name===node ? node : portal.name+' · '+node
}

export const allowedIpsHelp='支持主网、VPN 网段、已启用的代理网段及其子网，用逗号或换行分隔。'

function GatewaySelection({scope,group,change,openGateways}:{
  scope:Scope; group:VpnNetwork; change:(ids:string[])=>void; openGateways:()=>void
}) {
  const {network,policy}=scope
  const id=useId()
  const trigger=useRef<HTMLButtonElement>(null)
  const loads=portalLoads(vpnBindings(policy))
  const assigned=new Map<string,number>()
  for (const c of group.clients) {
    assigned.set(c.portal_id,(assigned.get(c.portal_id)??0)+1)
  }
  const options=policy.vpn.map(p=>{
    const label=portalLabel(network,p)
    const count=assigned.get(p.id)??0
    const used=loads.get(p.id)??0
    const locked=count ? '本网络有 '+count+' 台设备使用此网关，需先转移或移除设备。' : ''
    const address='UDP '+p.listen_port+' · '+(p.endpoint || '未配置外部地址')
    return {
      id:p.id, label, locked, used, enabled:p.enabled,
      details:[label,address,locked].filter(Boolean).join('\n'),
      search:[label,address,network.nodes.find(n=>n.id===p.node_id)?.ip].join(' ').toLowerCase(),
    }
  })
  const byId=new Map(options.map(p=>[p.id,p]))
  const selected=group.portal_ids.map(key=>byId.get(key)).filter(p=>p!==undefined)
  const visible=selected.slice(0,2)
  function update(ids:string[]) {
    if (selected.some(p=>p.locked && !ids.includes(p.id))) return
    change(ids)
  }

  return <Field>
    <HelpLabel htmlFor={id} label="关联接入网关" descriptionId={id+'-help'}
      help="可多选，也可先留空。每台设备只使用一个网关。容量统计该网关在所有 VPN 网络中的已启用设备，含离线设备。"/>
    {!options.length ? <div className="split-line wrap">
      <span className="hint">暂无网关，可先保存网络。</span>
      <Button type="button" id={id} variant="link" aria-label="前往接入网关创建" aria-describedby={id+'-help'}
        onClick={()=>openGateways()}>前往接入网关创建<ChevronRight/></Button>
    </div> : <Combobox<string,true> multiple items={options.map(p=>p.id)}
      value={group.portal_ids} onValueChange={update}
      itemToStringLabel={key=>byId.get(key)?.label??key}
      filter={(key,query)=>!!byId.get(key)?.search.includes(query.trim().toLowerCase())}>
      <div className="tag-select vpn-gateway-select">
        <ComboboxTrigger id={id} ref={trigger} render={<Button type="button" variant="outline"/>}
          aria-label="关联接入网关" aria-describedby={id+'-help '+id+'-selected'}>
          <span className="sr-only" id={id+'-selected'}>
            {selected.length?'已选 '+selected.length+' 个网关，'+selected.map(p=>p.label).join('、'):'未选择网关'}
          </span>
        </ComboboxTrigger>
        <div className="tag-select-values">
          {!selected.length && <span className="muted">选择接入网关</span>}
          {visible.map(p=><Badge key={p.id} variant="outline">
            <span className="truncate" aria-hidden>{p.label}</span>
            {p.locked ? <HelpTip icon={LockKeyhole} label={p.label+' 已锁定'}>{p.details}</HelpTip> :
              <Button type="button" variant="ghost" size="icon-xs" aria-label={'移除网关 '+p.label}
              onClick={()=>{
                update(group.portal_ids.filter(key=>key!==p.id))
                trigger.current?.focus({preventScroll:true})
              }}><X/></Button>}
          </Badge>)}
          {selected.length>visible.length && <Badge variant="outline" className="vpn-gateway-more">
            +{selected.length-visible.length}
          </Badge>}
        </div>
      </div>
      <ComboboxContent className="vpn-gateway-options">
        <ComboboxInput aria-label="搜索接入网关" placeholder="搜索网关、节点、地址或端口" showTrigger={false}/>
        <ComboboxEmpty>没有匹配的网关</ComboboxEmpty>
        <ComboboxList>{(key:string)=>{
          const p=byId.get(key)!
          return <ComboboxItem key={key} value={key} disabled={!!p.locked} aria-label={p.label} aria-description={p.details}>
            <Tooltip>
              <TooltipTrigger render={<span/>} className="vpn-gateway-option">
                <span className="truncate">{p.label}</span>
                {!p.enabled && <small className="notice">已停用</small>}
                <small className={p.used>=portalLimit?'notice':'sub'}>{p.used} / {portalLimit}</small>
                {p.locked && <LockKeyhole aria-hidden/>}
              </TooltipTrigger>
              <TooltipContent>{p.details}</TooltipContent>
            </Tooltip>
          </ComboboxItem>
        }}</ComboboxList>
      </ComboboxContent>
    </Combobox>}
  </Field>
}

function NetworkEditor({scope,initial,close,openGateways}:{
  scope:Scope;initial:VpnNetwork;close:()=>void;openGateways:()=>void
}) {
  const {policy,network}=scope
  const id=useId()
  const [edit,setEdit]=useState(initial)
  const [routes,setRoutes]=useState(initial.allowed_ips?.join(', ')??'')
  const existing=policy.vpn_networks?.some(n=>n.id===initial.id)
  const added=edit.portal_ids.filter(key=>!initial.portal_ids.includes(key))
  const removed=initial.portal_ids.filter(key=>!edit.portal_ids.includes(key))
  // Toggling a gateway off and back on must restore the original draft, including its order.
  const portal_ids=[...initial.portal_ids.filter(key=>!removed.includes(key)),...added]
  const value={...edit,name:edit.name.trim(),allowed_ips:splitRoutes(routes),portal_ids}
  const labels=(ids:string[])=>policy.vpn.filter(p=>ids.includes(p.id)).map(p=>portalLabel(network,p)).join('、')
  const detaching=removed.length>0
  const inUse=initial.clients.some(c=>removed.includes(c.portal_id))
  const draft={...policy,vpn_networks:upsert(policy.vpn_networks??[],value)}
  const conflict=value.cidr && vpnCidrError(network.cidr,policy,value)
  const error=!value.cidr || conflict ? '' : vpnRoutesError(network.cidr,draft,value.allowed_ips)
  const affected=existing && value.cidr && !conflict && !error && value.clients.some(client=>
    initial.cidr!==value.cidr || deviceRoutes(network.cidr,policy,initial,client).join()!==deviceRoutes(network.cidr,draft,value,client).join())
  const warning=affected ? '变更后，请为受影响的设备重新下载并导入配置。' : ''
  const unchangedRoutes=value.cidr===initial.cidr && value.allowed_ips.join()===(initial.allowed_ips??[]).join()
  return <Publish scope={scope} title={existing?'编辑 VPN 网络':'新建 VPN 网络'}
    subject={value.name} danger={detaching} confirmLabel={detaching?'保存并解除关联':undefined}
    description={detaching?'仅解除当前网络的关联。共享网关和其他网络的配置保持不变。':''} facts={[
      ['地址池',value.cidr,existing ? initial.cidr : undefined],
      ['接入状态',value.enabled?'启用':'停用'],
      ['新增关联',labels(added) || undefined],
      ['解除关联',labels(removed) || undefined],
      ['默认路由',value.allowed_ips.length?'指定':'自动'],
      ['AllowedIPs',deviceRoutes(network.cidr,draft,value).join('、')],
    ]} reviewDetails={warning && <p className="notice">{warning}</p>} draft={draft} onClose={close}
    direct={!affected && (!value.enabled || (!!existing && unchangedRoutes))}
    disabled={!value.name || !value.cidr || !!conflict || !!error || inUse}>
    <Field><FieldLabel><span>VPN 网络名称</span>
      <Input value={edit.name} required maxLength={48} placeholder="例如 移动办公"
        onChange={e=>setEdit({...edit,name:e.target.value})}/></FieldLabel></Field>
    <Field data-invalid={!!conflict}>
      <div className="split-line">
        <HelpLabel htmlFor={id+'-cidr'} label="VPN 网段" descriptionId={id+'-range'}
          help={networkHints.subnet+'不能与主网、其他 VPN 或已启用的代理网段重叠。'}/>
        {value.cidr && !conflict && <small className="subtle" id={id+'-capacity'} role="status">{addressCapacity(value.cidr)} 个可用地址</small>}
      </div>
      <Input id={id+'-cidr'} required value={edit.cidr} placeholder="例如 10.90.0.0/24" spellCheck={false}
        aria-invalid={!!conflict} aria-describedby={id+'-range'+(conflict?' '+id+'-error':value.cidr?' '+id+'-capacity':'')}
        onChange={e=>setEdit({...edit,cidr:e.target.value.trim()})}/>
      {conflict && <FieldError id={id+'-error'}>{conflict}</FieldError>}
    </Field>
    <GatewaySelection scope={scope} group={edit} change={ids=>setEdit({...edit,portal_ids:ids})} openGateways={openGateways}/>
    <Field data-invalid={!!error}>
      <HelpLabel htmlFor={id+'-allowed'} label="默认设备路由（AllowedIPs）" descriptionId={id+'-scope'}
        help={allowedIpsHelp+'留空时包含主网、此 VPN 网段及已启用的代理路由。'}/>
      <Textarea id={id+'-allowed'} rows={3} value={routes} placeholder="留空自动生成" aria-invalid={!!error}
        aria-describedby={id+'-scope'+(error?' '+id+'-routes-error':'')} onChange={e=>setRoutes(e.target.value)}/>
      {error && <FieldError id={id+'-routes-error'}>{error}</FieldError>}
    </Field>
    {!existing && <Label><Checkbox checked={edit.enabled} onCheckedChange={enabled=>setEdit({...edit,enabled})}/>启用 VPN 网络</Label>}
    {warning && <p className="notice" role="status">{warning}</p>}
  </Publish>
}

export type OpenVpnNetwork = (id?:string,focus?:string)=>void

function NetworkSwitch({group,disabled,toggle}:{group:VpnNetwork;disabled:boolean;toggle:()=>void}) {
  return <EnableSwitch name={'网络开关 '+group.name} enabled={group.enabled} disabled={disabled} onChange={toggle}>
    {group.enabled && !group.portal_ids.length ? <span className="notice">待关联网关</span> : undefined}
  </EnableSwitch>
}

export function VpnNetworks({scope,open,openGateways}:{scope:Scope;open:OpenVpnNetwork;openGateways:()=>void}) {
  const {policy,network}=scope
  const groups=policy.vpn_networks??[]
  const [editing,edit]=useState<VpnNetwork>()
  const [action,setAction]=useState<Change>()
  function change(group:VpnNetwork, kind:'toggle'|'delete') {
    const remove=kind==='delete'
    const next=remove?groups.filter(n=>n.id!==group.id):upsert(groups,{...group,enabled:!group.enabled})
    const description=remove ? '将移除此网络内的设备并释放地址池，关联网关和其他网络保持不变。' :
      group.enabled ? '设备停止接入，地址和网关关联保留。' :
      group.portal_ids.length ? '已启用的设备将通过各自选择的网关接入。' : '启用后仍需关联接入网关，设备才能接入。'
    setAction({
      title:(remove?'删除':group.enabled?'停用':'启用')+' VPN 网络',
      subject:group.name, description,
      facts:[['地址池',group.cidr],['关联设备',group.clients.length+' 台'],['接入网关',group.portal_ids.length+' 个']],
      draft:{...policy,vpn_networks:next},danger:remove,stop:!remove && group.enabled,
    })
  }
  const state=vpnStates(scope)
  const [search,setSearch]=useState('')
  const query=search.trim().toLowerCase()
  const portals=new Map(policy.vpn.map(p=>[p.id,portalLabel(network,p)]))
  const rows=groups.filter(g=>!query || [g.name,g.cidr,...g.portal_ids.map(id=>portals.get(id)),
    ...g.clients.flatMap(c=>[c.name,c.ip])].some(v=>v?.toLowerCase().includes(query)))
  return <section className="block-section vpn-section">
    <Header title="VPN 网络" count={groups.length}
      help="每个 VPN 网络使用独立地址池，可关联多个接入网关。"
      note={groups.length>0 && query?'匹配 '+rows.length+' / '+groups.length:''}>
      {!!groups.length && <InputGroup className="resource-search">
        <InputGroupAddon align="inline-start"><Search aria-hidden/></InputGroupAddon>
        <InputGroupInput aria-label="搜索 VPN 网络" placeholder="网络、网段、网关或设备" value={search} onChange={e=>setSearch(e.target.value)}/>
        {search && <InputGroupAddon align="inline-end"><InputGroupButton size="icon-sm" aria-label="清空网络搜索" onClick={()=>setSearch('')}><X/></InputGroupButton></InputGroupAddon>}
      </InputGroup>}
      <Button disabled={!!scope.unavailable || groups.length>=vpnNetworkLimit}
        onClick={()=>edit({id:crypto.randomUUID(),name:'',cidr:'',enabled:true,portal_ids:[],clients:[]})}>
        <Plus/>新建 VPN 网络
      </Button>
    </Header>
    {!groups.length ? <Empty><EmptyHeader><EmptyMedia variant="icon"><Network/></EmptyMedia>
        <EmptyTitle>还没有 VPN 网络</EmptyTitle>
        <EmptyDescription>新建网络时可同时选择接入网关，再进入网络添加设备。</EmptyDescription>
      </EmptyHeader></Empty> :
      !rows.length ? <p className="hint">没有匹配的 VPN 网络。</p> :
      <div className="table-wrap features-table">
        <Table aria-label="VPN 网络" className="policy-list">
          <TableHeader><TableRow>{['网络名称','地址池','接入网关','在线设备 / 总数','状态','操作'].map(h=><TableHead key={h}>{h}</TableHead>)}</TableRow></TableHeader>
          <TableBody>{rows.map(group=>{
            const usage=vpnUsage(group)
            const states=group.clients.map(c=>state(group,c)).filter(s=>s!==null)
            const unknown=states.filter(s=>!s || s==='unknown').length
            const online=states.filter(s=>s==='online').length
            return <TableRow key={group.id} className={group.enabled?'':'muted-row'}>
              <TableCell data-kind="title" data-label="网络名称">
                <Button variant="ghost" className="row-label" onClick={()=>open(group.id)}>
                  <strong className="resource-name">{group.name}</strong><ChevronRight className="muted"/>
                </Button>
              </TableCell>
              <TableCell data-label="地址池"><span className="mono">{group.cidr}</span>
                <small className="micro">已用 {usage.used} / {usage.total}</small></TableCell>
              <TableCell data-label="接入网关">{group.portal_ids.length} 个</TableCell>
              <TableCell data-label="在线设备 / 总数">
                {unknown>0 && unknown===states.length?'—':online} / {group.clients.length}
                {unknown>0 && <small className="micro">{scope.statsPending?'正在读取…':unknown+' 台状态未知'}</small>}
              </TableCell>
              <TableCell data-label="状态" data-kind="toggle">
                <NetworkSwitch group={group} disabled={!!scope.unavailable} toggle={()=>change(group,'toggle')}/>
              </TableCell>
              <TableCell data-kind="actions" data-label="操作">
                <Actions name={'VPN 网络 '+group.name} disabled={!!scope.unavailable}
                  edit={()=>edit(group)} remove={()=>change(group,'delete')}/>
              </TableCell>
            </TableRow>
          })}</TableBody>
        </Table>
      </div>}
    {editing && <NetworkEditor scope={scope} initial={editing} openGateways={openGateways} close={()=>edit(undefined)}/>}
    {action && <Publish scope={scope} {...action} onClose={()=>setAction(undefined)}/>}
    {groups.length>=vpnNetworkLimit && <p className="notice">每个主网最多创建 {vpnNetworkLimit} 个 VPN 网络。</p>}
  </section>
}
