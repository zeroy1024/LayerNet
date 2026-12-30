import {useListState} from '@/hooks/use-list-history'
import {ResourceCount} from '@/components/resource-count'
import {TableAction} from '@/components/table-action'
import {useRef} from 'react'
import {ChevronRight, FileInput, Network as NetworkIcon, Plus, Search, Trash2, X} from 'lucide-react'
import type {Network} from '@/api'
import {addressCapacity} from '@/lib/network-fields'
import {
  Badge, Button, DropdownMenu, DropdownMenuContent, DropdownMenuItem, Empty, EmptyMedia, InputGroup,
  InputGroupAddon, InputGroupButton, InputGroupInput, Table, TableHeader, TableHead, TableBody,
  TableRow, TableCell, HintTrigger, Tooltip, TooltipContent,
} from '@/components/ui'
import {NetworkStats} from '@/components/status'
import {needsAttention} from '@/lib/node-list'

interface NetworksProps {
  networks: Network[]
  current?: Network
  select: (network: Network) => void
  create: () => void
  importNetwork: () => void
  configure: (network: Network) => void
  remove: (network: Network) => void
  openResource: (view:'nodes'|'routes'|'services'|'firewall'|'vpn'|'network', networkId:string, section?:'general')=>void
}

function NetworkRow({network, current, select, configure, remove, openResource}: {
  network:Network
} & Pick<NetworksProps,'current'|'select'|'configure'|'remove'|'openResource'>) {
  const summary = network.resources
  const deleting = useRef(false)
  const occupied = network.nodes.length>0
  const attention = network.nodes.filter(needsAttention).length
  const waiting = network.nodes.filter(n=>n.state==='waiting').length
  const used = network.nodes.length
  const capacity = addressCapacity(network.cidr)
  const resources = [
    {view:'routes', label:'路由', count:summary?.routes.total},
    {view:'services', label:'服务', count:summary?.services.total},
    {view:'firewall', label:'防火墙规则', count:summary?.firewall.total},
    {view:'vpn', label:'VPN 网络', count:summary?.vpn.total},
  ] as const
  return <TableRow className="network-row" onClick={e=>{
    // The named button handles keyboard navigation. Ignore clicks from the
    // other actions, including portalled menu items, and text selection.
    if (!(e.target instanceof Element) || !e.currentTarget.contains(e.target) ||
      e.target.closest('button,a,[data-kind=actions],[data-kind=resource],[data-kind=presence]') ||
      window.getSelection()?.type==='Range') return
    select(network)
  }}>
    <TableCell data-label="网络名称" data-kind="title">
      <Button variant="ghost" className="row-label" aria-current={current?.id===network.id || undefined} onClick={()=>select(network)}>
        <span className="avatar"><NetworkIcon/></span>
        <strong>{network.name}</strong>
        {current?.id===network.id && <Badge variant="secondary" className="tag">当前</Badge>}
      </Button>
    </TableCell>
    <TableCell data-label="IPv4 地址范围">
      <span className="mono">{network.cidr}</span>
      {used!=null && <Tooltip>
        <HintTrigger render={<small className={'micro tabular-nums'+(used>=capacity?' red':'')}/>}>
          已占用 {used} / {capacity}
        </HintTrigger>
        <TooltipContent>主网仅统计节点占用的地址，VPN 地址池独立计算。</TooltipContent>
      </Tooltip>}
    </TableCell>
    <TableCell data-label="新节点地址">{summary ?
      <Button variant="link" className="allocation-link" aria-label={'查看 '+network.name+' 的地址管理'}
        onClick={()=>openResource('network',network.id,'general')}>
        {summary.automatic===false ? '手动指定' : '自动分配'}<ChevronRight/>
      </Button> : '—'}</TableCell>
    <TableCell data-label="在线 / 总数" data-kind="presence">
      <div className="node-presence">
        {occupied ? <Button variant="link" onClick={()=>openResource('nodes',network.id)} aria-label={'查看 '+network.name+' 的节点'}>
          <NetworkStats network={network}/><ChevronRight/>
        </Button> : <NetworkStats network={network}/>}
        {attention ? <small className="red">{attention} 个异常</small> :
          waiting ? <small>{waiting} 个待接入</small> : null}
      </div>
    </TableCell>
    {summary ? resources.map(({view,label,count})=>
      <ResourceCount key={view} name={network.name} label={label} count={count}
        title={view==='firewall' ? '防火墙' : view==='vpn' ? 'VPN' : label}
        visit={()=>openResource(view,network.id)}/>) :
      <TableCell className="muted" colSpan={4}>
        <span role="status">正在读取资源…</span>
      </TableCell>}
    <TableCell data-label="操作" data-kind="actions">
      <div className="entity-actions">
        <TableAction action="settings" onClick={()=>configure(network)}/>
        <DropdownMenu onOpenChangeComplete={open=>{
          if (!open && deleting.current) {
            deleting.current = false
            if (!occupied) remove(network)
          }
        }}>
          <TableAction action="more" aria-label={'网络操作 '+network.name}/>
          <DropdownMenuContent align="end" className="resource-actions">
            <DropdownMenuItem variant="destructive" disabled={occupied} aria-label={'删除网络 '+network.name}
              aria-describedby={occupied?'remove-network-'+network.id:undefined}
              onClick={()=>{deleting.current=true}}><Trash2/>删除网络</DropdownMenuItem>
            {occupied && <p id={'remove-network-'+network.id}>移除所有节点后才能删除网络。</p>}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </TableCell>
  </TableRow>
}

