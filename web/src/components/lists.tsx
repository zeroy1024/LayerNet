import { useEffect, useMemo, useRef, useState, type MouseEvent } from 'react'
import { useQuery } from '@tanstack/react-query'
import {
  Ban, Check, ChevronRight, Circle, CircleAlert, Ellipsis, FileInput, GitBranch, Hexagon, KeyRound,
  Network as NetworkIcon, Pencil, Plus, Route, Search, Settings2, ShieldCheck, Trash2, Waypoints, X,
} from 'lucide-react'
import type { Coordinator, Network, NetworkNode } from '../api'
import { policyApi, type Policy } from '../policy'
import { useTelemetry } from '@/lib/runtime'
import { directCounts, nodeInfo, nodeSummary, type NodeInfo } from '@/lib/node-info'
import { addressCapacity } from '@/lib/network-fields'
import {
  Alert, AlertDescription, Badge, Breadcrumb, BreadcrumbItem, BreadcrumbLink, BreadcrumbList,
  BreadcrumbPage, BreadcrumbSeparator, Button, Checkbox, DropdownMenu, DropdownMenuContent, DropdownMenuItem,
  DropdownMenuTrigger, Empty, EmptyMedia, InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput,
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue, Table, TableHeader, TableHead, TableBody,
  TableRow, TableCell, HintTrigger, Tooltip, TooltipTrigger, TooltipContent,
} from '@/components/ui'
import { NetworkStats, State } from './status'
import { NodeDetail } from './node-detail'
import { BatchConfig } from './batch-config'
import '../nodes.css'

interface NetworksProps {
  networks: Network[]
  current?: Network
  select: (network: Network) => void
  create: () => void
  importNetwork: () => void
  configure: (network: Network) => void
  remove: (network: Network) => void
  openResource: (view:'nodes'|'routes'|'services'|'firewall'|'vpn'|'network', networkId:string, section?:'allocation')=>void
}

function policyQuery(network:Network) {
  return {
    queryKey:['policy',network.id,network.revision],
    queryFn:()=>policyApi.read(network),
    staleTime:Infinity, retry:false,
  }
}

function needsAttention(node: NetworkNode) {
  return !node.revoked && (node.state==='error' || node.state==='offline')
}

function ResourceCount({name,label,title=label,count,visit}:{
  name:string; label:string; title?:string; count?:number; visit:()=>void
}) {
  return <TableCell data-label={label} data-kind="resource">
    {count ? <Button variant="link" aria-label={name+' '+label+' '+count} data-title={title}
      onClick={visit}>{count}</Button> : <span className="muted" data-title={title}>{count ?? '—'}</span>}
  </TableCell>
}

function NetworkRow({network, current, select, configure, remove, openResource}: {
  network:Network
} & Pick<NetworksProps,'current'|'select'|'configure'|'remove'|'openResource'>) {
  const summary = network.resources
  const deleting = useRef(false)
  const occupied = network.nodes.length>0
  const attention = network.nodes.filter(needsAttention).length
  const waiting = network.nodes.filter(n=>n.state==='waiting').length
  const used = summary && network.nodes.length+summary.devices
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
        <TooltipContent>{network.nodes.length} 个节点和 {used-network.nodes.length} 台直属 VPN 设备共用网段，独立 VPN 地址池另计。</TooltipContent>
      </Tooltip>}
    </TableCell>
    <TableCell data-label="新节点地址">{summary ?
      <Button variant="link" className="allocation-link" aria-label={'查看 '+network.name+' 的地址管理'}
        onClick={()=>openResource('network',network.id,'allocation')}>
        {network.client_dhcp ? '客户端 DHCP' : summary.automatic===false ? '手动指定' : '自动分配'}<ChevronRight/>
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
        <Button variant="link" onClick={()=>configure(network)}>设置</Button>
        <DropdownMenu onOpenChangeComplete={open=>{
          if (!open && deleting.current) {
            deleting.current = false
            if (!occupied) remove(network)
          }
        }}>
          <DropdownMenuTrigger render={<Button variant="ghost" size="icon" aria-label={'网络操作 '+network.name}/>}>
            <Ellipsis/>
          </DropdownMenuTrigger>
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
  const [search,setSearch] = useState('')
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
            <span role="status">没有匹配的网络</span> <Button variant="link" onClick={()=>setSearch('')}>清空搜索</Button>
          </p></TableCell></TableRow>}
        </TableBody>
      </Table>
    </div>
  </section>
}

