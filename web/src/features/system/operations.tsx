import {useSubmission} from '@/hooks/use-submission'
import {TableAction} from '@/components/table-action'
import {useTheme, setTheme, type Theme} from '@/hooks/use-theme'
import {useState, useEffect, useRef} from 'react'
import {preventRepeat,useReviewStep} from '@/hooks/use-review-step'
import {useCredentialWarning,useOverlay} from '@/hooks/use-overlay'
import {useQuery, useQueryClient} from '@tanstack/react-query'
import {
  CircleAlert, Activity as ActivityIcon, Check, ChevronRight, Copy, RotateCcw,
  Upload, Eye, EyeOff, Terminal, Search, Sun, Moon, Monitor, X,
} from 'lucide-react'
import {clientCommand,message,type Gateway,type Enrollment,type Network} from '@/api'
import {historyApi,importApi,type Snapshot,type Diff,type Imported} from '@/api/history'
import {eventsOptions,historyOptions,diffOptions} from '@/queries/networks'
import {inventoryChanged} from '@/queries/invalidation'
import type {Preview} from '@/policy'
import {snapshotLines as lines, routeRange, time} from '@/lib/policy/snapshot'
import {maxImportSize,maxImportFileSize,validName,parseDraft} from '@/features/import/import-schema'
import {networkHints} from '@/lib/network-fields'
import {vpnBindings} from '@/lib/vpn'
import {
  Alert, Badge, Button, Checkbox, Collapsible, CollapsibleTrigger, CollapsibleContent, Dialog,
  DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter, Empty, EmptyHeader,
  EmptyTitle, EmptyMedia, Field, FieldLabel, Input, Label, Sheet, SheetContent, SheetHeader,
  SheetTitle, SheetDescription, SheetFooter,
  Table, TableHeader,
  TableHead, TableBody, TableRow, TableCell, AlertDescription, Textarea,
  ToggleGroup, ToggleGroupItem,
  InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput,
  Tooltip, TooltipTrigger, TooltipContent, HelpTip,
  ScrollArea, ScrollPanel,
} from '@/components/ui'
import {Header} from '@/components/feature-header'
import {AffectedNodes, ReviewWarnings} from '@/components/review'
import {GatewaySettings} from './gateway'
import {ControllerStatus,SystemEvents} from './controller'
import {Account, MaintenancePage} from './maintenance'
import {State} from '@/components/status'
import {PeerSettings} from '@/components/configuration/peer-settings'
import {peerRows,peerPlan,type PeerRow} from '@/lib/policy/peers'

export type ImportSession = ReturnType<typeof useImportSession>
export type EventFilter = 'events'|'alerts'|'audit'
type Props = {
  view:'activity'|'import'|'system'
  section:string
  viewEvents?:()=>void
  eventFilter?:EventFilter
  onEventFilter?:(next:EventFilter)=>void
  showDetail?:(id:string)=>void
  network?:Network
  gateway?:Gateway
  refresh:()=>void
  importSession:ImportSession
}
const labels:Record<string,string>={online:'上线',offline:'断开',loss:'丢包超限',recovered:'链路恢复',change:'变更',applied:'同步',error:'失败',audit:'操作'}

function SnapshotRows({rows}:{rows:ReturnType<typeof lines>}) {
  return <dl className="ln-snapshot wrap-anywhere">
    {[...rows].map(([key,item])=><div key={key}><dt>{item.label}</dt><dd>{item.detail}</dd></div>)}
  </dl>
}

