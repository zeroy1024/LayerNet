import {useListState} from '@/hooks/use-list-history'
import type {Deployment} from '@/lib/policy/deployment'
import {NetworkAttention} from '@/components/network-attention'
import {useState} from 'react'
import {useQuery} from '@tanstack/react-query'
import {CircleAlert, Activity as ActivityIcon, Search, X} from 'lucide-react'
import {message, type Network} from '@/api'
import {eventsOptions, historyOptions} from '@/queries/networks'
import {
  Alert, Button, Empty, EmptyHeader, EmptyTitle, EmptyMedia, AlertDescription, ToggleGroup,
  ToggleGroupItem, InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput,
} from '@/components/ui'
import {Header} from '@/components/feature-header'
import {eventRows, versionRows, type EventFilter} from './filter'
import {EventTable, VersionTable} from './tables'
import {deferred,LoadingBoundary} from '@/components/deferred'

const Restore=deferred(async()=>(await import('./restore')).Restore,props=>props.onClosed(false))

type Props={
  network:Network
  focus?:string
  clearFocus:()=>void
  section:string
  refresh:(delivery?:Deployment)=>void
  eventFilter:EventFilter
  onEventFilter:(next:EventFilter)=>void
  showDetail:(id:string)=>void
  openPath:(from:string,to:string)=>void
  stale:boolean
}

const eventFilters:{value:EventFilter;label:string}[]=[
  {value:'events',label:'全部'},
  {value:'alerts',label:'异常告警'},
  {value:'audit',label:'操作记录'},
]

export function Activity({network,refresh,section,focus,clearFocus,eventFilter,onEventFilter,showDetail,openPath,stale}:Props){
  const [rev,setRev]=useState<number>()
  const [notice,setNotice]=useState('')
  const [search,setSearch]=useListState('query','')
  const versions=section==='versions'
  const tab:EventFilter=versions?'events':eventFilter
  const alerts=tab==='alerts'
  const events=useQuery({...eventsOptions(network),enabled:!versions})
  const history=useQuery({...historyOptions(network),enabled:versions})
  const query=versions?history:events
  const needle=search.trim().toLowerCase()
  const records=events.data?.events??[]
  const {byId,rows,alertCount}=eventRows(network,focus?records.filter(e=>e.node_id===focus):records,tab,needle)
  const snapshots=history.data?.versions??[]
  const revisions=versionRows(snapshots,needle)
  const target=versions && focus?snapshots.find(v=>'v'+v.revision===focus):undefined
  const count=versions?revisions.length:rows.length
  const title=versions?'配置版本':alerts?'异常与恢复记录':tab==='audit'?'操作记录':'事件与日志'
  const help=versions?'保留最近 200 个版本，可比较变更后恢复。':
    alerts?'最近 300 条事件中的掉线、失败、通信质量异常、恢复与观测结束记录，节点状态按当前数据展示':
    tab==='audit'?'最近 300 条事件中的配置变更和管理操作':'最近 300 条网络事件与管理日志，按发生时间倒序排列'
  return <>
    {!focus && !versions && tab!=='audit' && <NetworkAttention network={network} events={events.data?.events}
      showDetail={showDetail} openPath={openPath} stale={stale}/>}
    <Header title={title} count={query.data?count:undefined} note={versions?'当前 v'+network.revision:undefined} help={help}>
      {!versions && <ToggleGroup className="select-group" aria-label="事件类型" value={[tab]} spacing={1}
        onValueChange={([next])=>{if(next)onEventFilter(next as EventFilter)}}>
        {eventFilters.map(item=><ToggleGroupItem key={item.value} value={item.value}>
          {item.label}{item.value==='alerts' && alertCount>0 && <small className="ml-1">{alertCount} 条</small>}
        </ToggleGroupItem>)}
      </ToggleGroup>}
      {(search || count>0) && <InputGroup className="resource-search">
        <InputGroupAddon align="inline-start"><Search aria-hidden/></InputGroupAddon>
        <InputGroupInput aria-label={'搜索'+title} placeholder={versions?'版本或变更':'节点、IP 或详情'}
          value={search} onChange={e=>setSearch(e.target.value)}/>
        {search && <InputGroupAddon align="inline-end"><InputGroupButton size="icon-sm" aria-label="清除搜索" onClick={()=>setSearch('')}><X/></InputGroupButton></InputGroupAddon>}
      </InputGroup>}
    </Header>
    {focus && query.data && <div className="related-scope">
      <span role="status">{!versions?'关联节点 · '+(byId.get(focus)?.name??'节点已移除或不存在'):
        !target?'所选版本已不在最近的配置记录中。':revisions.includes(target)?'已标出 v'+target.revision:
          '当前筛选未包含 v'+target.revision}</span>
      <Button variant="link" onClick={clearFocus}>{versions?'取消标记':'查看全部节点'}</Button>
    </div>}
    {notice&&<p role="status" className="notice-row">{notice}</p>}
    <div id="activity-list" aria-busy={query.isFetching}>
      {query.error&&<Alert variant="destructive"><CircleAlert/><AlertDescription>
        {message(query.error)}{query.data&&' 显示上次读取的记录。'}
        <Button variant="link" disabled={query.isFetching} onClick={()=>void query.refetch()}>重试</Button>
      </AlertDescription></Alert>}
      {query.isPending?<p role="status">正在读取{versions?'版本':'事件'}…</p>:
      versions&&revisions.length?<VersionTable network={network} revisions={revisions} target={target?.revision} compare={setRev}/>:!versions&&rows.length?
        <EventTable network={network} rows={rows} byId={byId} alerts={alerts} showDetail={showDetail}/>:
        !query.error&&<Empty><EmptyHeader><EmptyMedia variant="icon"><ActivityIcon/></EmptyMedia>
          <EmptyTitle>{needle?'没有匹配的记录':'暂无'+title}</EmptyTitle></EmptyHeader>
          {needle&&<Button variant="outline" onClick={()=>setSearch('')}>显示全部</Button>}
        </Empty>}
    </div>
    {versions&&!!revisions.length&&<p className="hint mt-4">节点清单变化的版本仅供查看。恢复其他版本前请核对地址范围和受影响的节点。</p>}
    {rev!==undefined&&<LoadingBoundary fallback={<p className="sr-only" role="status">正在加载操作面板…</p>}>
      <Restore network={network} rev={rev} onClosed={(restored,delivery)=>{
        setRev(undefined)
        if(restored){setNotice('已恢复 v'+rev+' 的设置。');refresh(delivery)}
      }}/>
    </LoadingBoundary>}
  </>
}