export interface NodesProps {
  coordinator?: Coordinator
  network: Network
  initialStatus?: 'waiting'
  focus?: string
  vpnFocus?: boolean
  overviewError?: string
  openPortal: (id:string)=>void
  openVpnNetwork: (id:string,focus?:string,section?:string)=>void
  detail?: string
  showDetail: (id?: string) => void
  open: (node: NetworkNode) => void
  create: () => void
  allNetworks: () => void
  remove: (node:NetworkNode) => void
  rotate: (node:NetworkNode) => void
  revoke?: (node:NetworkNode) => void
  onSuccess: (text:string) => void
  openResource: (view:'routes'|'services'|'firewall'|'vpn'|'connections', networkId:string, nodeId:string, section?:'traffic'|'receive'|'exit'|'consumers'|'socks5')=>void
}

const statuses = {
  all:'全部状态', attention:'需要关注', online:'在线', offline:'离线', waiting:'待接入', revoked:'已撤销授权',
  applied:'已同步', pending:'同步中', error:'同步失败', observing:'待接管', custom:'有独立配置',
}
type Status = keyof typeof statuses
function matchesStatus(n:NetworkNode, status:Status, info?:Pick<NodeInfo,'custom'>) {
  if (status==='all') return true
  if (status==='revoked') return !!n.revoked
  if (n.revoked) return false
  if (status==='attention') return needsAttention(n)
  if (status==='online') return n.online
  if (status==='observing') return n.observing
  if (status==='custom') return !!info?.custom.length
  if (status==='applied') return !n.observing && n.state==='applied' && n.applied_revision===n.revision
  return n.state===status
}

const symbols = {
  '普通节点':Hexagon, '子网网关':Route, 'VPN 网关':ShieldCheck, '子网及 VPN 网关':Waypoints,
}

type MenuProps = Pick<NodesProps,'rotate'|'revoke'|'remove'> & {node:NetworkNode}

function MemberMenu({node,rotate,revoke,remove}:MenuProps) {
  const action = useRef<'remove'|'rotate'|'revoke'|null>(null)
  const rotateLabel = node.revoked ? '重新授权' : '轮换管理凭据'
  return <DropdownMenu onOpenChangeComplete={expanded=>{
    if (expanded || !action.current) return
    const next = action.current
    action.current = null
    if (next==='revoke') { if (!node.revoked) revoke?.(node) }
    else if (!node.online) (next==='rotate' ? rotate : remove)(node)
  }}>
    <DropdownMenuTrigger render={<Button variant="ghost" size="icon" aria-label={'节点操作 '+node.name}/>}>
      <Ellipsis/>
    </DropdownMenuTrigger>
    <DropdownMenuContent align="end" className="resource-actions">
      <DropdownMenuItem variant={node.revoked?'default':'destructive'} disabled={node.online} aria-label={rotateLabel+' '+node.name}
        aria-describedby={node.online?'offline-'+node.id:undefined}
        onClick={()=>{action.current='rotate'}}><KeyRound/>{rotateLabel}</DropdownMenuItem>
      {revoke && !node.revoked && <DropdownMenuItem variant="destructive" aria-label={'撤销授权 '+node.name}
        onClick={()=>{action.current='revoke'}}><Ban/>撤销授权</DropdownMenuItem>}
      <DropdownMenuItem variant="destructive" disabled={node.online} aria-label={'删除节点 '+node.name}
        aria-describedby={node.online?'offline-'+node.id:undefined}
        onClick={()=>{action.current='remove'}}><Trash2/>删除节点</DropdownMenuItem>
      {node.online && <p id={'offline-'+node.id}>节点断开后才能轮换凭据或删除。</p>}
    </DropdownMenuContent>
  </DropdownMenu>
}