function Compare({data,rev,network}:{data:Diff;rev:number;network:Network}){
  const from=lines(data.current),to=lines(data.snapshot)
  const changes=[...new Set([...from.keys(),...to.keys()])].filter(k=>from.get(k)?.detail!==to.get(k)?.detail)
  const affected=data.preview?.affected ?? []
  if(rev===data.revision) return <>
    <div className="split-line"><strong className="wrap-anywhere">{data.snapshot.name}</strong><span className="sub">当前版本 · {data.snapshot.nodes.length} 个节点</span></div>
    <SnapshotRows rows={to}/>
    <section><h3>配置 JSON</h3><ScrollArea className="snapshot-source"><pre className="command">{JSON.stringify(data.snapshot,null,2)}</pre></ScrollArea></section>
  </>
  return <>
    <div className="split-line"><h3>当前 v{data.revision} → 目标 v{rev}</h3><span className="muted">{changes.length} 项差异</span></div>
    {data.blocked&&<Alert variant="destructive"><CircleAlert/><AlertDescription>{data.blocked}</AlertDescription></Alert>}
    {data.preview && <ReviewWarnings warnings={data.preview.warnings}/>}
    {data.preview&&changes.length>0&&<div className="notice-row">
      <p><strong>{affected.length?'将同步 '+affected.length+' 个节点':'无需同步节点'}</strong>　恢复会创建新版本，节点接入凭据保持不变。</p>
    </div>}
    {changes.length===0?<div className="notice-row">配置与当前版本一致。</div>:changes.map(k=>
      <div className="ln-diff" key={k}>
        <strong>{(to.get(k)||from.get(k))?.label}</strong>
        <div className="sub">当前　{from.get(k)?.detail??'无'}</div>
        <div className="blue">目标　{to.get(k)?.detail??'移除'}</div>
      </div>)}
    {data.preview && changes.length>0 && <AffectedNodes network={network} ids={affected} impacts={data.preview.impacts}/>}
    <section><h3>目标配置 JSON</h3><ScrollArea className="snapshot-source"><pre className="command">{JSON.stringify(data.snapshot,null,2)}</pre></ScrollArea></section>
  </>
}

function Restore({network,rev,onClosed}:{network:Network;rev:number;onClosed:(restored:boolean)=>void}){
  const {pending:saving,error,setError,begin,fail}=useSubmission<'restore'>()
  const [base]=useState(network.revision)
  const restored=useRef(false)
  const {rootProps,close}=useOverlay(()=>onClosed(restored.current),saving)
  const comparison=useQuery(diffOptions(network,rev,base))
  const {data,error:loadError}=comparison
  const stale=network.revision!==base || (!!data && data.revision!==base)
  // React Query can return cached data and a refetch error at the same time.
  const allowed=rootProps.open && comparison.isSuccess && comparison.fetchStatus==='idle'
    && !saving && !stale && !error && rev<base && data?.blocked===null && !!data.preview
    && JSON.stringify(data.snapshot)!==JSON.stringify(data.current)
  async function restore(){
    if(!allowed||!data||!begin('restore'))return
    try{
      await historyApi.restore(network,rev,data.revision)
      restored.current=true
      close()
    }catch(e){
      fail(e)
    }
  }
  return <Sheet {...rootProps}>
    <SheetContent showCloseButton={!saving}>
      <SheetHeader>
        <SheetTitle>{'配置版本 v'+rev}</SheetTitle>
        <SheetDescription className="sr-only">预览目标配置和受影响节点</SheetDescription>
      </SheetHeader>
      <ScrollPanel className="body-fields">
        {comparison.isFetching && <p role="status">正在读取版本…</p>}
        {!saving&&stale&&<Alert variant="destructive"><CircleAlert/><AlertDescription>
          当前版本已变更，请关闭后重新比较。
        </AlertDescription></Alert>}
        {data&&!loadError&&<Compare data={data} rev={rev} network={network}/>}
        {(error||loadError)&&<Alert variant="destructive"><CircleAlert/><AlertDescription>
          {error||message(loadError)}
          {!stale&&<Button variant="link" disabled={comparison.isFetching} onClick={()=>{
            setError('')
            void comparison.refetch()
          }}>重新比较</Button>}
        </AlertDescription></Alert>}
      </ScrollPanel>
      <SheetFooter>
        <Button variant="ghost" onClick={close} disabled={saving}>取消</Button>
        {rev<base&&<Button variant="destructive" disabled={!allowed} onClick={restore}>
          <RotateCcw/>{saving?'正在恢复…':'确认恢复'}
        </Button>}
      </SheetFooter>
    </SheetContent>
  </Sheet>
}

