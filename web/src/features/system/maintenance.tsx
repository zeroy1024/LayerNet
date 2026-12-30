import {useSubmission} from '@/hooks/use-submission'
import {maintenanceApi, type Snapshot} from '@/api/maintenance'
import {maintenanceOptions} from '@/queries/system'
import {ReviewFields} from '@/components/review'
import {TableAction} from '@/components/table-action'
import {useState} from 'react'
import {useQuery} from '@tanstack/react-query'
import {Archive, ChevronRight, CircleAlert} from 'lucide-react'
import {message} from '@/api'
import {bytes} from '@/lib/traffic'
import {useOverlay} from '@/hooks/use-overlay'
import {preventRepeat} from '@/hooks/use-review-step'
import {Header} from '@/components/feature-header'
import {SettingsGroup} from '@/components/settings-controls'
import {
  Alert, AlertDescription, AlertDialog, AlertDialogAction, AlertDialogCancel, ScrollPanel,
  AlertDialogContent, AlertDialogDescription, AlertDialogHeader, AlertDialogFooter,
  AlertDialogTitle, Button, Collapsible, CollapsibleContent, CollapsibleTrigger, HelpTip, Table,
  TableHeader, TableHead, TableBody, TableRow, TableCell,
} from '@/components/ui'
import {stamp} from '@/lib/time'
import {BackupSettings} from './backup-settings'

const filename=(file:Snapshot)=>(file.automatic?'auto-':'')+file.id+'.'+file.kind

type Job={source:Snapshot}
function SnapshotConfirm({job,done,cancel}:{job:Job;done:(id:string)=>void;cancel:()=>void}){
  const {pending,error,begin,fail}=useSubmission<'copy'>()
  const {rootProps,close}=useOverlay(cancel,pending)
  const {source}=job
  const title='生成恢复副本'
  async function submit(){
    if(pending || !rootProps.open || !begin('copy'))return
    try{
      const result=await maintenanceApi.restore(source.id)
      done(result.id)
      close()
    }catch(e){fail(e)}
  }
  return <AlertDialog {...rootProps}>
    <AlertDialogContent onKeyDownCapture={preventRepeat}>
      <ScrollPanel className="alert-dialog-body">
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription>
            将校验备份并生成独立文件。当前数据库和运行中的节点保持不变。
          </AlertDialogDescription>
        </AlertDialogHeader>
        <ReviewFields facts={[['备份时间',stamp(source.at)],['备份文件',filename(source)],['文件大小',bytes(source.bytes)]]}/>
        {error&&<Alert variant="destructive"><CircleAlert/><AlertDescription>{error}</AlertDescription></Alert>}
      </ScrollPanel>
      <AlertDialogFooter>
        <AlertDialogCancel disabled={pending}>取消</AlertDialogCancel>
        <AlertDialogAction disabled={pending} onClick={submit}>{pending?'正在处理…':'确认'+title}</AlertDialogAction>
      </AlertDialogFooter>
    </AlertDialogContent>
  </AlertDialog>
}

async function downloadBackup(file:Snapshot){
  const url=URL.createObjectURL(await maintenanceApi.download(file.id))
  const link=document.createElement('a')
  link.href=url
  link.download=filename(file)
  link.click()
  window.setTimeout(()=>URL.revokeObjectURL(url),60_000)
}