function MemberRow({network, node, info, direct, open, openResource, rotate, revoke, remove, waitingView, focus, selected, showDetail, checked, onToggleSelect}: {
  node:NetworkNode; info?:Pick<NodeInfo,'role'|'custom'> & Partial<NodeInfo>; direct?:number; waitingView:boolean; selected:boolean
  checked:boolean; onToggleSelect:(checked:boolean)=>void
} & Pick<NodesProps,'network'|'open'|'openResource'|'rotate'|'revoke'|'remove'|'focus'|'showDetail'>) {
  const row = useRef<HTMLTableRowElement>(null)
  const highlighted = focus===node.id
  useEffect(()=>{
    if (highlighted || selected) row.current?.scrollIntoView({block:'nearest'})
  },[highlighted,selected])
  function onRowClick(e: MouseEvent<HTMLTableRowElement>) {
    if (!(e.target instanceof Element) || !e.currentTarget.contains(e.target) ||
      e.target.closest('button,a,input,label,[role=checkbox],[data-kind=resource],[data-kind=actions],.node-origin')) return
    showDetail(node.id)
  }
  const Icon = info ? symbols[info.role] : Hexagon
  const count = info?.custom.length
  const resources = [
    {view:'routes',label:'路由',count:info?.routes},
    {view:'services',label:'服务',count:info?.services},
    {view:'firewall',label:'防火墙',count:info?.firewall},
    {view:'connections',label:'直连',count:direct},
  ] as const
  return <TableRow ref={row} className="node-row" data-result={highlighted || undefined} data-selected={selected || undefined} onClick={onRowClick}>
    <TableCell data-label="节点名称" data-kind="title">
      <div className="node-select-row">
        <Checkbox aria-label={'选择节点 '+node.name} checked={checked} onCheckedChange={onToggleSelect}/>
        <Button variant="ghost" className="row-label" aria-label={node.name} aria-describedby={'role-'+node.id}
          aria-description="查看节点详情" onClick={()=>showDetail(node.id)}>
          <span className="avatar" data-role={info?.role}><Icon/></span>
          <span className="node-identity">
            <strong>{node.name}</strong>
            <small id={'role-'+node.id}>{info?.role ?? '—'}</small>
          </span>
        </Button>
      </div>
    </TableCell>
    <TableCell data-label="状态" data-kind="presence">
      <div className="node-presence">
        {!node.revoked && (node.online || node.observing) && <span className={'status '+(node.online?'green':'muted')}>
          <Circle className="dot"/>{node.online ? '在线' : '未连接'}
        </span>}
        <State node={node}/>
      </div>
    </TableCell>
    <TableCell data-label={waitingView?'预留 IPv4':'虚拟 IPv4'} className="mono">{waitingView ? (node.reserved_ip ?? node.ip) : node.ip}</TableCell>
    <TableCell data-label="配置来源">
      {!info ? '—' : <Tooltip>
        <HintTrigger className="node-origin">
          {count ? <><Settings2/>覆盖 {count} 项</> : <><GitBranch/>全部继承</>}
        </HintTrigger>
        <TooltipContent>{count ? '节点独立配置 · '+info.custom.join('、') : '节点配置随网络默认值更新'}</TooltipContent>
      </Tooltip>}
    </TableCell>
    {!waitingView && resources.map(({view,label,count})=>
      <ResourceCount key={view} name={node.name} label={label} count={count}
        visit={()=>openResource(view,network.id,node.id)}/>
    )}
    <TableCell data-label="操作" data-kind="actions">
      <div className="entity-actions">
        <Tooltip>
          <TooltipTrigger render={<Button variant="ghost" size="icon" aria-label="配置" onClick={()=>open(node)}/>}>
            <Pencil/>
          </TooltipTrigger>
          <TooltipContent>节点配置</TooltipContent>
        </Tooltip>
        {waitingView && <Button variant="destructive" disabled={node.online} aria-label={'轮换凭据 '+node.name}
          onClick={()=>rotate(node)}><KeyRound/>轮换凭据</Button>}
        <MemberMenu node={node} rotate={rotate} revoke={revoke} remove={remove}/>
      </div>
    </TableCell>
  </TableRow>
}