const eventFilters:{value:EventFilter;label:string}[]=[
  {value:'events',label:'全部'},
  {value:'alerts',label:'异常告警'},
  {value:'audit',label:'操作记录'},
]

function Activity({network,refresh,section,eventFilter='events',onEventFilter,showDetail}:
  Pick<Props,'section'|'refresh'|'eventFilter'|'onEventFilter'|'showDetail'> & {network:Network}){
  const [rev,setRev]=useState<number>()
  const [notice,setNotice]=useState('')
  const [search,setSearch]=useState('')
  const versions=section==='versions'
  const tab:EventFilter=versions?'events':eventFilter
  const alerts=tab==='alerts'
  const events=useQuery({...eventsOptions(network),enabled:!versions})
  const history=useQuery({...historyOptions(network),enabled:versions})
  const query=versions?history:events
  const needle=search.trim().toLowerCase()
  const byId=new Map(network.nodes.map(n=>[n.id,n]))
  const allEvents=events.data?.events??[]
  const isAlert=(e:{kind:string})=>['error','offline','loss','recovered'].includes(e.kind)
  const alertCount=allEvents.filter(isAlert).length
  const records=allEvents.filter(e=>tab==='audit'?['change','audit'].includes(e.kind):alerts?isAlert(e):true)
  const rows=needle?records.filter(e=>{
    const n=e.node_id?byId.get(e.node_id):undefined
    return [labels[e.kind]||e.kind,e.message,n?.ip,n?.name??(e.node_id?'已移除':network.name),time(e.at)]
      .some(value=>value?.toLowerCase().includes(needle))
  }):records
  const revisions=history.data?.versions.filter(v=>!needle||('v'+v.revision+' '+v.summary+' '+time(v.at)).toLowerCase().includes(needle))??[]
  const count=versions?revisions.length:rows.length
  const title=versions?'配置版本':alerts?'异常告警':tab==='audit'?'操作记录':'事件与日志'
  const help=versions?'保留最近 200 个版本，可比较变更后恢复。':
    alerts?'最近 300 条事件中的掉线、失败、丢包超限与恢复记录，节点状态按当前数据展示':
    tab==='audit'?'最近 300 条事件中的配置变更和管理操作':'最近 300 条网络事件与管理日志，按发生时间倒序排列'
  return <>
    <Header title={title} count={query.data?count:undefined} note={versions?'当前 v'+network.revision:undefined} help={help}>
      {!versions && onEventFilter && <ToggleGroup className="select-group" aria-label="事件类型" value={[tab]} spacing={1}
        onValueChange={([next])=>{if(next)onEventFilter(next as EventFilter)}}>
        {eventFilters.map(item=><ToggleGroupItem key={item.value} value={item.value}>
          {item.label}{item.value==='alerts' && alertCount>0 && <small className="ml-1">{alertCount}</small>}
        </ToggleGroupItem>)}
      </ToggleGroup>}
      {(search || count>0) && <InputGroup className="resource-search">
        <InputGroupAddon align="inline-start"><Search aria-hidden/></InputGroupAddon>
        <InputGroupInput aria-label={'搜索'+title} placeholder={versions?'版本或变更':'节点、IP 或详情'}
          value={search} onChange={e=>setSearch(e.target.value)}/>
        {search && <InputGroupAddon align="inline-end"><InputGroupButton size="icon-sm" aria-label="清除搜索" onClick={()=>setSearch('')}><X/></InputGroupButton></InputGroupAddon>}
      </InputGroup>}
    </Header>
    {notice&&<p role="status" className="notice-row">{notice}</p>}
    <div id="activity-list" aria-busy={query.isFetching}>
      {query.error&&<Alert variant="destructive"><CircleAlert/><AlertDescription>
        {message(query.error)}{query.data&&' 显示上次读取的记录。'}
        <Button variant="link" disabled={query.isFetching} onClick={()=>void query.refetch()}>重试</Button>
      </AlertDescription></Alert>}
      {query.isPending?<p role="status">正在读取{versions?'版本':'事件'}…</p>:
      versions&&revisions.length?<div className="table-wrap"><Table aria-label="配置版本">
      <TableHeader><TableRow><TableHead>版本</TableHead><TableHead>提交时间</TableHead><TableHead>变更</TableHead><TableHead>操作</TableHead></TableRow></TableHeader>
      <TableBody>{revisions.map(v=><TableRow key={v.revision}>
        <TableCell data-label="版本" data-kind="title"><strong className="mono">v{v.revision}</strong> {v.revision===network.revision&&<Badge variant="secondary" className="tag">当前</Badge>}</TableCell>
        <TableCell data-label="提交时间" className="sub">{time(v.at)}</TableCell><TableCell data-label="变更" className="ln-wrap">{v.summary}</TableCell>
        <TableCell data-label="操作" data-kind="actions">
          <TableAction action={v.revision===network.revision?'details':'compare'}
            label={v.revision===network.revision?'查看配置':undefined} onClick={()=>setRev(v.revision)}/>
        </TableCell>
      </TableRow>)}</TableBody></Table></div>:!versions&&rows.length?<div className="table-wrap"><Table className="event-log" aria-label="事件记录">
      <TableHeader><TableRow><TableHead>对象</TableHead><TableHead>类型</TableHead><TableHead>详情</TableHead>
        {alerts&&<TableHead>当前节点状态</TableHead>}<TableHead>发生时间</TableHead></TableRow></TableHeader>
      <TableBody>{rows.map(e=>{
        const node=e.node_id?byId.get(e.node_id):undefined
        return <TableRow key={e.id}>
          <TableCell data-label="对象" data-kind="title" className="ln-event-target">
            {node && showDetail ? <Button variant="link" className="h-auto p-0 font-semibold" onClick={()=>showDetail(node.id)}>{node.name}</Button> :
              <strong>{node?.name??(e.node_id?'已移除节点':network.name)}</strong>}
            {node&&<small className="micro mono">{node.ip}</small>}
          </TableCell>
          <TableCell data-label="类型" className="ln-event-kind"><span className={'pill '+(e.kind==='error'||e.kind==='loss'?'red':e.kind==='offline'?'orange':e.kind==='applied'||e.kind==='online'||e.kind==='recovered'?'green':'blue')}>{labels[e.kind]||e.kind}</span></TableCell>
          <TableCell data-label="详情" className="ln-wrap ln-event-message">{e.message}</TableCell>
          {alerts&&<TableCell data-label="当前节点状态">{node?<State node={node}/>:'—'}</TableCell>}
          <TableCell data-label="发生时间" className="sub">{time(e.at)}</TableCell>
        </TableRow>
      })}</TableBody></Table></div>:
        !query.error&&<Empty><EmptyHeader><EmptyMedia variant="icon"><ActivityIcon/></EmptyMedia>
          <EmptyTitle>{needle?'没有匹配的记录':'暂无'+title}</EmptyTitle></EmptyHeader>
          {needle&&<Button variant="outline" onClick={()=>setSearch('')}>显示全部</Button>}
        </Empty>}
    </div>
    {versions&&!!revisions.length&&<p className="hint mt-4">节点清单变化的版本仅供查看。恢复其他版本前请核对地址范围和受影响的节点。</p>}
    {rev!==undefined&&<Restore network={network} rev={rev} onClosed={restored=>{
      setRev(undefined)
      if(restored){setNotice('已恢复 v'+rev+' 的设置，正在同步新版本。');refresh()}
    }}/>}
  </>
}

