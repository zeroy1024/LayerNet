import {lazy, Suspense, useState} from 'react'
import {useQuery} from '@tanstack/react-query'
import {CheckCircle2, ChevronRight, CircleAlert, CircleHelp} from 'lucide-react'
import {message, request, serverNowSec, type Coordinator} from '../api'
import {bytes,rate} from '../lib/traffic'
import {useOverlay} from '../lib/use-overlay'
import {Header} from './publish'
import {ScrollPanel, Alert, AlertDescription, Button, Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, HelpTip, ToggleGroup, ToggleGroupItem} from '@/components/ui'
import './controller.css'

const Trend=lazy(()=>import('../control-trend'))
type Incident={rule:string;message:string;severity:'critical'|'warning';started:number;ended:number|null}
type Runtime={
  health:'healthy'|'degraded'|'unavailable'|'unknown';at:number;uptime_seconds:number
  cpu_percent:number|null;rss_bytes:number|null;fds:number|null;http_p95_ms:number|null
  requests_per_second?:number;reports_per_second?:number
  streams:number;http_inflight:number;probe_ms:number;heartbeat_at:number|null;sample_at:number|null
  db_bytes:number|null;wal_bytes:number|null;disk_available_bytes:number|null;backup_at:number|null
  online?:number;synced?:number;failed?:number;pending?:number;fresh?:number
  coord_instances:number|null;coord_connected?:number;coord_errors?:number;relay_bps?:number|null
  rpc_timeouts_total:number;rpc_seconds_total:number;rpc_calls_total:number;cleanup_ok:boolean|null
  convergence_ms:number|null;reconcile_ms:number|null;converging:number
  totals:Record<string,number>;alerts:Incident[]
}
type Status={sqlite:boolean;online:number;revisions:number;et:string;management_addr:string|null;management_listen?:string;version:string;runtime?:Runtime|null}
export type Measurement={at:number;cpu:number|null;rss:number|null;p95:number|null}
const healthLabels={healthy:'运行正常',degraded:'部分异常',unavailable:'不可用',unknown:'状态未知'}
const stamp=(at:number)=>new Date(at*1000).toLocaleString('zh-CN',{hour12:false})
const ms=(n?:number|null)=>n==null?'—':n+' ms'
const size=(n?:number|null)=>n==null?'—':bytes(n)
const percent=(n:number|null)=>n==null?'—':n.toFixed(1)+'%'
function duration(n:number){
  const t=Math.max(0,Math.floor(n))
  if(t<60)return t+' 秒'
  if(t<3600)return Math.floor(t/60)+' 分钟'
  if(t<86400)return Math.floor(t/3600)+' 小时 '+Math.floor(t%3600/60)+' 分钟'
  return Math.floor(t/86400)+' 天 '+Math.floor(t%86400/3600)+' 小时'
}
const guidance:Record<string,string>={
  storage:'检查数据库连接、权限、可用空间和服务端错误日志。确认就绪检查恢复并且分钟采样继续更新。',
  disk:'数据目录所在文件系统的可用空间持续低于 10%。检查数据库、WAL 和备份占用。',
  connections:'一分钟内至少两台节点断开且未重连，数量超过剩余在线节点。检查管理入口和独立管理链路。',
  flapping:'检查活动中的上线与掉线记录，定位十分钟内反复接入的节点。',
  sync:'在节点列表核对待同步和失败的节点，再检查最近一次配置变更及回读错误。',
  telemetry:'核对节点的最近采集时间与版本。缺少有效上报时，流量和链路状态可能过期。',
  coordinator:'检查 Gateway 接入地址、实例及客户端连接状态。',
  api:'近一分钟的请求延迟 P95 连续五分钟超过 500 ms。核对 CPU、存储访问耗时和并发请求。',
  sample:'检查磁盘可用空间和数据库日志，确认下一次采样写入成功。',
  backup:'检查快照目录的权限和可用空间，在系统维护中重新创建并校验备份。',
  overdue:'本机未找到时限内的有效备份。核对备份计划和系统维护中的最近快照。',
  cleanup:'检查数据库错误日志及可用空间，下一次每小时清理成功后恢复。',
}
function IncidentDetails({event,close}:{event:Incident;close:()=>void}){
  const {rootProps}=useOverlay(close)
  return <Dialog {...rootProps}><DialogContent>
    <DialogHeader><DialogTitle>{event.message}</DialogTitle>
      <DialogDescription>{guidance[event.rule]}</DialogDescription></DialogHeader>
    <ScrollPanel className="body-fields"><dl>
      <div><dt>告警级别</dt><dd>{event.severity==='critical'?'严重':'警告'}</dd></div>
      <div><dt>发生时间</dt><dd>{stamp(event.started)}</dd></div>
      <div><dt>恢复时间</dt><dd>{event.ended?stamp(event.ended):'尚未恢复'}</dd></div>
      <div><dt>监控规则</dt><dd className="mono">{event.rule}</dd></div>
    </dl></ScrollPanel>
  </DialogContent></Dialog>
}
function Incidents({recent=false}:{recent?:boolean}){
  const [selected,setSelected]=useState<Incident>()
  const q=useQuery({queryKey:['control-events'],queryFn:()=>request<{events:Incident[]}>('/status/events'),refetchInterval:15_000,retry:false})
  const incidents=q.data?.events.slice(0,recent?4:300)
  if(q.error)return <Alert variant="destructive"><CircleAlert/><AlertDescription>{message(q.error)}
    <Button variant="link" onClick={()=>void q.refetch()}>重试</Button></AlertDescription></Alert>
  if(!incidents)return <p className="subtle" role="status">正在读取系统事件…</p>
  if(!incidents.length)return <p className="subtle"><CheckCircle2 className="green inline size-4 mr-2"/>暂无系统异常</p>
  return <div className="controller-events">{incidents.map(e=><div key={e.rule+e.started}>
    <span className={'status '+(e.ended?'green':e.severity==='critical'?'red':'notice')}>
      <i className="dot"/>{e.ended?'已恢复':e.severity==='critical'?'严重':'警告'}</span>
    <Button variant="link" onClick={()=>setSelected(e)}>{e.message}</Button><small>{stamp(e.started)}{e.ended?' — '+stamp(e.ended):''}</small>
    <small>持续 {duration((e.ended??serverNowSec())-e.started)}</small>
  </div>)}
    {selected&&<IncidentDetails event={incidents.find(e=>e.rule===selected.rule&&e.started===selected.started)??selected} close={()=>setSelected(undefined)}/>}
  </div>
}
export function SystemEvents(){
  return <section className="block-section"><Header title="系统事件" help="全局控制面告警，持续异常合并为同一条。优先显示未恢复项，其余按恢复时间倒序，最多 300 条。"/>
    <Incidents/>
  </section>
}

