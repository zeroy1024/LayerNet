import {useCompactLayout} from '@/hooks/use-compact-layout'
import {useListState,useSelectedNodes,useRestoringList} from '@/hooks/use-list-history'
import {TableAction,revealTableControl} from '@/components/table-action'
import {useCallback, useMemo, useState} from 'react'
import {useQuery} from '@tanstack/react-query'
import {Check, Circle, CircleAlert, Hexagon, KeyRound, Plus, Search, Settings2, X} from 'lucide-react'
import type {NetworkNode} from '@/api'
import type {Policy} from '@/policy'
import {policyOptions} from '@/queries/policy'
import {useTelemetry} from '@/queries/telemetry'
import {directCounts, nodeInfo, nodeSummary} from '@/lib/node-info'
import {
  Alert, AlertDescription, Breadcrumb, BreadcrumbItem, BreadcrumbLink, BreadcrumbList,
  BreadcrumbPage, BreadcrumbSeparator, Button, Checkbox, Empty, EmptyMedia, InputGroup,
  InputGroupAddon, InputGroupButton, InputGroupInput, Select, SelectContent, SelectItem,
  SelectTrigger, SelectValue, Table, TableHeader, TableHead, TableBody, TableRow, TableCell,
  HintTrigger, Tooltip, TooltipContent,
} from '@/components/ui'
import {NodeDetail} from './node-detail'
import {SelectedNodes} from './selected-nodes'
import {BatchConfig} from './batch-config'
import type {NodesProps} from './node-types'
import {MemberMenu, MemberRow} from './member-row'
import {nodeResults, nodeSelection, changeSelection, neighbors, needsAttention, statuses, type Status} from '@/lib/node-list'