type CheckedImport={payload:Snapshot;preview:Preview}

// Keep the draft and the confirmation dialog at workspace level. In particular,
// navigating away during the POST must not discard single-use enrollment data.
export function useImportSession(){
  const [draft,setDraft]=useState<Snapshot>()
  const [peers,setPeers]=useState<PeerRow[]>([])
  const [review,setReview]=useState<CheckedImport>()
  const chooseFile=useRef<HTMLButtonElement>(null)
  const reviewButton=useRef<HTMLButtonElement>(null)
  function replace(next?:Snapshot){
    setDraft(next)
    setPeers(next ? peerRows(next.policy) : [])
  }
  return {draft,setDraft,replace,peers,setPeers,review,setReview,chooseFile,reviewButton}
}

function ImportPage({importSession}:Pick<Props,'importSession'>){
  const {draft,setDraft,replace,peers,setPeers,review,setReview,chooseFile,reviewButton}=importSession
  const plan=draft && peerPlan(draft.policy,peers,draft.nodes)
  const [error,setError]=useState('')
  const [task,setTask]=useState('')
  const [choosing,setChoosing]=useState(false)
  const selecting=!draft || choosing
  const sequence=useRef(0)
  const fileInput=useRef<HTMLInputElement>(null)
  const busy=!!task
  const invalid=!!plan?.error
  const invalidName=!!draft && !validName(draft.name.trim())
  useEffect(()=>()=>{sequence.current++},[])

  async function load(file?:File){
    if(busy||review)return
    const job=++sequence.current
    setTask('正在读取草稿…')
    setError('')
    try{
      if(file&&file.size>maxImportFileSize)throw Error('文件超过 2 MiB。')
      const raw=file?JSON.parse(await file.text()):(await import('@/example.json')).default
      const parsed=await parseDraft(raw)
      if(job===sequence.current){replace(parsed);setChoosing(false)}
    }catch(e){
      if(job===sequence.current){
        const reason=e instanceof SyntaxError?'JSON 格式错误，请核对文件。':message(e)
        setError(reason+(draft?' 仍保留上次载入的草稿。':''))
      }
    }finally{if(job===sequence.current)setTask('')}
  }
  async function validate(){
    if(busy||review||!draft||!plan||invalid||invalidName)return
    const payload={...draft,name:draft.name.trim(),policy:plan.policy}
    if(new Blob([JSON.stringify(payload)]).size>maxImportSize){setError('紧凑 JSON 草稿超过 1 MiB。');return}
    const job=++sequence.current
    setTask('正在校验导入…')
    setError('')
    try{
      const preview=await importApi.preview(payload)
      if(job===sequence.current)setReview({preview,payload})
    }catch(e){if(job===sequence.current)setError(message(e))}
    finally{if(job===sequence.current)setTask('')}
  }
  return <section className="block-section">
    <Header title="导入网络" help="从离线草稿创建独立网络，现有网络保持不变。" note={selecting?undefined:'确认创建时会生成新的接入凭据。'}>
      {draft && <Button variant="secondary" disabled={busy} onClick={()=>{setChoosing(!choosing);setError('')}}>
        {choosing?'返回当前草稿':'更换草稿'}
      </Button>}
    </Header>
    {selecting && <div className="ln-import">
      <div>
        <div className="help-caption"><h3>选择网络草稿</h3>
          <HelpTip label="选择网络草稿" descriptionId="import-format">离线转换的 JSON 文件最大 2 MiB，提交时的紧凑 JSON 最大 1 MiB。</HelpTip>
        </div>
        <p className="hint" id="import-hint">请保留原数据库、网络密钥和旧管理凭据。</p>
        <div className="feature-actions mt-4">
          <Button ref={chooseFile} disabled={busy} aria-describedby="import-format import-hint"
            onClick={()=>fileInput.current?.click()}><Upload/>选择 JSON</Button>
          <Input ref={fileInput} type="file" hidden accept="application/json,.json" disabled={busy}
            aria-label="选择网络草稿文件" onChange={e=>{
              const file=e.target.files?.[0]
              e.target.value=''
              if(file)void load(file)
            }}/>
          <Button variant="secondary" disabled={busy} onClick={()=>void load()}>加载 8 节点示例</Button>
        </div>
      </div>
      <Collapsible>
        <CollapsibleTrigger>从 EasyTier Web 导出<ChevronRight/></CollapsibleTrigger>
        <CollapsibleContent>
          <p className="hint">使用独立的 SQLite 一致性备份副本。转换工具只读检查并拒绝无法表示的设置。</p>
          <pre className="command">python3 -B scripts/import_et.py --db backup.db --out draft.json</pre>
        </CollapsibleContent>
      </Collapsible>
    </div>}
    {task&&<p role="status">{task}</p>}
    {draft && !choosing && <section>
      <div className="ln-edit">
        <Field>
          <FieldLabel><span>新网络名称</span>
            <Input value={draft.name} placeholder={networkHints.name} disabled={busy} required aria-invalid={invalidName}
              aria-describedby={invalidName?'import-name-error':undefined}
              onChange={e=>{setError('');setDraft({...draft,name:e.target.value})}}/>
          </FieldLabel>
          {invalidName&&<p className="red" id="import-name-error">请填写 1 到 48 个字符的网络名称，不允许控制字符。</p>}
        </Field>
        <div className="ln-import-summary" role="status">
          <strong>{draft.cidr} · MTU {draft.mtu} B · {draft.nodes.length} 个节点</strong>
          <p className="hint">{draft.policy.routes.length} 条路由 · {draft.policy.services.length} 个服务 · {draft.policy.firewall.rules.length} 条防火墙规则 · {draft.policy.vpn.length} 个 VPN 入口 · {draft.policy.vpn_networks?.length??0} 个 VPN 网络</p>
        </div>
      </div>
      <div className="table-wrap">
        <Table aria-label="核对导入节点">
          <TableHeader><TableRow><TableHead>节点</TableHead><TableHead>虚拟地址</TableHead><TableHead>MTU</TableHead><TableHead>代理路由</TableHead></TableRow></TableHeader>
          <TableBody>{draft.nodes.map(n=><TableRow key={n.id}>
            <TableCell data-label="节点名" data-kind="title">{n.name}</TableCell>
            <TableCell data-label="虚拟地址">{n.ip}</TableCell>
            <TableCell data-label="MTU">{n.mtu_override??draft.mtu} B <small>{n.mtu_override===null?'继承':'覆盖'}</small></TableCell>
            <TableCell data-label="代理路由" className="ln-wrap">{draft.policy.routes.filter(r=>r.node_id===n.id).map(r=>routeRange(r)+(r.enabled?'':' · 停用')).join('、')||'—'}</TableCell>
          </TableRow>)}</TableBody>
        </Table>
      </div>
      {plan && <div className="mt-5">
        <PeerSettings rows={peers} nodes={draft.nodes} error={plan.error} busy={busy}
          change={rows=>{setPeers(rows);setError('')}}/>
      </div>}
      <div className="feature-actions mt-5">
        <Button ref={reviewButton} disabled={busy||invalidName||invalid} onClick={validate}>校验导入</Button>
        <Button disabled={busy} variant="ghost" onClick={()=>{replace();setError('')}}>取消</Button>
      </div>
    </section>}
    {error&&<Alert variant="destructive"><CircleAlert/><AlertDescription>{error}</AlertDescription></Alert>}
  </section>
}