export function Networks({networks, current, select, create, configure, remove, openResource, importNetwork}:NetworksProps) {
  const [search,setSearch]=useListState('query','')
  const query = search.trim().toLowerCase()
  const visible = !query ? networks : networks.filter(n=>n.name.toLowerCase().includes(query) || n.cidr.includes(query))
  const actions = <div className="fleet-actions">
    {!!networks.length && (networks.length>1 || search) && <InputGroup className="search">
      <InputGroupAddon align="inline-start"><Search/></InputGroupAddon>
      <InputGroupInput aria-label="筛选网络" value={search} onChange={e=>setSearch(e.target.value)} placeholder="网络名称或网段"/>
      {search && <InputGroupAddon align="inline-end">
        <InputGroupButton aria-label="清空网络搜索" onClick={()=>setSearch('')} size="icon-sm"><X/></InputGroupButton>
      </InputGroupAddon>}
    </InputGroup>}
    <Button variant="secondary" onClick={importNetwork}><FileInput/>导入网络</Button>
    <Button variant="default" onClick={create}><Plus/>新建网络</Button>
  </div>
  if (!networks.length) return (
    <Empty className="empty-state">
      <EmptyMedia variant="icon"><NetworkIcon/></EmptyMedia>
      <h1>创建第一个网络</h1>
      <p>设置虚拟网段和默认配置，接入 EasyTier 客户端。</p>
      {actions}
    </Empty>
  )
  return <section className="block-section">
    <div className="heading wrap">
      <h2>全部网络 <small>{query && visible.length+' / '}{networks.length}</small></h2>
      {actions}
    </div>
    <div className="table-wrap">
      <Table className="network-list" aria-label="全部网络">
        <TableHeader><TableRow>
          <TableHead>网络名称</TableHead><TableHead>IPv4 地址范围</TableHead><TableHead>新节点地址</TableHead>
          <TableHead>在线 / 总数</TableHead><TableHead>路由</TableHead><TableHead>服务</TableHead>
          <TableHead>防火墙规则</TableHead><TableHead>VPN 网络</TableHead><TableHead>操作</TableHead>
        </TableRow></TableHeader>
        <TableBody>
          {visible.map(network=><NetworkRow key={network.id} network={network} current={current}
            select={select} configure={configure} remove={remove} openResource={openResource}/>)}
          {!visible.length && <TableRow><TableCell colSpan={9}><p className="py-6 text-center muted">
            <span role="status">没有匹配的网络</span> <TableAction action="clearSearch" onClick={()=>setSearch('')}/>
          </p></TableCell></TableRow>}
        </TableBody>
      </Table>
    </div>
  </section>
}
