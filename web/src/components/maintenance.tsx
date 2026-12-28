import {useState} from 'react'
import {useQuery} from '@tanstack/react-query'
import {Archive, ChevronRight, CircleAlert, Download, History} from 'lucide-react'
import {request,message} from '../api'
import {bytes} from '@/lib/traffic'
import {useOverlay} from '@/lib/use-overlay'
import {preventRepeat} from '@/lib/use-review-step'
import {Header} from './publish'
import {
  Alert, AlertDescription, AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogHeader, AlertDialogFooter, AlertDialogTitle, Button,
  Collapsible, CollapsibleContent, CollapsibleTrigger, HelpTip, Label, Switch, Select, SelectTrigger, SelectContent, SelectValue, SelectItem,
  Table, TableHeader, TableHead, TableBody, TableRow, TableCell,
} from '@/components/ui'

type Policy = {revision:number;enabled:boolean;interval_hours:number;keep_count:number}
type Schedule = {policy:Policy;last_at:number|null;next_at:number|null;retry_at:number|null;readable:boolean}
type Snapshot = {id:string;automatic:boolean;kind:'backup'|'restored';bytes:number;at:number}
type Maintenance = {
  sqlite:boolean;bytes:number;directory:string;files:Snapshot[];schedule:Schedule|null
  admin:{sessions:number;remaining:number|null;events:[number,string][]}
}
type Session = {authenticated:boolean}
const stamp=(at:number)=>new Date(at*1000).toLocaleString('zh-CN',{hour12:false})
const filename=(file:Snapshot)=>(file.automatic?'auto-':'')+file.id+'.'+file.kind
function useMaintenance(){
  return useQuery({queryKey:['maintenance'],queryFn:()=>request<Maintenance>('/maintenance'),refetchInterval:30000})
}

export function Account(){
  const details=useMaintenance()
  const session=useQuery({queryKey:['session'],queryFn:async()=>{
    const value=await request<Session>('/session')
    if(typeof value.authenticated!=='boolean')throw Error('会话信息不完整。')
    return value
  }})
  const auth=session.isSuccess?session.data:undefined
  const admin=details.isSuccess?details.data.admin:undefined
  const login=()=>window.dispatchEvent(new Event('layernet-login'))
  return <section className="block-section">
    <Header title="账户与安全" help="管理员可以管理此控制面下的所有网络。">
      {auth?.authenticated===false && <Button variant="secondary" onClick={login}>重新登录</Button>}
    </Header>
    {(session.error||details.error)&&<Alert variant="destructive"><CircleAlert/><AlertDescription>
      无法读取账户状态。{message(session.error||details.error)}
      <Button variant="link" disabled={session.isFetching||details.isFetching} onClick={()=>{void session.refetch();void details.refetch()}}>重试</Button>
    </AlertDescription></Alert>}
    <div className="ln-overview">
      <section><h3>管理员账户</h3><dl>
        <div><dt>管理员认证</dt><dd className={auth?.authenticated?'green':''}>
          {session.isPending?'正在读取…':!auth?'未知':!auth.authenticated?'会话已失效':'已启用'}
        </dd></div>
        <div><dt>凭据来源</dt><dd>{auth?'环境变量 LAYERNET_ADMIN_TOKEN':'—'}</dd></div>
      </dl></section>
      <section><div className="help-caption"><h3>登录会话</h3>
        <HelpTip label="登录会话">退出登录仅结束当前会话。</HelpTip>
      </div><dl>
        <div><dt>有效会话</dt><dd>{admin?.sessions??'—'}</dd></div>
        <div><dt>当前会话剩余时间</dt><dd>{admin?.remaining!=null?Math.ceil(admin.remaining/60)+' 分钟':'—'}</dd></div>
      </dl></section>
    </div>
  </section>
}