export function ImportResult({importSession}:{importSession:ImportSession}){
  const {review}=importSession
  return review?<ImportDialog review={review} importSession={importSession}/>:null
}

function ImportDialog({review,importSession}:{review:CheckedImport;importSession:ImportSession}){
  const {payload,preview}=review
  const {replace,setReview,chooseFile,reviewButton}=importSession
  const cache=useQueryClient()
  const [result,setResult]=useState<Imported>()
  const {pending:saving,error,setError,begin,release}=useSubmission<'import'>()
  const [saved,setSaved]=useState(false)
  // A failed import may already have created the network. This confirmation
  // remains single-use even after the submission lock is released.
  const posted=useRef(false)
  const {canConfirm,titleRef}=useReviewStep(true)
  const {rootProps,close}=useOverlay(()=>{
    if(result){
      replace()
      requestAnimationFrame(()=>chooseFile.current?.focus())
    }
    setReview(undefined)
  },saving||!!result)

  useEffect(()=>{
    if(result)titleRef.current?.focus()
  },[result,titleRef])
  useCredentialWarning(saving || (!!result?.enrollments.length && !saved))

  async function create(){
    if(!rootProps.open||posted.current||!canConfirm||result||saving||error||!begin('import'))return
    posted.current=true
    try{
      const imported=await importApi.create(payload)
      setResult(imported)
      inventoryChanged(cache)
    }catch(e){
      setError(message(e))
    }finally{release()}
  }

  // A fast validation can open this dialog under the second pointer press.
  // Require an explicit choice rather than dismissing on the backdrop.
  return <Dialog {...rootProps} disablePointerDismissal>
    <DialogContent showCloseButton={!saving&&!result} initialFocus={titleRef}
      finalFocus={result?chooseFile:reviewButton} onKeyDownCapture={preventRepeat}>
      <DialogHeader>
        <DialogTitle ref={titleRef} tabIndex={-1}>{result?'网络已创建':'确认导入网络'}</DialogTitle>
        <DialogDescription className="sr-only">{result?'分别保存接入地址':'核对名称、地址和导入警告。'}</DialogDescription>
      </DialogHeader>
      {result?<ScrollPanel className="body-fields">
        <div className="notice-row" role="status">{result.network.name} · {result.enrollments.length} 个新节点
          {result.enrollments.length>0&&'，管理地址包含长期凭据。请逐一复制并妥善保存。'}
        </div>
        {result.enrollments.length>0&&<p className="notice">原生通道加密，但客户端不验证服务端身份。启动命令含长期凭据，避免留在终端历史中。</p>}
        <EnrollmentList entries={result.enrollments}/>
        {result.enrollments.length>0&&<Label>
          <Checkbox checked={saved} onCheckedChange={setSaved}/>我已保存管理地址或稍后轮换凭据
        </Label>}
      </ScrollPanel>:<ScrollPanel className="body-fields">
        <div className="summary"><strong>{payload.name}</strong><span>{payload.cidr}</span></div>
        <dl>
          <div><dt>网络节点</dt><dd>{payload.nodes.length} 个 · 默认 MTU {payload.mtu} B</dd></div>
          {([
            ['路由',payload.policy.routes],['服务',payload.policy.services],['防火墙规则',payload.policy.firewall.rules],
            ['VPN 网络',payload.policy.vpn_networks??[]],['VPN 入口',payload.policy.vpn],['VPN 设备',vpnBindings(payload.policy).map(b=>b.client)],
          ] as const).map(([label,items])=><div key={label}>
            <dt>{label}</dt><dd>{items.length?items.filter(r=>r.enabled).length+' / '+items.length+' 启用':'无'}</dd>
          </div>)}
          <div><dt>防火墙默认策略</dt><dd>{payload.policy.firewall.default_action==='allow'?'允许':'拒绝'}</dd></div>
        </dl>
        {payload.nodes.length>0&&<p className="notice">接入地址只显示一次，创建后请逐一保存。</p>}
        <ReviewWarnings warnings={preview.warnings}/>
        {error&&<Alert variant="destructive"><CircleAlert/><AlertDescription>
          {error} 请核对网络列表后重新校验。
        </AlertDescription></Alert>}
        <section><h3>导入配置明细</h3><SnapshotRows rows={lines(payload)}/></section>
      </ScrollPanel>}
      <DialogFooter>
        {result?<Button disabled={!saved&&result.enrollments.length>0} onClick={close}>完成</Button>:<>
          <Button variant="ghost" disabled={saving} onClick={close}>返回修改</Button>
          <Button disabled={!rootProps.open||!canConfirm||saving||!!error} onClick={create}>
            {saving?'正在创建…':'确认创建独立网络'}
          </Button>
        </>}
      </DialogFooter>
    </DialogContent>
  </Dialog>
}

