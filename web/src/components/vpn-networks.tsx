import {EnableSwitch} from './confirm-action'
import {useId, useState} from 'react'
import {ChevronRight, Network, Plus, Search, X} from 'lucide-react'
import type {Portal,VpnNetwork} from '../policy'
import {deviceRoutes, splitRoutes, vpnCidrError, vpnNetworkLimit, vpnRoutesError, vpnStates, vpnUsage} from '@/lib/vpn'
import {addressCapacity} from '@/lib/network-fields'
import {
  Button, Checkbox, Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle,
  Field, FieldError, FieldLabel, HelpLabel, Input, InputGroup,
  InputGroupAddon, InputGroupButton, InputGroupInput, Label, Table, TableBody, TableCell,
  TableHead, TableHeader, TableRow, Textarea,
} from '@/components/ui'
import {Actions, Header, lookup, Publish, upsert, type Scope} from './publish'

export function portalLabel(network:Scope['network'],portal:Portal) {
  const node=lookup(network,portal.node_id)
  return portal.name===node ? node : portal.name+' · '+node
}

export const allowedIpsHelp='支持主网、VPN 网段、已启用的代理网段及其子网，用逗号或换行分隔。'

export function NetworkEditor({scope,initial,close}:{scope:Scope;initial:VpnNetwork;close:()=>void}) {
  const {policy,network}=scope
  const id=useId()
  const [edit,setEdit]=useState(initial)
  const [routes,setRoutes]=useState(initial.allowed_ips?.join(', ')??'')
  const existing=policy.vpn_networks?.some(n=>n.id===initial.id)
  const value={...edit,name:edit.name.trim(),allowed_ips:splitRoutes(routes)}
  const draft={...policy,vpn_networks:upsert(policy.vpn_networks??[],value)}
  const conflict=value.cidr && vpnCidrError(network.cidr,policy,value)
  const error=!value.cidr || conflict ? '' : vpnRoutesError(network.cidr,draft,value.allowed_ips)
  const affected=existing && value.cidr && !conflict && !error && value.clients.some(client=>
    initial.cidr!==value.cidr || deviceRoutes(network.cidr,policy,initial,client).join()!==deviceRoutes(network.cidr,draft,value,client).join())
  const warning=affected ? '变更后，请为受影响的设备重新下载并导入配置。' : ''
  const unchangedRoutes=value.cidr===initial.cidr && value.allowed_ips.join()===(initial.allowed_ips??[]).join()
  return <Publish scope={scope} title={existing?'编辑 VPN 网络':'新建 VPN 网络'}
    subject={value.name} description="" facts={[
      ['地址池',value.cidr,existing ? initial.cidr : undefined],
      ['接入状态',value.enabled?'启用':'停用'],
      ['默认路由',value.allowed_ips.length?'指定':'自动'],
      ['AllowedIPs',deviceRoutes(network.cidr,draft,value).join('、')],
    ]} reviewDetails={warning && <p className="notice">{warning}</p>} draft={draft} onClose={close}
    direct={!affected && (!value.enabled || (!!existing && unchangedRoutes))}
    disabled={!value.name || !value.cidr || !!conflict || !!error}>
    <Field><FieldLabel><span>VPN 网络名称</span>
      <Input value={edit.name} required maxLength={48} placeholder="例如 移动办公"
        onChange={e=>setEdit({...edit,name:e.target.value})}/></FieldLabel></Field>
    <Field data-invalid={!!conflict}>
      <div className="split-line">
        <HelpLabel htmlFor={id+'-cidr'} label="VPN 网段" descriptionId={id+'-range'}
          help="使用独立的私有 IPv4 网段，前缀为 /16 至 /30。不能与主网、其他 VPN 或已启用的代理网段重叠。"/>
        {value.cidr && !conflict && <small className="subtle" id={id+'-capacity'} role="status">{addressCapacity(value.cidr)} 个可用地址</small>}
      </div>
      <Input id={id+'-cidr'} required value={edit.cidr} placeholder="例如 10.90.0.0/24" spellCheck={false}
        aria-invalid={!!conflict} aria-describedby={id+'-range'+(conflict?' '+id+'-error':value.cidr?' '+id+'-capacity':'')}
        onChange={e=>setEdit({...edit,cidr:e.target.value.trim()})}/>
      {conflict && <FieldError id={id+'-error'}>{conflict}</FieldError>}
    </Field>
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

export type OpenVpnNetwork = (id?:string,focus?:string,section?:string)=>void

export function NetworkSwitch({group,disabled,toggle}:{group:VpnNetwork;disabled:boolean;toggle:()=>void}) {
  return <EnableSwitch name={'网络开关 '+group.name} enabled={group.enabled} disabled={disabled} onChange={toggle}>
    {group.enabled && !group.portal_ids.length ? <span className="notice">待关联网关</span> : undefined}
  </EnableSwitch>
}

export function VpnNetworks({scope,open,edit,change}:{
  scope:Scope; open:OpenVpnNetwork; edit:(group:VpnNetwork)=>void
  change:(group:VpnNetwork,action:'toggle'|'delete')=>void
}) {
  const {policy,network}=scope
  const groups=policy.vpn_networks??[]
  const state=vpnStates(scope)
  const [search,setSearch]=useState('')
  const query=search.trim().toLowerCase()
  const portals=new Map(policy.vpn.map(p=>[p.id,portalLabel(network,p)]))
  const rows=groups.filter(g=>!query || [g.name,g.cidr,...g.portal_ids.map(id=>portals.get(id)),
    ...g.clients.flatMap(c=>[c.name,c.ip])].some(v=>v?.toLowerCase().includes(query)))
  return <section className="block-section vpn-section">
    <Header title="VPN 网络" count={groups.length}
      help="各 VPN 网络使用独立地址池。主网直连设备使用主网地址池，在「接入网关」中管理。"
      note={groups.length>0 && query?'匹配 '+rows.length+' / '+groups.length:''}>
      {!!groups.length && <InputGroup className="resource-search">
        <InputGroupAddon align="inline-start"><Search aria-hidden/></InputGroupAddon>
        <InputGroupInput aria-label="搜索 VPN 网络" placeholder="网络、网段、节点或设备" value={search} onChange={e=>setSearch(e.target.value)}/>
        {search && <InputGroupAddon align="inline-end"><InputGroupButton size="icon-sm" aria-label="清空网络搜索" onClick={()=>setSearch('')}><X/></InputGroupButton></InputGroupAddon>}
      </InputGroup>}
      <Button disabled={!!scope.unavailable || !!network.client_dhcp || groups.length>=vpnNetworkLimit}
        onClick={()=>edit({id:crypto.randomUUID(),name:'',cidr:'',enabled:true,portal_ids:[],clients:[]})}>
        <Plus/>新建 VPN 网络
      </Button>
    </Header>
    {network.client_dhcp ? <p className="notice">VPN 需要固定地址。请先在「常规与地址」中恢复控制面分配。</p> :
      !groups.length ? <Empty><EmptyHeader><EmptyMedia variant="icon"><Network/></EmptyMedia>
        <EmptyTitle>还没有 VPN 网络</EmptyTitle>
        <EmptyDescription>新建网络并指定独立地址池，再关联接入网关、添加设备。</EmptyDescription>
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
    {groups.length>=vpnNetworkLimit && <p className="notice">每个主网最多创建 {vpnNetworkLimit} 个 VPN 网络。</p>}
  </section>
}