export function MaintenancePage(){
  const state=useQuery(maintenanceOptions)
  const {pending:creating,error:backupError,setError:setBackupError,begin,release}=useSubmission<'create'>()
  const [job,setJob]=useState<Job>()
  const [completed,setCompleted]=useState<string>()
  const [downloading,setDownloading]=useState<string>()
  const [downloadError,setDownloadError]=useState('')
  async function createBackup(){
    if (creating || !state.isSuccess || downloading || job) return
    if(!begin('create'))return
    setCompleted(undefined)
    try {
      const result=await maintenanceApi.create()
      setCompleted(result.id)
      await state.refetch()
    } catch(e) {setBackupError(message(e))}
    finally {release()}
  }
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
  const snapshots=info && !postgres && !unreadable
    ? info.files.length+' 份 · '+bytes(info.files.reduce((sum,f)=>sum+f.bytes,0)) : undefined
  return <section className="block-section maintenance-page">
    <Header title="系统维护" help={postgres?"所有网络共用一个 PostgreSQL 数据库。备份和恢复由数据库管理员执行。":"所有网络共用一个数据库。备份和恢复副本都保存在服务端。"}/>
    {state.isPending&&<p role="status">正在读取存储信息…</p>}
    {state.error&&<Alert variant="destructive"><CircleAlert/><AlertDescription>
      {message(state.error)}<Button variant="link" disabled={state.isFetching} onClick={()=>void state.refetch()}>重试</Button>
    </AlertDescription></Alert>}
    {info&&<>
      <SettingsGroup title="数据存储">
        <dl className="settings-values">
          <div className="settings-row"><dt>数据库</dt><dd>{postgres?'PostgreSQL':'SQLite · WAL'}</dd></div>
          <div className="settings-row"><dt>数据库大小</dt><dd>{bytes(info.bytes)}</dd></div>
          <div className="settings-row"><dt>流量采样保留时间</dt><dd>7 天</dd></div>
          <div className="settings-row"><dt>备份目录</dt><dd className={postgres?undefined:'mono wrap-anywhere'}>{postgres?'由数据库端管理':info.directory}</dd></div>
        </dl>
      </SettingsGroup>
      {schedule&&<BackupSettings schedule={schedule} refresh={state.refetch}/>}
      <SettingsGroup title="数据库快照" count={snapshots}
        help={postgres?undefined:'手动备份和恢复副本各保留最近 30 份。自动备份按策略单独轮换。快照含网络密钥与私钥，请妥善保管并异地备份。'}
        actions={!postgres&&<Button disabled={creating||!state.isSuccess||!!downloading} onClick={createBackup}><Archive/>{creating?'正在创建…':'创建备份'}</Button>}>
        {backupError && <p className="notice" role="alert">{backupError}</p>}
        {schedule?.last_at!=null && <p className="hint mb-3">最近备份 {stamp(schedule.last_at)}</p>}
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
            <TableCell data-kind="actions" data-label="操作">{f.kind==='backup'?<div className="entity-actions">
              <TableAction action="download" disabled={creating||!state.isSuccess||!!downloading}
                label={downloading===f.id?'下载中…':'下载'} onClick={()=>download(f)}/>
              <TableAction action="recover" disabled={creating||!state.isSuccess||!!downloading} onClick={()=>setJob({source:f})}/>
            </div>:'—'}</TableCell>
          </TableRow>)}</TableBody>
        </Table></div> : !unreadable&&<p className="hint">{postgres?'请使用 pg_dump 或数据库服务提供的备份功能。':'尚未创建数据库快照。'}</p>}
        <Collapsible className="mt-3">
          <CollapsibleTrigger>如何切换到恢复副本<ChevronRight/></CollapsibleTrigger>
          <CollapsibleContent className="hint">{postgres?'将备份恢复到新库。停服后切换 PostgreSQL 连接文件，保留原库直至验证完成。':'停服后，将 LAYERNET_DB 指向新路径，执行 layernet-server restore <备份文件>。若要保留并替换现有库，追加 --replace。重新开放接入前复核已撤销的凭据。'}</CollapsibleContent>
        </Collapsible>
      </SettingsGroup>
      <Collapsible className="settings-group maintenance-log">
        <div className="help-caption">
          <h3><CollapsibleTrigger><ChevronRight/>系统日志 <small>{info.admin.events.length} 条</small></CollapsibleTrigger></h3>
          <HelpTip label="系统日志">保留本次启动以来最近 100 条启动、登录和维护记录。</HelpTip>
        </div>
        <CollapsibleContent>
          <dl>{info.admin.events.map(([at,event],i)=><div key={i}><dt>{event}</dt><dd className="muted">{stamp(at)}</dd></div>)}</dl>
        </CollapsibleContent>
      </Collapsible>
    </>}
    {job&&<SnapshotConfirm job={job} cancel={()=>setJob(undefined)} done={id=>{setCompleted(id);void state.refetch()}}/>}
  </section>
}