type Job={source?:Snapshot}
function SnapshotConfirm({job,done,cancel}:{job:Job;done:(id:string)=>void;cancel:()=>void}){
  const [pending,setPending]=useState(false)
  const [error,setError]=useState('')
  const {rootProps,close}=useOverlay(cancel,pending)
  const {source}=job
  const title=source?'生成恢复副本':'创建备份'
  async function submit(){
    if(pending || !rootProps.open)return
    setPending(true)
    setError('')
    try{
      const result=await request<{id:string}>(source?'/backups/'+encodeURIComponent(source.id)+'/restore':'/backups','POST',undefined,300_000)
      done(result.id)
      close()
    }catch(e){setError(message(e));setPending(false)}
  }
  return <AlertDialog {...rootProps}>
    <AlertDialogContent onKeyDownCapture={preventRepeat}>
      <AlertDialogHeader>
        <AlertDialogTitle>{title}</AlertDialogTitle>
        <AlertDialogDescription>
          {source?'将校验 '+stamp(source.at)+' 的备份，生成独立文件。当前数据库和运行中的节点保持不变。':
          '将所有网络、节点和配置历史保存到控制面所在主机。快照含网络密钥与私钥，请妥善保管并定期存到其他主机。'}
        </AlertDialogDescription>
      </AlertDialogHeader>
      {source&&<p className="hint">{filename(source)}</p>}
      {error&&<Alert variant="destructive"><CircleAlert/><AlertDescription>{error}</AlertDescription></Alert>}
      <AlertDialogFooter>
        <AlertDialogCancel disabled={pending}>取消</AlertDialogCancel>
        <AlertDialogAction disabled={pending} onClick={submit}>{pending?'正在处理…':'确认'+title}</AlertDialogAction>
      </AlertDialogFooter>
    </AlertDialogContent>
  </AlertDialog>
}

const intervals=[6,12,24,168].map(value=>({value,label:value===168?'每 7 天':`每 ${value} 小时`}))
const counts=[7,14,30,60].map(value=>({value,label:`${value} 份`}))

function BackupSettings({schedule,refresh}:{schedule:Schedule;refresh:()=>Promise<unknown>}){
  const [draft,setDraft]=useState<Policy>()
  const [saving,setSaving]=useState(false)
  const [error,setError]=useState('')
  const [saved,setSaved]=useState(false)
  const current=schedule.policy
  const value=draft??current
  const stale=value.revision!==current.revision
  const dirty=value.enabled!==current.enabled||value.interval_hours!==current.interval_hours||value.keep_count!==current.keep_count
  function edit(next?:Policy){
    setDraft(next)
    setError('')
    setSaved(false)
  }
  async function save(){
    if(!dirty||saving||stale)return
    setSaving(true)
    setError('')
    try {
      await request<Policy>('/maintenance/backup-policy','PUT',value,30_000)
      setDraft(undefined)
      setSaved(true)
    }catch(e){setError(message(e))}
    finally{await refresh();setSaving(false)}
  }
  return <section className="mt-6 grid gap-3">
    <div className="help-caption"><h3>自动备份</h3>
      <HelpTip label="自动备份">所有网络共用一份计划。间隔从最近一次手动或自动备份算起，首次从初始化策略时算起。到期未运行会在启动后补做一次。</HelpTip>
    </div>
    <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
      <div className="flex items-center gap-2">
        <Switch id="backup-enabled" aria-label="启用自动备份" checked={value.enabled} disabled={saving}
          onCheckedChange={enabled=>edit({...value,enabled})}/>
        <Label htmlFor="backup-enabled">{value.enabled?'已开启':'已关闭'}</Label>
      </div>
      {([['interval_hours','备份间隔',intervals],['keep_count','保留数量',counts]] as const).map(([key,label,items])=>
        <div className="flex items-center gap-2" key={key}>
          <Label className="subtle" htmlFor={key}>{label}</Label>
          <Select<number> items={items} value={value[key]} disabled={saving||!value.enabled}
            onValueChange={n=>{if(n!==null)edit({...value,[key]:n})}}>
            <SelectTrigger id={key} aria-label={label}><SelectValue/></SelectTrigger>
            <SelectContent>{items.map(({value,label})=><SelectItem key={value} value={value}>{label}</SelectItem>)}</SelectContent>
          </Select>
        </div>)}
      <div className="flex items-center gap-2">
        <Button variant="secondary" disabled={saving||!dirty||stale} onClick={save}>{saving?'正在保存…':'保存策略'}</Button>
        {(dirty||stale)&&<Button variant="link" disabled={saving} onClick={()=>edit()}>{stale?'载入最新策略':'取消'}</Button>}
        {saved&&!saving&&<span className="green" role="status">策略已保存</span>}
      </div>
    </div>
    {stale?<p className="notice" role="alert">策略已在其他窗口更新，请载入最新策略。</p>:
      error?<p className="notice" role="alert">{error}</p>:
      dirty&&value.enabled&&value.keep_count<current.keep_count&&<p className="notice">下次自动备份成功后，仅保留最近 {value.keep_count} 份自动备份。</p>}
    {schedule.retry_at&&<p className="notice" role="alert">自动备份失败，计划在 {stamp(schedule.retry_at)} 重试。</p>}
  </section>
}

