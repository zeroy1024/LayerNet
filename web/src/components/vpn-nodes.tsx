import {TableAction} from '@/components/table-action'
import {useId, useState} from 'react'
import {ChevronRight, Link2, Server, Settings2} from 'lucide-react'
import type {Portal, VpnNetwork} from '../policy'
import {portalLimit, portalLoads, vpnBindings, vpnNetworkLabel} from '@/lib/vpn'
import {
  Button, Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle, Field, HelpLabel,
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from '@/components/ui'
import {Header, lookup, Publish, upsert, type Change, type Scope} from './publish'
import {State} from './status'
import {portalLabel} from './vpn-networks'

type Props = {scope:Scope; group:VpnNetwork; openGateways:(focus?:string)=>void}

function AttachGateway({scope, group, available, close}:{
  scope:Scope; group:VpnNetwork; available:Portal[]; close:()=>void
}) {
  const {network, policy} = scope
  const id = useId()
  const [selectedId, setSelectedId] = useState(available[0]?.id ?? '')
  const chosen = available.find(p=>p.id===selectedId)
  const items = available.map(p=>({
    value: p.id,
    label: portalLabel(network, p) + ' · UDP ' + p.listen_port + (p.enabled ? '' : ' · 已停用'),
  }))
  const draft = chosen
    ? {...policy, vpn_networks:upsert(policy.vpn_networks??[], {...group, portal_ids:[...group.portal_ids, chosen.id]})}
    : policy
  return <Publish scope={scope} title="关联接入网关" description="" draft={draft} direct
    facts={chosen && [['VPN 网络',vpnNetworkLabel(group)],['接入网关',portalLabel(network,chosen)],
      ['监听端口','UDP '+chosen.listen_port],['外部地址',chosen.endpoint || '未指定']]}
    disabled={!chosen} onClose={close}>
    <p className="hint">{vpnNetworkLabel(group)}</p>
    <Field>
      <HelpLabel htmlFor={id} label="选择接入网关" descriptionId={id+'-help'} help="只列出尚未关联到此网络的网关。多个 VPN 网络共用网关的监听端口和外部接入地址。"/>
      <Select items={items} value={selectedId} onValueChange={value=>{if (value) setSelectedId(value)}}>
        <SelectTrigger id={id} aria-label="选择接入网关" aria-describedby={id+'-help'}><SelectValue placeholder="请选择已有接入网关"/></SelectTrigger>
        <SelectContent>{items.map(item=><SelectItem key={item.value} value={item.value}>{item.label}</SelectItem>)}</SelectContent>
      </Select>
    </Field>
    {chosen && <div className="notice-row">
      <strong>{portalLabel(network, chosen)}</strong>
      <p className="mono">UDP {chosen.listen_port} · {chosen.endpoint??'未配置外部地址'}</p>
      {!chosen.enabled && <p className="notice">该网关当前已停用，启用后设备才能接入。</p>}
    </div>}
  </Publish>
}

export function VpnNodes({scope, group, openGateways}:Props) {
  const {policy, network} = scope
  const [attaching, setAttaching] = useState(false)
  const [action, setAction] = useState<Change>()
  const linked = policy.vpn.filter(p=>group.portal_ids.includes(p.id))
  const available = policy.vpn.filter(p=>!group.portal_ids.includes(p.id))
  const nodes = new Map(network.nodes.map(n=>[n.id,n]))
  const loads = portalLoads(vpnBindings(policy))

  function detach(portal:Portal) {
    if (group.clients.some(c=>c.portal_id===portal.id)) return
    const next = {...group, portal_ids:group.portal_ids.filter(id=>id!==portal.id)}
    setAction({
      title:'解除关联',
      danger:true,
      facts:[['VPN 网络',vpnNetworkLabel(group)],['接入网关',portalLabel(network,portal)]],
      description:'网关配置、其他 VPN 网络关联保持不变。',
      draft:{...policy, vpn_networks:upsert(policy.vpn_networks??[], next)},
    })
  }

  return <section className="block-section vpn-section">
    <Header title="关联接入网关" count={linked.length} help="监听端口和外部接入地址由「接入网关」统一管理，所有关联的 VPN 网络共用。">
      {available.length > 0 ? <Button onClick={()=>setAttaching(true)}>
        <Link2/>关联接入网关
      </Button> : <Button variant="secondary" onClick={()=>openGateways()}>
        <Settings2/>前往接入网关创建<ChevronRight/>
      </Button>}
    </Header>
    {!linked.length ? <Empty><EmptyHeader><EmptyMedia variant="icon"><Server/></EmptyMedia>
      <EmptyTitle>还没有关联接入网关</EmptyTitle>
      <EmptyDescription>{available.length > 0
        ? '从已创建的接入网关中关联至少一个后，即可为设备分配固定 IP 并下载配置。'
        : '当前还没有可用的接入网关，请先前往「接入网关」页新增网关。'}</EmptyDescription>
    </EmptyHeader></Empty> : <>
      <div className="table-wrap features-table"><Table aria-label="关联接入网关" className="policy-list vpn-node-list">
        <TableHeader><TableRow>{['接入网关','连接状态','接入地址','本网络设备','节点同步','操作'].map(h=><TableHead key={h}>{h}</TableHead>)}</TableRow></TableHeader>
        <TableBody>{linked.map(p=>{
          const node = nodes.get(p.node_id)
          const name = lookup(network, p.node_id)
          const count = group.clients.filter(c=>c.portal_id===p.id).length
          return <TableRow key={p.id} data-result={scope.focus===p.id || undefined}>
            <TableCell data-label="接入网关" data-kind="title">
              <strong className="resource-name">{name}</strong>
              <small className="micro mono policy-object">{node?.ip}{p.name!==name && ' · '+p.name}</small>
            </TableCell>
            <TableCell data-label="连接状态" data-kind="presence">
              <span className={node?.online?'green':'muted'}>{node?.online?'在线':'未连接'}</span>
              {!p.enabled && <small className="micro">网关已停用</small>}
            </TableCell>
            <TableCell data-label="接入地址" className="ln-wrap">
              <span className="policy-object mono">{p.endpoint||'未配置外部地址'}</span>
              <span className="micro mono">UDP {p.listen_port}</span>
            </TableCell>
            <TableCell data-label="本网络设备">{count} 台
              <small className="micro">网关已启用 {loads.get(p.id)??0} / {portalLimit}</small>
            </TableCell>
            <TableCell data-label="节点同步">{node && <State node={node}/>}</TableCell>
            <TableCell data-label="操作" data-kind="actions">
              <div className="entity-actions">
                <TableAction action="settings" label="管理网关" target={name} onClick={()=>openGateways(p.id)}/>
                <TableAction action="detach" target={name} disabled={!!count} onClick={()=>detach(p)}
                  hint={count?'请先转移或移除本网络的设备':undefined}/>
              </div>
              {!!count && <small className="micro">请先转移或移除本网络的设备</small>}
            </TableCell>
          </TableRow>
        })}</TableBody>
      </Table></div>
    </>}
    {attaching && available.length > 0 && <AttachGateway scope={scope} group={group} available={available} close={()=>setAttaching(false)}/>}
    {action && <Publish scope={scope} {...action} onClose={()=>setAction(undefined)}/>}
  </section>
}
