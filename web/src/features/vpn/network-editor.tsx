import {useId, useRef, useState} from 'react'
import {ChevronRight, LockKeyhole, X} from 'lucide-react'
import type {VpnNetwork} from '@/policy'
import {deviceRoutes, portalLimit, portalLoads, vpnBindings} from '@/lib/vpn'
import {addressCapacity, networkHints} from '@/lib/network-fields'
import {
  Button, Checkbox, Badge, Combobox, ComboboxContent, ComboboxEmpty, ComboboxInput, ComboboxItem,
  ComboboxList, ComboboxTrigger, Field, FieldError, FieldLabel, HelpLabel, HelpTip, Input, Tooltip,
  TooltipContent, TooltipTrigger, Label, Textarea,
} from '@/components/ui'
import type {Scope} from '@/components/policy-scope'
import {Publish} from '@/components/publish'
import {portalLabel, allowedIpsHelp} from './portal'
import {networkDraft} from './network-draft'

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

export function NetworkEditor({scope,initial,close,openGateways}:{
  scope:Scope;initial:VpnNetwork;close:()=>void;openGateways:()=>void
}) {
  const {policy,network}=scope
  const id=useId()
  const [edit,setEdit]=useState(initial)
  const [routes,setRoutes]=useState(initial.allowed_ips?.join(', ')??'')
  const {existing,added,removed,value,detaching,inUse,draft,conflict,error,affected,warning,unchangedRoutes}=
    networkDraft(network,policy,initial,edit,routes)
  const labels=(ids:string[])=>policy.vpn.filter(p=>ids.includes(p.id)).map(p=>portalLabel(network,p)).join('、')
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
