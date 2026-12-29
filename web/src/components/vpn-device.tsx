import {useState} from 'react'
import type {Portal, VpnClient, VpnNetwork} from '../policy'
import {addressError,networkHints} from '@/lib/network-fields'
import {deviceRoutes, portalLimit, portalLoads, splitRoutes, vpnAddressError, vpnBindings, vpnNetworkLabel, vpnRoutesError} from '@/lib/vpn'
import {
  Checkbox, Field, FieldError, FieldLabel, HelpLabel, Input, Label, Textarea,
  Select, SelectTrigger, SelectValue, SelectContent, SelectItem,
} from '@/components/ui'
import type {ReviewFact} from './review'
import {EnableSwitch} from './confirm-action'
import {TableAction} from './table-action'
import {Actions, Publish, upsert, type Scope} from './publish'
import {allowedIpsHelp, portalLabel} from './vpn-networks'
import {Profile, profileUnavailable} from './vpn-profile'

// A device belongs either to a VPN network or directly to a gateway.
// Capture the owner alongside the device so an edit stays scoped to its original address pool.
export type DeviceAction = {
  kind:'edit'|'toggle'|'delete'|'profile'|'switch'
  entry:VpnNetwork|Portal
  client:VpnClient
}

type DeviceControls = {
  scope:Scope; entry:VpnNetwork|Portal; client:VpnClient; portal?:Portal
  open:(action:DeviceAction)=>void
}

export function DeviceSwitch({scope,entry,client,atCapacity,open,name}:DeviceControls & {atCapacity:boolean;name:string}) {
  return <>
    <EnableSwitch name={name} enabled={client.enabled} disabled={atCapacity || !!scope.unavailable}
      hint={atCapacity?'网关已满':undefined} onChange={()=>open({kind:'toggle',entry,client})}/>
    {atCapacity && <small className="micro">网关已满</small>}
  </>
}

export function DeviceActions({scope,entry,client,portal,open}:DeviceControls) {
  const reason=profileUnavailable(scope,portal,client,'portal_ids' in entry ? entry : undefined)
  const run=(kind:DeviceAction['kind'])=>open({kind,entry,client})
  return <>
    <Actions name={client.name} disabled={!!scope.unavailable} edit={()=>run('edit')} remove={()=>run('delete')}>
      <TableAction action="profile" disabled={!!reason || !!scope.unavailable} hint={reason || undefined}
        aria-describedby={reason?'vpn-disabled-'+client.id:undefined} onClick={()=>run('profile')}/>
    </Actions>
    {reason && <small id={'vpn-disabled-'+client.id} className="micro">{reason}</small>}
  </>
}

export function gatewayChoices(network:Scope['network'], portals:Portal[]) {
  return portals.map(p=>({
    value:p.id,label:portalLabel(network,p)+(p.enabled?'':' · 停用'),
  }))
}

export function PortalPicker({client,label,change,choices,loads,id}:{
  client:VpnClient; label:string; change:(id:string)=>void; choices:ReturnType<typeof gatewayChoices>
  loads:Map<string,number>; id?:string
}) {
  return <Select items={choices} value={client.portal_id??null} onValueChange={value=>{if (value) change(value)}}>
    <SelectTrigger className="vpn-choice" aria-label={label} id={id}
      aria-describedby={id && id+'-help'}><SelectValue placeholder="选择网关"/></SelectTrigger>
    <SelectContent>{choices.map(({value,label})=>{
      const blocked=client.enabled && value!==client.portal_id && (loads.get(value)??0)>=portalLimit
      return <SelectItem key={value} value={value} disabled={blocked}>{label}{blocked?' · 已满':''}</SelectItem>
    })}</SelectContent>
  </Select>
}