export function Nodes({gateway, network, initialStatus, open, create, allNetworks, remove, rotate, revoke, onSuccess, openResource, focus, detail, showDetail,
  openVpnNetwork,vpnFocus,overviewError,retryOverview}:NodesProps) {
  const compact=useCompactLayout()
  const restoring=useRestoringList()
  const [expanded,setExpanded]=useListState('expandedNodes',[])
  const expandedNodes=useMemo(()=>new Set(expanded),[expanded])
  const expandNode=useCallback((id:string)=>{
    setExpanded(ids=>ids.includes(id)?ids.filter(key=>key!==id):[...ids,id])
  },[setExpanded])
  const [search,setSearch]=useListState('query','')
  const filter = initialStatus ?? (focus==='issues' ? 'attention' : focus==='applied' || focus==='online' ? focus : undefined)
  const [status, setStatus] = useListState('nodeStatus',filter??'all')
  const [reviewSelection,setReviewSelection]=useState(false)
  const [selectedIds, setSelectedIds] = useSelectedNodes()
  // Keep the original selection and policy for the life of the editor. New
  // revisions and query errors block Publish without unmounting the draft.
  const [batch, setBatch] = useState<{nodes:NetworkNode[];policy:Policy;hiddenCount:number}>()
  const members = network.nodes
  const selected = members.find(n=>n.id===detail)
  const online = members.filter(n=>n.online).length
  const attention = members.filter(needsAttention).length
  const waitingCount = members.filter(n=>n.state==='waiting').length
  const waitingView = status==='waiting'
  const policy = useQuery({...policyOptions(network),staleTime:Infinity,enabled:members.length>0})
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
  const {query,nodes,matching}=nodeResults(members,search,status,summaries)
  const inspecting = detail !== undefined
  const policyScope = {
    network, onSuccess, enroll:create,
    unavailable:overviewError ?? (policy.isError ? '无法读取节点配置。' : policy.isPending ? '正在读取节点配置…' : undefined),
    retryPolicy:overviewError ? retryOverview : policy.isError && !policy.isFetching ? ()=>void policy.refetch() : undefined,
  }
  const {prevNode,nextNode}=neighbors(members,nodes,detail)
  const {pickedSet,pickedNodes,allVisibleSelected,someVisibleSelected,visibleSelectedCount,hiddenCount}=nodeSelection(members,nodes,selectedIds)
  const toggleAllVisible=(checked:boolean)=>setSelectedIds(prev=>changeSelection(members,prev,nodes.map(n=>n.id),checked))
  const toggleNode=useCallback((id:string,checked:boolean)=>{
    setSelectedIds(prev=>changeSelection(members,prev,[id],checked))
  },[members])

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
      <div className="table-wrap" onClickCapture={revealTableControl} onFocusCapture={revealTableControl}>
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
            {!waitingView && !compact && <>
              <TableHead>路由</TableHead>
              <TableHead><Tooltip><HintTrigger>服务</HintTrigger>
                <TooltipContent>关联此节点的监听和转发目标，包括通过已启用路由访问的目标。</TooltipContent></Tooltip></TableHead>
              <TableHead><Tooltip><HintTrigger>防火墙</HintTrigger>
                <TooltipContent>来源或目标包含此节点、关联子网或 VPN 设备的规则，含所有地址。</TooltipContent></Tooltip></TableHead>
              <TableHead><Tooltip><HintTrigger>直连</HintTrigger>
                <TooltipContent>已上报的直连节点数。</TooltipContent></Tooltip></TableHead>
            </>}
            <TableHead>{compact && !waitingView?'操作和关联资源':'操作'}</TableHead>
          </TableRow></TableHeader>
          <TableBody>
            {nodes.map(node=><MemberRow key={node.id} node={node} network={network} info={summaries?.get(node.id)}
              direct={direct.get(node.id)} waitingView={waitingView} focus={focus} selected={detail===node.id}
              open={open} openResource={openResource}
              rotate={rotate} revoke={revoke} remove={remove} showDetail={showDetail}
              restoring={restoring} compact={compact} expanded={expandedNodes.has(node.id)} expandNode={expandNode}
              checked={pickedSet.has(node.id)} onToggleSelect={toggleNode}/>)}
            {!nodes.length && <TableRow><TableCell colSpan={waitingView || compact?5:9}><p className="py-6 text-center muted">
              <span role="status">{status==='custom' && !details ? '等待读取节点配置' :
                status==='attention' && !query?'当前没有离线或同步失败的节点':
                status==='waiting' && !query?'当前没有待接入的节点':'没有匹配的节点'}</span> <TableAction action={status==='all'?'clearSearch':'clearFilter'} onClick={()=>{setSearch('');setStatus('all')}}/>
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
        <span className="floating-bar-status"><Circle aria-hidden className="dot blue"/>已选 <strong>{pickedNodes.length}</strong> 台节点{hiddenCount>0 && <>
          <span>· 可见 {visibleSelectedCount} 台 · 隐藏 {hiddenCount} 台</span>
          <Button variant="link" onClick={()=>setReviewSelection(true)}>查看已选</Button>
        </>}</span>
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <Button variant="ghost" onClick={()=>setSelectedIds([])}>取消选择</Button>
          <Button disabled={!!policyScope.unavailable || !policy.isSuccess} onClick={()=>{
            if (!policyScope.unavailable && policy.isSuccess) setBatch({nodes:pickedNodes,policy:policy.data,hiddenCount})
          }}><Settings2/>批量修改覆盖配置</Button>
        </div>
      </div>}
    </>}
    {reviewSelection && <SelectedNodes nodes={pickedNodes} visible={nodes}
      close={()=>setReviewSelection(false)} restrict={setSelectedIds}/>}
    {batch && <BatchConfig nodes={batch.nodes} hiddenCount={batch.hiddenCount} scope={{...policyScope,policy:batch.policy}} onClose={()=>setBatch(undefined)} onPublished={()=>setSelectedIds([])}/>}
  </section>
  {inspecting && <>
    <div className="node-inspector-scrim" aria-hidden="true" onClick={()=>showDetail()}/>
    {/* Keep the list's selection and filters. Actions and errors belong to one node. */}
    <NodeDetail key={detail} gateway={gateway} network={network} node={selected} info={selected ? details?.get(selected.id) : undefined}
      policy={policy.isSuccess ? policy.data : undefined} policyScope={policyScope} readings={readings} open={open} openResource={openResource}
      rotate={rotate} onSuccess={onSuccess} prevNode={prevNode} nextNode={nextNode}
      direct={detail ? direct.get(detail) : undefined} showDetail={showDetail} feedback={feedback}
      vpnFocus={vpnFocus} openVpnNetwork={openVpnNetwork}
      menu={selected && <MemberMenu key={selected.id} node={selected} rotate={rotate} revoke={revoke} remove={remove}/>}/>
  </>}
  </div>
}
