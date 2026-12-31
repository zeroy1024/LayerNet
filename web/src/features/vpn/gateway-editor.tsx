import {useId} from 'react'
import type {NetworkNode} from '@/api'
import type {Portal} from '@/policy'
import {vpnNetworkLabel} from '@/lib/vpn'
import {Checkbox, Field, HelpLabel, FieldError, FieldLabel, Input, Label} from '@/components/ui'
import type {Scope} from '@/components/policy-scope'
import {lookup, newResourceId, upsert} from '@/lib/policy/resources'
import {Publish} from '@/components/publish'
import {ChooseNode, PortField} from '@/components/resource-fields'
import {linkedNetworks, endpointError, portalError} from './portal'

export function newPortal(node:NetworkNode):Portal {
  return {id:newResourceId(),node_id:node.id,name:node.name,enabled:true,listen_port:51820}
}

function PortalFields({scope,value,change}:{scope:Scope;value:Portal;change:(portal:Portal)=>void}) {
  const id=useId()
  const error=portalError(scope,value)
  const endpoint=endpointError(value.endpoint)
  return <>
    <Field><FieldLabel><span>网关名称</span>
      <Input value={value.name} placeholder="例如 办公室网关" required pattern=".*\S.*" maxLength={48}
        onChange={event=>change({...value,name:event.target.value})}/>
    </FieldLabel></Field>
    <PortField label="UDP 监听端口" value={value.listen_port} change={listen_port=>change({...value,listen_port})}/>
    <Field data-invalid={!!endpoint}>
      <HelpLabel htmlFor={id} label="外部接入地址（可选）" descriptionId={id+'-help'}
        help="下载设备配置时需要可达的域名或 IP 与端口。"/>
      <Input id={id} maxLength={260} value={value.endpoint??''} placeholder="例如 vpn.example.org:51820"
          aria-invalid={!!endpoint} aria-describedby={id+'-help'+(endpoint?' '+id+'-error':'')}
          onChange={event=>change({...value,endpoint:event.target.value.trim() || undefined})}/>
      {endpoint && <FieldError id={id+'-error'}>{endpoint}</FieldError>}
    </Field>
    <Label><Checkbox checked={value.enabled} onCheckedChange={enabled=>change({...value,enabled})}/>启用接入网关</Label>
    {error && error!==endpoint && <p className="notice" role="alert">{error}</p>}
    {value.enabled && <p className="notice">
      此网关会监听所有 IPv4 接口。发布前请核对宿主机防火墙。
    </p>}
  </>
}

export type GatewayAction =
  | {kind:'create'; value:Portal}
  | {kind:'edit'|'toggle'|'remove'; portal:Portal; value:Portal}

export function GatewayEditor({scope,action,setAction,candidates}:{
  scope:Scope;action:GatewayAction;setAction:(value?:GatewayAction)=>void;candidates:NetworkNode[]
}) {
  const {network,policy}=scope
  const currentPortal = action.kind!=='create' ? action.portal : undefined
  const value = {...action.value,name:action.value.name.trim()}
  const activeLinked = currentPortal ? linkedNetworks(policy,currentPortal.id) : []
  const remove = action.kind==='remove'
  const title = action.kind==='create' ? '新增接入网关'
    : remove ? '删除接入网关'
    : action.kind==='toggle' ? (value.enabled ? '启用接入网关' : '停用接入网关')
    : '编辑接入网关'
  const changed = currentPortal && (value.listen_port!==currentPortal.listen_port || value.endpoint!==currentPortal.endpoint)
  const impact = currentPortal ? '关联 VPN 网络 '+(activeLinked.map(vpnNetworkLabel).join('、') || '无') : ''
  const description = !remove && currentPortal?.enabled && !value.enabled ? '此网关下的设备将暂时无法接入。' : ''

  return <Publish scope={scope} title={title} danger={remove} stop={!remove && currentPortal?.enabled && !value.enabled}
    direct={(!value.enabled && !currentPortal?.enabled) ||
      (action.kind==='edit' && !changed && value.enabled===currentPortal?.enabled && currentPortal.name!==value.name)}
    subject={value.name} description={description}
    facts={[
      ['所在节点',lookup(network,value.node_id)],
      ['监听端口','UDP '+value.listen_port,currentPortal && 'UDP '+currentPortal.listen_port],
      ['外部地址',value.endpoint || '未指定',currentPortal && (currentPortal.endpoint || '未指定')],
      ['网关状态',value.enabled?'启用':'停用',currentPortal && (currentPortal.enabled?'启用':'停用')],
      ['关联 VPN 网络',currentPortal && (activeLinked.map(vpnNetworkLabel).join('、') || '无')],
    ]}
    reviewDetails={changed && <p className="notice">更改端口或外部地址后，请重新下载受影响设备的配置。</p>}
    disabled={remove ? !!activeLinked.length : !!portalError(scope, value)}
    draft={{...policy, vpn:remove ? policy.vpn.filter(p=>p.id!==value.id) : upsert(policy.vpn, value)}}
    onClose={()=>setAction(undefined)}>
    {(action.kind==='create' || action.kind==='edit') && <>
      {action.kind==='create'
        ? <ChooseNode network={{...network, nodes:candidates}} label="网关节点" value={action.value.node_id}
            change={id=>{const node=candidates.find(n=>n.id===id); if (node) setAction({kind:'create', value:newPortal(node)})}}/>
        : <p className="hint">网关节点 · {lookup(network, action.value.node_id)}</p>}
      <PortalFields key={action.value.node_id} scope={scope} value={action.value}
        change={next=>setAction({...action, value:next})}/>
      {currentPortal && <p className="hint wrap-anywhere">{impact}</p>}
      {changed && <p className="notice" role="status">更改端口或外部接入地址后，请重新下载设备配置。</p>}
    </>}
  </Publish>
}