export function DeviceDialog({scope,action,close}:{scope:Scope;action:DeviceAction;close:()=>void}) {
  const {kind,entry,client:initial}=action
  const {policy,network}=scope
  const [client,setClient]=useState(()=>kind==='toggle'?{...initial,enabled:!initial.enabled}:initial)
  const [routesText,setRoutesText]=useState(initial.allowed_ips?.join(', ') ?? '')
  if (kind==='profile') return <Profile scope={scope} client={initial} close={close}/>

  const group='portal_ids' in entry ? entry : undefined
  const available=group ? policy.vpn.filter(p=>group.portal_ids.includes(p.id)) : []
  const current=(c:VpnClient)=>'node_id' in entry ? entry : available.find(p=>p.id===c.portal_id)
  const saved=entry.clients.find(c=>c.id===client.id)
  const destination=current(client)
  const oldPortal=saved && current(saved)
  const gatewayChanged=saved && saved.portal_id!==client.portal_id
  const routes=group ? deviceRoutes(network.cidr,policy,group,client) : client.allowed_ips
  const remove=kind==='delete'
  const clients=remove ? entry.clients.filter(c=>c.id!==client.id) :
    upsert(entry.clients,kind==='edit'?{...client,name:client.name.trim()}:client)
  const draft='portal_ids' in entry
    ? {...policy,vpn_networks:upsert(policy.vpn_networks??[],{...entry,clients})}
    : {...policy,vpn:upsert(policy.vpn,{...entry,clients})}
  const description=remove ? '删除后原配置将无法继续接入。' :
    (gatewayChanged?'切换会中断原连接。请等新旧网关都同步后，再重新下载并切换设备配置。':'')+
    (kind==='toggle' && !client.enabled ? '同步后此设备将无法接入，保留地址和配置。' :
      group && !group.enabled ? '所属 VPN 网络已停用，启用网络后才能接入。' :
      destination && !destination.enabled ? '所选入口已停用，启用后才能接入。':'')
  const review={
    scope, draft, description, subject:client.name.trim(), onClose:close,
    facts:[
      ['VPN 网络',group ? vpnNetworkLabel(group) : '主网直连'],
      ['虚拟 IP',client.ip,saved?.ip],
      ['接入网关',destination && portalLabel(network,destination),oldPortal && portalLabel(network,oldPortal)],
      ['接入权限',client.enabled?'启用':'停用',saved && (saved.enabled?'启用':'停用')],
      ['AllowedIPs',routes?.join('、') || '由 EasyTier 自动生成'],
    ] satisfies ReviewFact[],
  }
  if (kind!=='edit') {
    const title=kind==='switch'?'切换接入网关':(remove?'撤销并删除':client.enabled?'启用':'停用')+' VPN 设备'
    return <Publish {...review} title={title} danger={remove} stop={kind==='toggle' && !client.enabled}/>
  }

  const editingLoads=portalLoads(vpnBindings(policy),client.id)
  const nameError=entry.clients.some(c=>c.id!==client.id && c.name.toLowerCase()===client.name.trim().toLowerCase())
    ? (group?'同一 VPN 网络':'同一入口')+'内已有同名设备。' : ''
  const ipError=group ? vpnAddressError(group,client) : client.ip && saved?.ip!==client.ip
    ? addressError(client.ip,network,policy) : ''
  const routesError=vpnRoutesError(network.cidr,policy,client.allowed_ips??[])
  const profileChanged=saved && (saved.ip!==client.ip || (saved.allowed_ips??[]).join()!==(client.allowed_ips??[]).join())
  const limitError=!destination?'请选择已关联的接入网关。':
    client.enabled && (editingLoads.get(destination.id)??0)>=portalLimit ? '此网关已有 '+portalLimit+' 台启用设备，请更换网关或停用设备。':''
  return <Publish {...review} title={saved ? '编辑设备' : '添加设备'}
    direct={!gatewayChanged && ((!client.enabled && !saved?.enabled) || !!saved && saved.enabled===client.enabled && !profileChanged)}
    stop={saved?.enabled && !client.enabled} disabled={!!(nameError || ipError || routesError || limitError)}>
    {saved && <p className="hint">{'portal_ids' in entry
      ? '所属 VPN 网络 · '+vpnNetworkLabel(entry)
      : '主网直连 · '+portalLabel(network,entry)}</p>}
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
      <PortalPicker client={client} id="vpn-portal" label="接入网关" choices={gatewayChoices(network,available)}
        loads={editingLoads} change={portal_id=>setClient({...client,portal_id})}/>
      {gatewayChanged && <p className="notice" role="status">切换将中断原连接。新旧网关都同步后，请重新下载并导入配置。</p>}
    </Field>}
    {limitError && <p className="notice" role="alert">{limitError}</p>}
    {!client.enabled && destination && (editingLoads.get(destination.id)??0)>=portalLimit &&
      <p className="notice">此网关已满。设备可以保存为停用状态。</p>}
    {destination && !destination.enabled && <p className="notice">当前网关已停用，设备暂时无法接入。</p>}
    <Field data-invalid={!!ipError}>
      <HelpLabel htmlFor="vpn-ip" label="虚拟 IPv4" descriptionId="vpn-ip-help"
        help={'选择 '+(group?.cidr??network.cidr)+' 中尚未分配的地址。'}/>
      <Input id="vpn-ip" required value={client.ip} placeholder={networkHints.address(group?.cidr??network.cidr)}
        aria-invalid={!!ipError} aria-describedby={ipError?'vpn-ip-help vpn-ip-error':'vpn-ip-help'}
        onChange={e=>setClient({...client,ip:e.target.value.trim()})}/>
      {ipError && <FieldError id="vpn-ip-error">{ipError}</FieldError>}</Field>
    <Field data-invalid={!!routesError}>
      <HelpLabel htmlFor="vpn-routes" label="设备路由（AllowedIPs）" descriptionId="vpn-routes-help"
        help={allowedIpsHelp+(group?'留空继承 VPN 网络默认路由。':'留空由 EasyTier 自动生成。')}/>
      <Textarea id="vpn-routes" placeholder={group?'留空继承 VPN 网络默认路由':'留空由 EasyTier 自动生成'} value={routesText}
        aria-invalid={!!routesError} aria-describedby={routesError?'vpn-routes-help vpn-routes-error':'vpn-routes-help'}
        onChange={e=>{
          setRoutesText(e.target.value)
          setClient({...client,allowed_ips:splitRoutes(e.target.value)})
        }}/>
      {routesError && <FieldError id="vpn-routes-error">{routesError}</FieldError>}</Field>
    {profileChanged && !gatewayChanged && !routesError && !ipError &&
      <p className="notice" role="status">修改地址或路由后，请重新下载并导入设备配置。</p>}
    <Label><Checkbox checked={client.enabled} onCheckedChange={enabled=>setClient({...client,enabled})}/>启用</Label>
  </Publish>
}
