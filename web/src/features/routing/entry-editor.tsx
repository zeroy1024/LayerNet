import {addressNumber as ipv4} from '@/lib/network-fields'
import {useState} from 'react'
import type {Service} from '@/policy'
import {
  Checkbox, Field, FieldLabel, FieldDescription, HelpLabel, FieldError, Input, Label, Select,
  SelectTrigger, SelectValue, SelectContent, SelectItem,
} from '@/components/ui'
import type {Scope} from '@/components/policy-scope'
import {Publish} from '@/components/publish'
import {ChooseNode, PortField} from '@/components/resource-fields'
import {RoutePreview} from './route-detail'
import {AssignmentFields} from './route-assignment'
import type {Assignment} from '@/lib/route-assignment'
import {loopback, protocols, type Entry, type ForwardingIndex} from './forwarding-index'
import {entryDraft, facts} from './entry-draft'

export function EntryEditor({scope,index,initial,onClose}:{
  scope:Scope;index:ForwardingIndex;initial:Entry;onClose:()=>void
}){
  const [entry,setEntry]=useState(initial)
  const [assignment,setAssignment]=useState<Assignment>()
  const {network,policy,impact,targetInfo,virtualRange}=index
  const routing='cidr' in entry
  const label=routing?'路由':'服务'
  const {original,allocation,draft,gateway,error,mappingError,virtualIp,service,bindError,
    conflict,bindValue,bindStatus,entrance,bindNotice}=entryDraft(index,entry,assignment)
  if(!draft)return null
  return <Publish scope={scope} title={(original ? '编辑' : '新增')+label}
    direct={!assignment && ((!original?.enabled && !entry.enabled) ||
      !!original && JSON.stringify({...entry,name:original.name})===JSON.stringify(original))}
    stop={original?.enabled && !entry.enabled}
    reviewDetails={'cidr' in entry && <RoutePreview scope={scope} route={entry} draft={draft}/>}
    disabled={!gateway || !!allocation?.error || !!error || !!mappingError || !!bindError || (!!service && !bindValue) || (entry.enabled && !!conflict)}
    subject={entry.name.trim()} facts={facts(network,entry,original)} description={impact(entry)}
    draft={draft} onClose={onClose}>
    <Field><FieldLabel><span>{label+'名称'}</span>
      <Input required value={entry.name} maxLength={48} pattern=".*\S.*" placeholder={routing ? '例如 设计工坊' : '例如 Web 管理'}
        onChange={e=>setEntry({...entry,name:e.target.value})} /></FieldLabel></Field>
    {'protocol' in entry && <h3>服务入口</h3>}
    <ChooseNode value={entry.node_id} network={network} label={routing ? '网关节点' : '监听节点'}
      change={id=>{
        setEntry('bind_ip' in entry ? {...entry,node_id:id,bind_ip:virtualRange(ipv4(entry.bind_ip))?loopback:entry.bind_ip} : {...entry,node_id:id})
        if (assignment?.mode==='selected') setAssignment({...assignment,ids:assignment.ids.filter(key=>key!==id)})
      }} />
    {'cidr' in entry ? <>
      <Field data-invalid={!!error}>
        <HelpLabel htmlFor="route-cidr" label="目标网段" descriptionId="route-help" help="填写网关可访问的实际网段。支持私有 IPv4 网段和 100.64.0.0/10 内的网段。"/>
        <Input id="route-cidr" value={entry.cidr} onChange={e=>setEntry({...entry,cidr:e.target.value.trim()})}
          aria-invalid={!!error} aria-describedby={error?'route-help route-error':'route-help'}
          required placeholder="例如 172.28.64.0/24" />
        {error && <FieldError id="route-error">{error}</FieldError>}
      </Field>
      <Label><Checkbox checked={entry.mapped_cidr!=null}
        onCheckedChange={on=>setEntry({...entry,mapped_cidr:on?'':undefined})}/>启用地址映射</Label>
      {entry.mapped_cidr!=null && <Field data-invalid={!!mappingError}><HelpLabel htmlFor="mapped-cidr" label="映射网段" descriptionId="mapping-usage" help="其他节点通过这个网段访问目标网段。可使用私有 IPv4 网段或 100.64.0.0/10 内的网段，前缀长度须与目标网段一致。"/>
        <Input id="mapped-cidr" required value={entry.mapped_cidr} onChange={e=>setEntry({...entry,mapped_cidr:e.target.value.trim()})}
          aria-invalid={!!mappingError} aria-describedby={mappingError?'mapping-usage mapping-error':'mapping-usage'}
          placeholder="例如 10.80.30.0/24" />
        {mappingError && <FieldError id="mapping-error">{mappingError}</FieldError>}
      </Field>}
    </> : <>
      <Field><FieldLabel htmlFor="service-protocol">传输协议</FieldLabel>
        <Select<Service['protocol']> value={entry.protocol} items={protocols}
          onValueChange={protocol=>{if(protocol)setEntry({...entry,protocol})}}>
          <SelectTrigger id="service-protocol"><SelectValue/></SelectTrigger>
          <SelectContent>{Object.entries(protocols).map(([id,name])=>
            <SelectItem value={id} key={id}>{name}</SelectItem>)}</SelectContent>
        </Select>
      </Field>
      <div className="two-cols">
        <Field data-invalid={!!bindError}>
          <HelpLabel htmlFor="service-bind" label="监听地址" descriptionId="bind-help"
              help={'支持 127.0.0.1、0.0.0.0、'+(virtualIp ?? '节点虚拟 IP')+' 或指定 IPv4。'}/>
          <Input id="service-bind" required autoCapitalize="none" spellCheck={false}
            value={entry.bind_ip} placeholder={'例如 '+loopback} aria-invalid={!!bindError}
            aria-describedby={['bind-help',bindError?'bind-error':bindStatus && 'bind-status',
              bindNotice && 'bind-notice'].filter(Boolean).join(' ')}
            onChange={e=>setEntry({...entry,bind_ip:e.target.value.trim()})} />
          {bindError ? <FieldError id="bind-error">{bindError}</FieldError> :
            bindStatus && <FieldDescription id="bind-status">{bindStatus}</FieldDescription>}
        </Field>
        <PortField label="监听端口" value={entry.bind_port} change={bind_port=>setEntry({...entry,bind_port})} />
      </div>
      {bindNotice && <p id="bind-notice" className="notice" role="status">{bindNotice}</p>}
      {entrance && <div className="notice-row wrap-anywhere">
        <strong>虚拟网入口 {virtualIp}:{entry.bind_port} · 默认{policy.firewall.default_action==='deny'?'拒绝':'允许'}</strong>
        {entrance.length>0 && <p>按来源依次匹配 · {entrance.map(r=>r.name+'（'+(r.action==='deny'?'拒绝':'允许')+'）').join('、')}</p>}
        <p>后端目标规则不会自动限制入口。请在访问检查中核对来源和端口。</p>
      </div>}
      {service && !entrance && bindValue && !bindError && !conflict &&
        <p className="notice">宿主机直连不经过 ET 防火墙。请在宿主机限制入口来源。</p>}
      <h3>转发目标</h3>
      <div className="two-cols">
        <Field data-invalid={!!error}><HelpLabel htmlFor="service-ip" label="目标 IPv4" help="支持私有 IPv4 地址和 100.64.0.0/10 内的地址。目标按 IP 保存，节点换址后需同步修改。" descriptionId="target-address-help"/>
          <Input id="service-ip" required autoCapitalize="none" spellCheck={false}
            value={entry.target_ip} placeholder="例如 192.168.1.10" aria-invalid={!!error}
            aria-describedby={error ? 'target-error' : 'target-address-help'+(entry.target_ip?' target-help':'')}
            onChange={e=>setEntry({...entry,target_ip:e.target.value.trim()})} />
          {error && <FieldError id="target-error">{error}</FieldError>}
        </Field>
        <PortField label="目标端口" value={entry.target_port} change={target_port=>setEntry({...entry,target_port})} />
      </div>
      {conflict && <p className="notice" role="alert">{conflict}请调整配置或保持停用。</p>}
      {entry.target_ip && !error && <div className="notice-row" id="target-help">
        <p aria-live="polite"><strong>{targetInfo(entry.target_ip)||'未匹配节点、已启用的子网路由或 VPN 设备，请核对目标地址。'}</strong></p>
      </div>}
    </>}
    {allocation && <AssignmentFields kind="route" {...allocation} change={setAssignment}/>}
    <Label><Checkbox checked={entry.enabled} onCheckedChange={enabled=>setEntry({...entry,enabled})}/>启用</Label>
    {'cidr' in entry && !allocation?.error && !error && !mappingError && <RoutePreview scope={scope} route={entry} draft={draft}/>}
    </Publish>
}
