import {TableAction} from '@/components/table-action'
import {EnableSwitch} from './confirm-action'
import {useId, useState} from 'react'
import type {NetworkNode} from '../api'
import {ChevronRight, KeyRound, Plus, Server} from 'lucide-react'
import type {Portal} from '../policy'
import {portalLimit, portalLoads, vpnBindings, vpnNetworkLabel} from '@/lib/vpn'
import {
  Button, Checkbox, Field, HelpLabel, FieldError, FieldLabel, Input, Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle, Label,
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from '@/components/ui'
import {ChooseNode, Header, lookup, PortField, Publish, upsert, type Scope} from './publish'
import {State} from './status'
import type {OpenVpnNetwork} from './vpn-networks'

function newPortal(node:NetworkNode):Portal {
  return {id:crypto.randomUUID(),node_id:node.id,name:node.name,enabled:true,listen_port:51820,clients:[]}
}

function endpointError(value?:string) {
  if (!value) return ''
  const port=Number(value.split(':').at(-1))
  return value.length>260 || !/^(\[[\da-f:]+\]|[^\s:/?#@]+):\d+$/i.test(value) ||
    /^(0\.0\.0\.0|\[::\]):/.test(value) || !port || port>65535
    ? '请填写外部主机和端口，例如 vpn.example.org:51820。' : ''
}

function restriction({network,policy}:Scope,nodeId:string,enabled:boolean) {
  if (network.client_dhcp || policy.network_options?.client_dhcp)
    return 'VPN 需要固定地址，请先在「常规与地址」中恢复控制面分配。'
  if (enabled && policy.network_options?.secure_mode && policy.network_options.credentials?.[nodeId])
    return '限时凭证节点不能启用 WireGuard 接入网关，请改用正式节点。'
  return ''
}

function portalError(scope:Scope,value:Portal):string {
  const {network,policy}=scope
  if (!network.nodes.some(n=>n.id===value.node_id)) return '请选择当前网络中的节点。'
  if (policy.vpn.some(p=>p.node_id===value.node_id && p.id!==value.id)) return '每个节点只能配置一个 WireGuard 接入网关。'
  if (policy.vpn.length>=128 && !policy.vpn.some(p=>p.id===value.id)) return '已达 128 个接入网关上限。'
  const blocked=restriction(scope,value.node_id,value.enabled)
  if (blocked) return blocked
  if (!value.name.trim() || [...value.name.trim()].length>48 || /\p{Cc}/u.test(value.name))
    return '网关名称须为 1 至 48 个字符，不能只含空白或包含控制字符。'
  if (!Number.isInteger(value.listen_port) || value.listen_port<1 || value.listen_port>65535)
    return 'UDP 监听端口须为 1 至 65535 的整数。'
  return endpointError(value.endpoint)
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

type GatewayAction =
  | {kind:'create'; value:Portal}
  | {kind:'edit'|'toggle'|'remove'; portal:Portal; value:Portal}

export function VpnGateways({scope, openNetwork, openNode, openPortal}:{
  scope:Scope
  openNetwork:OpenVpnNetwork
  openNode:(id:string)=>void
  openPortal:(id:string)=>void
}) {
  const {network, policy} = scope
  const [action, setAction] = useState<GatewayAction>()
  const nodes = new Map(network.nodes.map(n=>[n.id,n]))
  const loads = portalLoads(vpnBindings(policy))
  const usedNodes = new Set(policy.vpn.map(p=>p.node_id))
  const credentials = policy.network_options?.secure_mode ? policy.network_options.credentials : undefined
  const candidates = network.nodes.filter(n=>!usedNodes.has(n.id) && !credentials?.[n.id])
  const dhcp = !!network.client_dhcp || !!policy.network_options?.client_dhcp
  const blocked = dhcp ? 'VPN 需要固定地址，请先在「常规与地址」中恢复控制面分配。'
    : !network.nodes.length ? '请先在主网中接入节点。'
    : policy.vpn.length>=128 ? '已达 128 个接入网关上限。'
    : !candidates.length ? '所有正式节点均已配置接入网关。' : ''

  const currentPortal = action && action.kind!=='create' ? action.portal : undefined
  const value = action ? {...action.value, name:action.value.name.trim()} : undefined
  const linkedOf = (id:string) => policy.vpn_networks?.filter(n=>n.portal_ids.includes(id)) ?? []
  const activeLinked = currentPortal ? linkedOf(currentPortal.id) : []
  const remove = action?.kind==='remove'
  const title = !action ? '' : action.kind==='create' ? '新增接入网关'
    : remove ? '删除接入网关'
    : action.kind==='toggle' ? (value?.enabled ? '启用接入网关' : '停用接入网关')
    : '编辑接入网关'
  const changed = currentPortal && value && (value.listen_port!==currentPortal.listen_port || value.endpoint!==currentPortal.endpoint)
  const impact = currentPortal ? '关联 VPN 网络 '+(activeLinked.map(vpnNetworkLabel).join('、') || '无')+
    ' · 主网直连设备 '+currentPortal.clients.length+' 台' : ''
  const description = remove && currentPortal?.clients.length ? '删除将同时移除主网直连设备，原设备配置失效。' :
    !remove && currentPortal?.enabled && !value?.enabled ? '此网关下的设备将暂时无法接入。' : ''

  return <section className="block-section vpn-section">
    <Header title="接入网关" count={policy.vpn.length}
      help="多个 VPN 网络可关联同一 WireGuard 网关，共用监听端口和外部接入地址。">
      {network.nodes.length ? <Button disabled={!!blocked} onClick={()=>setAction({kind:'create', value:newPortal(candidates[0])})}>
        <Plus/>新增接入网关
      </Button> : <Button onClick={scope.enroll}><Plus/>接入主网节点</Button>}
    </Header>
    {dhcp && <p className="notice mb-4">{blocked}</p>}
    {!policy.vpn.length ? <Empty><EmptyHeader><EmptyMedia variant="icon"><Server/></EmptyMedia>
      <EmptyTitle>还没有接入网关</EmptyTitle>
      <EmptyDescription>{blocked || '先在正式节点上新增 WireGuard 接入网关，再到 VPN 网络设置中关联使用。'}</EmptyDescription>
    </EmptyHeader></Empty> : <div className="table-wrap features-table">
      <Table aria-label="VPN 接入网关" className="policy-list">
        <TableHeader><TableRow>
          <TableHead>网关节点</TableHead><TableHead>接入地址</TableHead><TableHead>关联 VPN 网络</TableHead>
          <TableHead>启用设备</TableHead><TableHead>节点同步</TableHead><TableHead>状态</TableHead><TableHead>操作</TableHead>
        </TableRow></TableHeader>
        <TableBody>{policy.vpn.map(p=>{
          const node = nodes.get(p.node_id)
          const name = lookup(network, p.node_id)
          const linked = linkedOf(p.id)
          const load = loads.get(p.id) ?? 0
          const isCredential = !!(policy.network_options?.secure_mode && policy.network_options.credentials?.[p.node_id])
          return <TableRow key={p.id} data-result={scope.focus===p.id || scope.focus===p.node_id || undefined} className={p.enabled?'':'muted-row'}>
            <TableCell data-label="网关节点" data-kind="title">
              <Button variant="ghost" className="row-label" onClick={()=>openNode(p.node_id)}>
                <span><strong className="resource-name">{name}</strong>
                  <small className="micro mono policy-object">{node?.ip}{p.name!==name && ' · '+p.name}</small></span>
              </Button>
            </TableCell>
            <TableCell data-label="接入地址" className="ln-wrap">
              <span className="policy-object mono">{p.endpoint || '未配置外部地址'}</span>
              <span className="micro mono">UDP {p.listen_port}</span>
            </TableCell>
            <TableCell data-label="关联 VPN 网络">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                {linked.length ? linked.map(n=>
                  <Button key={n.id} variant="link" className="vpn-resource-link" onClick={()=>openNetwork(n.id, p.id)}>
                    <span>{n.name}</span><ChevronRight/>
                  </Button>) : <span className="muted">未关联</span>}
                {p.clients.length>0 && <Button variant="link" className="h-auto p-0" onClick={()=>openPortal(p.id)}>
                  <KeyRound/>主网直连 {p.clients.length} 台
                </Button>}
              </div>
            </TableCell>
            <TableCell data-label="启用设备"><span className="mono">{load} / {portalLimit}</span></TableCell>
            <TableCell data-label="节点同步">{node ? <State node={node}/> : '—'}</TableCell>
            <TableCell data-label="状态" data-kind="toggle">
              <EnableSwitch name={'网关开关 '+name} enabled={p.enabled}
                disabled={!!scope.unavailable || (!p.enabled && (dhcp || isCredential))}
                onChange={enabled=>setAction({kind:'toggle', portal:p, value:{...p,enabled}})}/>
            </TableCell>
            <TableCell data-label="操作" data-kind="actions">
              <div className="entity-actions">
                <TableAction action="edit" label="编辑网关" target={name} disabled={!!scope.unavailable}
                  onClick={()=>setAction({kind:'edit', portal:p, value:p})}/>
                <TableAction action="delete" label="删除网关" target={name} disabled={!!scope.unavailable || !!linked.length}
                  hint={linked.length ? '请先在 VPN 网络设置中解除关联' : undefined}
                  onClick={()=>setAction({kind:'remove', portal:p, value:p})}/>
              </div>
            </TableCell>
          </TableRow>
        })}</TableBody>
      </Table>
    </div>}
    {action && value && <Publish scope={scope} title={title} danger={remove} stop={!remove && currentPortal?.enabled && !value.enabled}
      direct={(!value.enabled && !currentPortal?.enabled) ||
        (action.kind==='edit' && !changed && value.enabled===currentPortal?.enabled && currentPortal.name!==value.name)}
      subject={value.name} description={description}
      facts={[
        ['所在节点',lookup(network,value.node_id)],
        ['监听端口','UDP '+value.listen_port,currentPortal && 'UDP '+currentPortal.listen_port],
        ['外部地址',value.endpoint || '未指定',currentPortal && (currentPortal.endpoint || '未指定')],
        ['网关状态',value.enabled?'启用':'停用',currentPortal && (currentPortal.enabled?'启用':'停用')],
        ['关联 VPN 网络',currentPortal && (activeLinked.map(vpnNetworkLabel).join('、') || '无')],
        ['主网直连设备',currentPortal && currentPortal.clients.length+' 台'],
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
    </Publish>}
  </section>
}