function Trends({r}:{r?:Runtime}){
  const [range,setRange]=useState('1h')
  const query=useQuery({queryKey:['control-history',range],queryFn:()=>request<{points:Measurement[]}>('/status/history?range='+range),
    refetchInterval:range==='1h'?5000:60_000,retry:false})
  const metrics=[
    {key:'cpu',name:'CPU 使用率',value:percent(r?.cpu_percent??null),help:'进程 CPU 时间占比，100% 对应一个逻辑核心。'},
    {key:'rss',name:'常驻内存',value:size(r?.rss_bytes),help:'LayerNet 进程当前占用的物理内存。'},
    {key:'p95',name:'API 延迟 P95',value:ms(r?.http_p95_ms),help:'近一分钟内 95% 的请求返回响应头所需的时间上界，按区间估算。'},
  ] as const
  return <section className="control-trends">
    <div className="split-line"><h3>运行监控</h3>
      <ToggleGroup className="select-group" aria-label="监控时段" value={[range]} spacing={1} onValueChange={([v])=>{if(v)setRange(v)}}>
        <ToggleGroupItem value="1h">近 1 小时</ToggleGroupItem><ToggleGroupItem value="24h">24 小时</ToggleGroupItem>
      </ToggleGroup>
    </div>
    <div className="control-series">{metrics.map(m=><div key={m.key}>
      <div className="help-caption">{m.name}<HelpTip label={m.name}>{m.help}</HelpTip></div>
      <strong>{m.value}</strong>
      <Suspense fallback={<small>正在加载…</small>}>
        {query.data?.points.some(p=>p[m.key]!=null)?
          <Trend points={query.data.points} field={m.key} label={m.name} day={range==='24h'}/>:
          <small>{query.isLoading?'正在读取…':query.error?'历史不可用':'暂无采样'}</small>}
      </Suspense>
    </div>)}</div>
    {query.error&&<p className="notice" role="alert">{message(query.error)} <Button variant="link" onClick={()=>void query.refetch()}>重试</Button></p>}
  </section>
}

