import {useListState} from '@/hooks/use-list-history'
import {EnableSwitch} from '@/components/confirm-action'
import {useState} from 'react'
import {ChevronRight, Network, Plus, Search, X} from 'lucide-react'
import type {VpnNetwork} from '@/policy'
import {vpnNetworkLimit, vpnStates, vpnUsage} from '@/lib/vpn'
import {
  Button, Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle, InputGroup, InputGroupAddon,
  InputGroupButton, InputGroupInput, Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from '@/components/ui'
import type {Scope} from '@/components/policy-scope'
import {newResourceId,upsert} from '@/lib/policy/resources'
import {Header} from '@/components/feature-header'
import {Actions} from '@/components/table-action'
import {Publish, type Change} from '@/components/publish'
import {portalLabel, type OpenVpnNetwork} from './portal'
import {NetworkEditor} from './network-editor'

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
  const [search,setSearch]=useListState('query','')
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
        onClick={()=>edit({id:newResourceId(),name:'',cidr:'',enabled:true,portal_ids:[],clients:[]})}>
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