function EnrollmentList({entries}:{entries:Enrollment[]}){
  const [copied,setCopied]=useState('')
  const [copying,setCopying]=useState('')
  const [failed,setFailed]=useState('')
  const [shown,setShown]=useState('')
  async function copy({node,management_url}:Enrollment,command=false){
    if(copying)return
    setCopying(node.id)
    setCopied('')
    setFailed('')
    try{
      await navigator.clipboard.writeText(command?clientCommand(management_url):management_url)
      setCopied(command?'command-'+node.id:node.id)
    }catch{setFailed(node.id)}
    finally{setCopying('')}
  }
  return entries.map(entry=>{
    const {id,name,ip}=entry.node
    const visible=shown===id
    return <section key={id} className="ln-enrollment">
      <div className="split-line">
        <strong>{name}</strong><span className="sub">{ip}</span>
        <div className="feature-actions">
          <Tooltip>
            <TooltipTrigger render={<Button variant="ghost" size="icon"/>}
              aria-label={(visible?'隐藏':'显示')+' '+name+' 的管理地址'}
              aria-expanded={visible} onClick={()=>setShown(visible?'':id)}>
              {visible?<EyeOff/>:<Eye/>}
            </TooltipTrigger>
            <TooltipContent>{visible?'隐藏地址':'显示地址'}</TooltipContent>
          </Tooltip>
          <Tooltip>
            <TooltipTrigger render={<Button variant="ghost" size="icon" disabled={!!copying}/>}
              aria-label={'复制启动命令 '+name} onClick={()=>void copy(entry,true)}>
              {copied==='command-'+id?<Check/>:<Terminal/>}
            </TooltipTrigger>
            <TooltipContent>{copied==='command-'+id?'已复制命令':'复制启动命令（Linux / macOS）'}</TooltipContent>
          </Tooltip>
          <Button variant="secondary" disabled={!!copying} onClick={()=>void copy(entry)}
            aria-label={(copied===id?'已复制':'复制地址')+' '+name}>
            {copied===id?<Check/>:<Copy/>}{copied===id?'已复制':copying===id?'复制中…':'复制地址'}
          </Button>
        </div>
      </div>
      {failed===id&&<Alert variant="destructive"><CircleAlert/><AlertDescription>
        无法写入剪贴板，请点击显示按钮并手动复制该节点的地址。
      </AlertDescription></Alert>}
      {visible&&<Textarea readOnly spellCheck={false} aria-label={name+' 的管理地址'}
        value={entry.management_url} onFocus={event=>event.currentTarget.select()}/>}
    </section>
  })
}