export function Nodes({coordinator, network, initialStatus, open, create, allNetworks, remove, rotate, revoke, onSuccess, openResource, focus, detail, showDetail,
  openPortal,openVpnNetwork,vpnFocus,overviewError}:NodesProps) {
  const [search, setSearch] = useState('')
  const filter = initialStatus ?? (focus==='issues' ? 'attention' : focus==='applied' || focus==='online' ? focus : undefined)
  const [status, setStatus] = useState<Status>(filter??'all')
  const [selectedIds, setSelectedIds] = useState<string[]>([])
  // Keep the original selection and policy for the life of the editor. New
  // revisions and query errors block Publish without unmounting the draft.
  const [batch, setBatch] = useState<{nodes:NetworkNode[];policy:Policy}>()
  const members = network.nodes
  const selected = members.find(n=>n.id===detail)
  const online = members.filter(n=>n.online).length
  const attention = members.filter(needsAttention).length
  const waitingCount = members.filter(n=>n.state==='waiting').length
  const waitingView = status==='waiting'
  const policy = useQuery({...policyQuery(network),enabled:members.length>0})
  const showStats = (!waitingView && online>0) || !!selected?.online
  const telemetry = useTelemetry(network,showStats)
  const readings = telemetry.data
  const details = useMemo(()=>policy.isSuccess ? nodeInfo(network.nodes,policy.data) : undefined,
    [network.nodes,policy.isSuccess,policy.data])
  const summaries = useMemo(()=>network.resources && !details ?
    new Map(members.map(n=>[n.id,nodeSummary(n,network.resources!)])) : details,
    [network.resources,members,details])
  const direct = useMemo(()=>directCounts(network.nodes,readings),[network.nodes,readings])
  const missingPolicy = !!policy.error
  const missingStats = showStats && !!telemetry.error
  const feedback = (missingPolicy || missingStats) && <Alert variant="destructive" className="mb-3"><CircleAlert/><AlertDescription>
    {missingPolicy && missingStats ? '节点资源和连接统计' : missingPolicy ? '节点资源' : '连接统计'}暂不可用。
    <Button variant="link" aria-label="重试读取节点资源"
      disabled={missingPolicy && policy.isFetching || missingStats && telemetry.isFetching}
      onClick={()=>{
        if (missingPolicy) void policy.refetch()
        if (missingStats) void telemetry.refetch()
      }}>重试</Button>
  </AlertDescription></Alert>
  const query = search.toLowerCase().trim()
  const results = members.filter(n=>!query || n.name.toLowerCase().includes(query) || n.ip.includes(query) ||
    (n.reserved_ip?.includes(query) ?? false) || summaries?.get(n.id)?.role.toLowerCase().includes(query))
  const matching = (id:Status)=>results.filter(n=>matchesStatus(n,id,summaries?.get(n.id)))
  const nodes = matching(status)
  const inspecting = detail !== undefined
  const detailBase = inspecting ? {
    network, onSuccess, enroll:create,
    unavailable:overviewError ?? (policy.isError ? '无法读取节点配置。' : policy.isPending ? '正在读取节点配置…' : undefined),
    retryPolicy:!overviewError && policy.isError && !policy.isFetching ? ()=>void policy.refetch() : undefined,
  } : undefined
  const activePool = nodes.some(n=>n.id===detail) ? nodes : members
  const activeIndex = selected ? activePool.findIndex(n=>n.id===selected.id) : -1
  const prevNode = activeIndex > 0 ? activePool[activeIndex - 1] : undefined
  const nextNode = activeIndex >= 0 && activeIndex < activePool.length - 1 ? activePool[activeIndex + 1] : undefined
  const liveIds = new Set(members.map(n=>n.id))
  const picked = selectedIds.filter(id=>liveIds.has(id))
  const pickedSet = new Set(picked)
  const pickedNodes = members.filter(n=>pickedSet.has(n.id))
  const visibleSelectedCount = nodes.filter(n=>pickedSet.has(n.id)).length
  const allVisibleSelected = nodes.length > 0 && visibleSelectedCount === nodes.length
  const someVisibleSelected = visibleSelectedCount > 0 && !allVisibleSelected

  function toggleAllVisible(checked:boolean) {
    const visibleIds = nodes.map(n=>n.id)
    setSelectedIds(prev => {
      const next = new Set(prev.filter(id=>liveIds.has(id)))
      for (const id of visibleIds) {
        if (checked) next.add(id)
        else next.delete(id)
      }
      return [...next]
    })
  }

  function toggleNode(id:string, checked:boolean) {
    setSelectedIds(prev => {
      const next = new Set(prev.filter(x=>liveIds.has(x)))
      if (checked) next.add(id)
      else next.delete(id)
      return [...next]
    })
  }

  const add = <Button variant="default" onClick={create}><Plus/>接入节点</Button>
  return <div className="nodes-workspace" data-inspecting={inspecting || undefined}>
  <section className="block-section nodes-main">
    <div className="heading wrap node-toolbar">
      <div className="node-context">
        <Breadcrumb aria-label="网络层级" className="node-heading">
          <BreadcrumbList>
            <BreadcrumbItem><BreadcrumbLink render={<Button variant="link" onClick={allNetworks} aria-label="返回全部网络"/>}>全部网络</BreadcrumbLink></BreadcrumbItem>
            <BreadcrumbSeparator/>
            <BreadcrumbItem>
              <h2><BreadcrumbPage>{network.name}</BreadcrumbPage><span className="sr-only"> 网络内节点</span></h2>
            </BreadcrumbItem>
          </BreadcrumbList>
        </Breadcrumb>
        <div className="node-summary">
          <span>{network.cidr}</span>
          <span>{online} / {members.length} 在线</span>
        </div>
      </div>
      <div className="node-actions">
        {(attention>0 || waitingCount>0) && <div className="node-filters">
          {!!attention && <Button variant="secondary" aria-pressed={status==='attention'}
            onClick={()=>{setSearch('');setStatus(status==='attention'?'all':'attention')}}>
            {status==='attention' ? <Check aria-hidden/> : <CircleAlert aria-hidden/>}{attention} 个需要关注
          </Button>}
          {!!waitingCount && <Button variant="secondary" className="node-waiting-pill" aria-pressed={status==='waiting'}
            onClick={()=>{setSearch('');setStatus(status==='waiting'?'all':'waiting')}}>
            {status==='waiting' ? <Check aria-hidden/> : <KeyRound aria-hidden/>}{waitingCount} 个待接入
          </Button>}
        </div>}
        {members.length>0 && <>
          <InputGroup className="search">
            <InputGroupAddon align="inline-start"><Search/></InputGroupAddon>
            <InputGroupInput aria-label="搜索节点" value={search} onChange={event=>setSearch(event.target.value)}
              placeholder="名称、IP 或角色"/>
            {search && <InputGroupAddon align="inline-end">
              <InputGroupButton aria-label="清空节点搜索" onClick={()=>setSearch('')} size="icon-sm"><X/></InputGroupButton>
            </InputGroupAddon>}
          </InputGroup>
          <Select<Status> value={status} items={statuses} onValueChange={next=>{if(next)setStatus(next)}}>
            <SelectTrigger aria-label="节点状态"><SelectValue/></SelectTrigger>
            <SelectContent>{(Object.keys(statuses) as Status[]).filter(id=>id!=='revoked' || !!revoke || members.some(n=>n.revoked)).map(id=>
              <SelectItem key={id} value={id} aria-label={statuses[id]} disabled={id==='custom' && !details}>
                {statuses[id]} <small className="ml-auto tabular-nums">{id==='custom' && !details ? '—' : matching(id).length}</small>
              </SelectItem>)}</SelectContent>
          </Select>
        </>}
        {!!members.length && add}
      </div>
    </div>
    {focus && !filter && !members.some(n=>n.id===focus) && <p className="notice-row mb-4" role="status">
      当前网络中已找不到所选节点。
    </p>}
    {!members.length ? <Empty className="empty-nodes">
      <EmptyMedia variant="icon"><Hexagon/></EmptyMedia>
      <h3>还没有节点</h3>
      {add}
    </Empty> : <>
      {waitingView && waitingCount>0 && <p className="hint mb-4">
        在 EasyTier 客户端填入已保存的管理地址。地址遗失时可轮换凭据，旧地址将失效。
      </p>}
      {feedback}
      <div className="table-wrap">
        <Table className="node-list" aria-label="网络内节点">
          <TableHeader><TableRow>
            <TableHead>
              <div className="node-select-row">
                <Checkbox aria-label="全选当前列表节点" checked={allVisibleSelected}
                  indeterminate={someVisibleSelected} disabled={!nodes.length}
                  onCheckedChange={toggleAllVisible}/>
                <span>节点名称</span>
              </div>
            </TableHead>
            <TableHead>状态</TableHead>
            <TableHead>{waitingView?'预留 IPv4':'虚拟 IPv4'}</TableHead>
            <TableHead>配置来源</TableHead>
            {!waitingView && <>
              <TableHead>路由</TableHead>
              <TableHead><Tooltip><HintTrigger>服务</HintTrigger>
                <TooltipContent>关联此节点的监听和转发目标，包括通过已启用路由访问的目标。</TooltipContent></Tooltip></TableHead>
              <TableHead><Tooltip><HintTrigger>防火墙</HintTrigger>
                <TooltipContent>来源或目标包含此节点、关联子网或 VPN 设备的规则，含所有地址。</TooltipContent></Tooltip></TableHead>
              <TableHead><Tooltip><HintTrigger>直连</HintTrigger>
                <TooltipContent>已上报的直连节点数。</TooltipContent></Tooltip></TableHead>
            </>}
            <TableHead>操作</TableHead>
          </TableRow></TableHeader>
          <TableBody>
            {nodes.map(node=><MemberRow key={node.id} node={node} network={network} info={summaries?.get(node.id)}
              direct={direct.get(node.id)} waitingView={waitingView} focus={focus} selected={detail===node.id}
              open={open} openResource={openResource}
              rotate={rotate} revoke={revoke} remove={remove} showDetail={showDetail}
              checked={pickedSet.has(node.id)} onToggleSelect={checked=>toggleNode(node.id,checked)}/>)}
            {!nodes.length && <TableRow><TableCell colSpan={waitingView?5:9}><p className="py-6 text-center muted">
              <span role="status">{status==='custom' && !details ? '等待读取节点配置' :
                status==='attention' && !query?'当前没有离线或同步失败的节点':
                status==='waiting' && !query?'当前没有待接入的节点':'没有匹配的节点'}</span> <Button variant="link" onClick={()=>{setSearch('');setStatus('all')}}>
                {status==='all' ? '清空搜索' : '清除筛选'}
              </Button>
            </p></TableCell></TableRow>}
          </TableBody>
        </Table>
      </div>
      {(policy.isPending || !!query || status!=='all') && <div className="split-line node-foot">
        <span role="status">显示 {nodes.length} / {members.length} 个节点</span>
        {policy.isPending && <span role="status">{policy.isPaused ? '等待网络恢复…' : '正在读取节点资源…'}</span>}
        {!!nodes.length && (!!query || status!=='all') && <Button variant="link" onClick={()=>{setSearch('');setStatus('all')}}>清除筛选</Button>}
      </div>}
      {pickedNodes.length > 0 && <div className="batch-bar floating-bar" role="status">
        <span className="floating-bar-status"><Circle aria-hidden className="dot blue"/>已选 <strong>{pickedNodes.length}</strong> 台节点</span>
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <Button variant="ghost" onClick={()=>setSelectedIds([])}>取消选择</Button>
          <Button disabled={!policy.isSuccess} onClick={()=>{
            if (policy.isSuccess) setBatch({nodes:pickedNodes,policy:policy.data})
          }}><Settings2/>批量修改覆盖配置</Button>
        </div>
      </div>}
    </>}
    {batch && <BatchConfig nodes={batch.nodes} scope={{
      network, policy:batch.policy, onSuccess, enroll:create,
      unavailable:policy.isError ? '无法读取节点配置。' : policy.isPending ? '正在读取节点配置…' : undefined,
      retryPolicy:policy.isError && !policy.isFetching ? ()=>void policy.refetch() : undefined,
    }} onClose={()=>setBatch(undefined)} onPublished={()=>setSelectedIds([])}/>}
  </section>
  {inspecting && <>
    <div className="node-inspector-scrim" aria-hidden="true" onClick={()=>showDetail()}/>
    <NodeDetail coordinator={coordinator} network={network} node={selected} info={selected ? details?.get(selected.id) : undefined}
      policy={policy.isSuccess ? policy.data : undefined} policyScope={detailBase} readings={readings} open={open} openResource={openResource}
      rotate={rotate} onSuccess={onSuccess} prevNode={prevNode} nextNode={nextNode}
      direct={detail ? direct.get(detail) : undefined} showDetail={showDetail} feedback={feedback}
      vpnFocus={vpnFocus} openPortal={openPortal} openVpnNetwork={openVpnNetwork}
      menu={selected && <MemberMenu key={selected.id} node={selected} rotate={rotate} revoke={revoke} remove={remove}/>}/>
  </>}
  </div>
}