type Row=[string,string|number|null|undefined]
function Group({name,items,help}:{name:string;items:Row[];help?:string}){
  return <section><div className="help-caption"><h3>{name}</h3>{help&&<HelpTip label={name}>{help}</HelpTip>}</div>
    <dl>{items.map(([k,v])=><div key={k}><dt>{k}</dt><dd>{v??'—'}</dd></div>)}</dl>
  </section>
}

export function ControllerStatus({coordinator,events}:{coordinator?:Coordinator;events?:()=>void}){
  const status=useQuery({queryKey:['status'],refetchInterval:5000,retry:false,queryFn:async()=>{
    const value=await request<Status>('/status')
    if(value.management_addr===undefined||!value.version||!value.et||
      !Number.isInteger(value.online)||!Number.isInteger(value.revisions))throw Error('控制面状态不完整。')
    return value
  }})
  const info=status.data
  const snap=info?.runtime
  const r=snap && !status.error && snap.health!=='unknown' && Math.abs(serverNowSec()-snap.at)<16?snap:undefined
  const health=r?.health??'unknown'
  const Icon=health==='healthy'?CheckCircle2:health==='unknown'?CircleHelp:CircleAlert
  const count=(name:string)=>r?r.totals[name]??0:'—'
  const ago=(t?:number|null)=>t?duration(serverNowSec()-t)+'前':'—'
  const services:Row[]=[
    ['HTTP 请求',r?(r.requests_per_second?.toFixed(1)??'—')+' 次/s · '+r.http_inflight+' 处理中 · '+count('http_errors')+' 错误':'—'],
    ['ET 管理连接',r?.online==null?'—':r.online+' 在线 · 最近心跳 '+ago(r.heartbeat_at)],
    ['遥测采集',r?.fresh==null?'—':r.fresh+' / '+r.online+' 有效 · '+(r.reports_per_second?.toFixed(1)??'—')+' 次/s · '+ago(r.sample_at)],
    ['实时推送',r?r.streams+' 个订阅 · '+count('stream_drops')+' 次异常':'—'],
  ]
  services.push(['文件描述符',r?.fds])
  if(coordinator) services.push(['Gateway',r?.coord_connected==null?'—':(r.coord_instances??'—')+' 个实例 · '+r.coord_connected+' 已连接 · '+r.coord_errors+' 异常'])
  if(coordinator?.relay_data)services.push(['中继上行',rate(r?.relay_bps)])
  return <section className="block-section controller">
    <Header title="控制面" help="跨网络汇总，每 5 秒采集。启动后的累计值在进程重启时清零。">
      {info&&<small>v{info.version}{r?' · 已运行 '+duration(r.uptime_seconds):''}</small>}
      <span className={'status '+({healthy:'green',degraded:'notice',unavailable:'red',unknown:'subtle'})[health]} role="status">
        <Icon/>{healthLabels[health]}</span>
    </Header>
    {status.error&&<Alert variant="destructive"><CircleAlert/><AlertDescription>
      无法读取控制面状态。{message(status.error)}
      <Button variant="link" disabled={status.isFetching} onClick={()=>void status.refetch()}>重试</Button>
    </AlertDescription></Alert>}
    {status.isPending&&<p role="status">正在读取控制面状态…</p>}
    {r?.alerts.map(a=><div key={a.rule} role="alert" className={'control-warning '+(a.severity==='critical'?'red':'notice')}>
      <CircleAlert/>{a.message}<small>{ago(a.started)}开始</small>
    </div>)}
    {info&&<>
      <Trends r={r}/>
      <div className="control-grid">
        <Group name="服务状态" items={services} help="HTTP 错误为服务启动以来的 5xx 响应次数。有效遥测须匹配节点当前版本，且在 30 秒内上报。Gateway 连接数取自有效上报。"/>
        <Group name="配置同步" help="仅统计在线且可管理的节点。收敛耗时从发布提交起，到本次受影响的在线节点全部成功回读为止。" items={[
          ['已同步',r?.synced],['待同步 / 失败',r?.pending==null?'—':r.pending+' / '+r.failed],
          ['收敛中的网络',r?.converging],['最近收敛耗时',ms(r?.convergence_ms)],['实例重建',count('et_rebuilds')],
        ]}/>
        <Group name="管理与采集" help="重复接入按 10 分钟内的重复登录累计。管理 RPC 统计配置核对调用。最近核对耗时包含 ET 配置读取、必要时的发布及运行状态检查。" items={[
          ['接入 / 断开',count('et_connects')+' / '+count('et_disconnects')],['重复接入 / 鉴权拒绝',count('et_reconnects')+' / '+count('et_denied')],
          ['管理 RPC 均值 / 超时',r?(r.rpc_calls_total?ms(Number((r.rpc_seconds_total*1000/r.rpc_calls_total).toFixed(2))):'—')+' / '+r.rpc_timeouts_total:'—'],
          ['最近核对耗时',ms(r?.reconcile_ms)],['回读失败',count('readback_failures')],['采样写入失败',count('sample_failures')],
        ]}/>
        <Group name="存储与备份" help={info.sqlite?"数据库和预写日志按文件大小计。备份指控制面在本机创建且已校验的快照。":"显示当前 PostgreSQL 数据库大小。WAL、磁盘空间和备份状态请在数据库端查看。"} items={[
          ['数据库 / WAL',size(r?.db_bytes)+' / '+size(r?.wal_bytes)],['可用空间',size(r?.disk_available_bytes)],
          ['状态查询耗时',ms(r?.probe_ms)],['历史清理',r?.cleanup_ok==null?'—':r.cleanup_ok?'正常':'失败'],['最近备份',r?.backup_at?stamp(r.backup_at):'—'],['备份失败',info.sqlite?count('backup_failures'):'—'],
        ]}/>
      </div>
      <div className="control-issues">
        <div className="split-line"><h3>近期系统事件</h3>{events&&<Button variant="link" onClick={events}>查看全部<ChevronRight/></Button>}</div>
        <Incidents recent={!!events}/>
      </div>
      <div className="control-grid">
        <Group name="版本与入口" help="HTTP 仅监听本机。ET 通告地址用于签发节点管理地址，可能与本机 TCP 监听地址不同。" items={[
          ['兼容客户端','EasyTier '+info.et],['ET 接入地址',info.management_addr??'未配置'],
          ...(info.management_listen&&info.management_listen!==info.management_addr?[['ET 本机监听',info.management_listen]] as Row[]:[]),
          ...(coordinator?[['Gateway 模式',coordinator.relay_data?'允许中继业务流量':'仅转发信令']] as Row[]:[]),
        ]}/>
        <Group name="接口与监控" help="本机请求需携带 X-LayerNet: 1。采集器可使用独立只读凭据读取指标。" items={[
          ['存活 / 就绪','/healthz · /readyz'],['Prometheus','/api/v1/metrics'],['接口说明','/api/v1/openapi.json'],['网络配置版本数',info.revisions],
        ]}/>
      </div>
    </>}
  </section>
}