const appearances = [
  {value:'system',label:'跟随系统',icon:Monitor},
  {value:'light',label:'浅色',icon:Sun},
  {value:'dark',label:'深色',icon:Moon},
] as const

function Appearance(){
  const {theme,dark}=useTheme()
  return <section className="block-section">
    <Header title="界面外观" help="偏好保存在当前浏览器中，同步到其他已打开的 LayerNet 页面。"/>
    <div className="settings-group">
      <div className="settings-row">
        <span id="appearance">颜色主题</span>
        <div className="split-line">
          <ToggleGroup className="select-group appearance-modes" aria-labelledby="appearance" value={[theme]} spacing={1}
            onValueChange={([next])=>{if(next)setTheme(next as Theme)}}>
            {appearances.map(({value,label,icon:Icon})=><ToggleGroupItem key={value} value={value}>
              <Icon aria-hidden/>{label}
            </ToggleGroupItem>)}
          </ToggleGroup>
          {theme==='system' && <span role="status" className="subtle">当前为{dark?'深色':'浅色'}</span>}
        </div>
      </div>
    </div>
  </section>
}

export function Operations({view,network,gateway,refresh,importSession,section,eventFilter,onEventFilter,showDetail,viewEvents}:Props){
  if(view==='system'){
    if(section==='gateway')return <GatewaySettings/>
    if(section==='account')return <Account/>
    if(section==='maintenance')return <MaintenancePage/>
    return section==='appearance'?<Appearance/>:<ControllerStatus gateway={gateway} events={viewEvents}/>
  }
  if(view==='import')return <ImportPage importSession={importSession}/>
  if(section==='incidents')return <SystemEvents/>
  return network?<Activity network={network} key={section==='versions'?'versions':'events'} refresh={refresh}
    section={section} eventFilter={eventFilter} onEventFilter={onEventFilter} showDetail={showDetail}/>:null
}
