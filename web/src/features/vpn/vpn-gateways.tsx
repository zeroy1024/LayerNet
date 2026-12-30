import {TableAction} from '@/components/table-action'
import {EnableSwitch} from '@/components/confirm-action'
import {useState} from 'react'
import {ChevronRight, Plus, Server} from 'lucide-react'
import {portalLimit, portalLoads, vpnBindings} from '@/lib/vpn'
import {
  Button, Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle, Table, TableBody, TableCell,
  TableHead, TableHeader, TableRow,
} from '@/components/ui'
import type {Scope} from '@/components/policy-scope'
import {lookup} from '@/lib/policy/resources'
import {Header} from '@/components/feature-header'
import {State} from '@/components/status'
import {linkedNetworks, type OpenVpnNetwork} from './portal'
import {GatewayEditor, type GatewayAction, newPortal} from './gateway-editor'

export function VpnGateways({scope, openNetwork, openNode}:{
  scope:Scope
  openNetwork:OpenVpnNetwork
  openNode:(id:string)=>void
}) {
  const {network, policy} = scope
  const [action, setAction] = useState<GatewayAction>()
  const nodes = new Map(network.nodes.map(n=>[n.id,n]))
  const loads = portalLoads(vpnBindings(policy))
  const usedNodes = new Set(policy.vpn.map(p=>p.node_id))
  const credentials = policy.network_options?.credentials
  const candidates = network.nodes.filter(n=>!usedNodes.has(n.id) && !credentials?.[n.id])
  const blocked = !network.nodes.length ? '请先在主网中接入节点。'
    : policy.vpn.length>=128 ? '已达 128 个接入网关上限。'
    : !candidates.length ? '所有正式节点均已配置接入网关。' : ''

  return <section className="block-section vpn-section">
    <Header title="接入网关" count={policy.vpn.length}
      help="多个 VPN 网络可关联同一 WireGuard 网关，共用监听端口和外部接入地址。">
      {network.nodes.length ? <Button disabled={!!blocked} onClick={()=>setAction({kind:'create', value:newPortal(candidates[0])})}>
        <Plus/>新增接入网关
      </Button> : <Button onClick={scope.enroll}><Plus/>接入主网节点</Button>}
    </Header>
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
          const linked = linkedNetworks(policy,p.id)
          const load = loads.get(p.id) ?? 0
          const isCredential = !!(policy.network_options?.credentials?.[p.node_id])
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
              </div>
            </TableCell>
            <TableCell data-label="启用设备"><span className="mono">{load} / {portalLimit}</span></TableCell>
            <TableCell data-label="节点同步">{node ? <State node={node}/> : '—'}</TableCell>
            <TableCell data-label="状态" data-kind="toggle">
              <EnableSwitch name={'网关开关 '+name} enabled={p.enabled}
                disabled={!!scope.unavailable || (!p.enabled && isCredential)}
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
    {action && <GatewayEditor scope={scope} action={action} setAction={setAction} candidates={candidates}/>}
  </section>
}