async function downloadBackup(file:Snapshot){
  const response=await fetch('/api/v1/backups/'+encodeURIComponent(file.id)+'/download',{
    cache:'no-store',redirect:'error',headers:{'X-LayerNet':'1'},
  })
  if(response.status===401)window.dispatchEvent(new Event('layernet-login'))
  if(!response.ok)throw Error((await response.json().catch(()=>null))?.error||'备份下载失败')
  const url=URL.createObjectURL(await response.blob())
  const link=document.createElement('a')
  link.href=url
  link.download=filename(file)
  link.click()
  window.setTimeout(()=>URL.revokeObjectURL(url),60_000)
}

export function MaintenancePage(){
  const state=useMaintenance()
  const [job,setJob]=useState<Job>()
  const [completed,setCompleted]=useState<string>()
  const [downloading,setDownloading]=useState<string>()
  const [downloadError,setDownloadError]=useState('')
  async function download(file:Snapshot){
    setDownloading(file.id)
    setDownloadError('')
    try{await downloadBackup(file)}
    catch(e){setDownloadError(message(e))}
    finally{setDownloading(undefined)}
  }
  const info=state.data
  const schedule=info?.schedule
  const unreadable=schedule?.readable===false
  const postgres=info?.sqlite===false
  const recent=info?.files.find(f=>f.id===completed)
  return <section className="block-section">
    <Header title="系统维护" help={postgres?"所有网络共用一个 PostgreSQL 数据库。备份和恢复由数据库管理员执行。":"所有网络共用一个数据库。备份和恢复副本都保存在服务端。"}>
      {!postgres&&<Button disabled={!state.isSuccess||!!downloading} onClick={()=>setJob({})}><Archive/>创建备份</Button>}
    </Header>
    {state.isPending&&<p role="status">正在读取存储信息…</p>}
    {state.error&&<Alert variant="destructive"><CircleAlert/><AlertDescription>
      {message(state.error)}<Button variant="link" disabled={state.isFetching} onClick={()=>void state.refetch()}>重试</Button>
    </AlertDescription></Alert>}
    {info&&<>
      <div className="ln-overview">
        <section><h3>数据存储</h3><dl>
          <div><dt>数据库</dt><dd>{postgres?'PostgreSQL':'SQLite · WAL'}</dd></div>
          <div><dt>数据库大小</dt><dd>{bytes(info.bytes)}</dd></div>
          <div><dt>流量采样保留时间</dt><dd>7 天</dd></div>
        </dl></section>
        <section><h3>备份与恢复</h3><dl>
          {schedule&&<>
            <div><dt>最近备份</dt><dd>{schedule.last_at?stamp(schedule.last_at):unreadable?'未知':'暂无'}</dd></div>
            <div><dt>下次自动备份</dt><dd>{!schedule.policy.enabled?'已关闭':schedule.next_at?stamp(schedule.next_at):'待检查'}</dd></div>
          </>}
          <div><dt>快照占用</dt><dd>{postgres||unreadable?'—':bytes(info.files.reduce((sum,f)=>sum+f.bytes,0))}</dd></div>
          <div><dt>服务端目录</dt><dd className="wrap-anywhere">{postgres?'由数据库端管理':info.directory}</dd></div>
        </dl>
        <Collapsible><CollapsibleTrigger>如何切换到恢复副本<ChevronRight/></CollapsibleTrigger>
          <CollapsibleContent className="hint">{postgres?'将备份恢复到新库。停服后切换 PostgreSQL 连接文件，保留原库直至验证完成。':'停服后，将 LAYERNET_DB 指向新路径，执行 layernet-server restore <备份文件>。若要保留并替换现有库，追加 --replace。重新开放接入前复核已撤销的凭据。'}</CollapsibleContent>
        </Collapsible></section>
      </div>
      {schedule&&<BackupSettings schedule={schedule} refresh={state.refetch}/>}
      <section className="mt-6"><div className="help-caption"><h3>数据库快照 <small>{postgres||unreadable?'—':info.files.length}</small></h3>
        {!postgres&&<HelpTip label="数据库快照">手动备份和恢复副本各保留最近 30 份。自动备份按策略单独轮换。快照含网络密钥与私钥，请妥善保管并异地备份。</HelpTip>}
      </div>
        {unreadable&&<p role="alert" className="notice">无法读取备份目录，请检查服务账户权限和磁盘空间。</p>}
        {downloadError&&<p role="alert" className="notice">{downloadError}</p>}
        {recent&&<p className="hint green" role="status">{recent.kind==='backup'?'已创建备份':'已生成恢复副本，当前库保持不变'} · {filename(recent)}</p>}
        {info.files.length ? <div className="table-wrap"><Table aria-label="数据库快照">
          <TableHeader><TableRow><TableHead>类型</TableHead><TableHead>时间</TableHead><TableHead>文件名</TableHead><TableHead>大小</TableHead><TableHead>操作</TableHead></TableRow></TableHeader>
          <TableBody>{info.files.map(f=><TableRow key={f.id} data-result={f.id===completed||undefined}>
            <TableCell data-kind="title" data-label="类型">{f.kind==='restored'?'恢复副本':f.automatic?'自动备份':'手动备份'}</TableCell>
            <TableCell data-label="时间">{stamp(f.at)}</TableCell>
            <TableCell data-label="文件名" className="ln-wrap">{filename(f)}</TableCell>
            <TableCell data-label="大小">{bytes(f.bytes)}</TableCell>
            <TableCell data-kind="actions" data-label="操作">{f.kind==='backup'?<>
              <Button disabled={!state.isSuccess||!!downloading} variant="link" onClick={()=>download(f)}><Download/>{downloading===f.id?'下载中…':'下载'}</Button>
              <Button disabled={!state.isSuccess||!!downloading} variant="link" onClick={()=>setJob({source:f})}><History/>生成恢复副本</Button>
            </>:'—'}</TableCell>
          </TableRow>)}</TableBody>
        </Table></div> : !unreadable&&<p className="hint">{postgres?'请使用 pg_dump 或数据库服务提供的备份功能。':'尚未创建数据库快照。'}</p>}
      </section>
      <section className="mt-6"><Collapsible>
        <div className="help-caption">
          <CollapsibleTrigger>系统日志 · {info.admin.events.length} 条<ChevronRight/></CollapsibleTrigger>
          <HelpTip label="系统日志">保留本次启动以来最近 100 条启动、登录和维护记录。</HelpTip>
        </div>
        <CollapsibleContent>
          <dl>{info.admin.events.map(([at,event],i)=><div key={i}><dt>{event}</dt><dd className="muted">{stamp(at)}</dd></div>)}</dl>
        </CollapsibleContent>
      </Collapsible></section>
    </>}
    {job&&<SnapshotConfirm job={job} cancel={()=>setJob(undefined)} done={id=>{setCompleted(id);void state.refetch()}}/>}
  </section>
}
