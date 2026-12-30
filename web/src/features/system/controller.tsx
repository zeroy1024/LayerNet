import {deferred,LoadingBoundary} from '@/components/deferred'
import {useState} from 'react'
import {useQuery} from '@tanstack/react-query'
import {CheckCircle2, ChevronRight, CircleAlert, CircleHelp} from 'lucide-react'
import {message, serverNowSec, type Gateway} from '@/api'
import type {Runtime} from '@/api/system'
import {measurementsOptions, statusOptions} from '@/queries/system'
import {bytes, rate} from '@/lib/traffic'
import {Header} from '@/components/feature-header'
import {SettingsGroup} from '@/components/settings-controls'
import {Alert, AlertDescription, Button, HelpTip, ToggleGroup, ToggleGroupItem} from '@/components/ui'
import {stamp, duration} from '@/lib/time'
import {Incidents} from './incidents'

const Trend=deferred(async()=>(await import('./control-trend')).default)
const healthLabels={healthy:'运行正常',degraded:'部分异常',unavailable:'不可用',unknown:'状态未知'}
const ms=(n?:number|null)=>n==null?'—':n+' ms'
const size=(n?:number|null)=>n==null?'—':bytes(n)
const percent=(n:number|null)=>n==null?'—':n.toFixed(1)+'%'
function Trends({r}:{r?:Runtime}){
  const [range,setRange]=useState<'1h'|'24h'>('1h')
  const query=useQuery(measurementsOptions(range))
  const interval=range==='1h'?'30 秒':'5 分钟'
  const metrics=[
    {key:'cpu',name:'CPU 使用率',value:percent(r?.cpu_percent??null),help:'进程 CPU 时间占比，100% 对应一个逻辑核心。趋势每 '+interval+' 取平均值，提示中保留峰值。'},
    {key:'rss',name:'常驻内存',value:size(r?.rss_bytes),help:'LayerNet 进程当前占用的物理内存。趋势每 '+interval+' 取末值，提示中保留峰值。'},
    {key:'p95',name:'API 延迟 P95',value:ms(r?.http_p95_ms),help:'近一分钟内 95% 的请求返回响应头所需的时间上界，按区间估算。趋势每 '+interval+' 取最高的 P95。'},
  ] as const
  return <SettingsGroup title="运行监控" actions={
    <ToggleGroup className="select-group" aria-label="监控时段" value={[range]} spacing={1} onValueChange={([v])=>{if(v==='1h'||v==='24h')setRange(v)}}>
      <ToggleGroupItem value="1h">近 1 小时</ToggleGroupItem><ToggleGroupItem value="24h">24 小时</ToggleGroupItem>
    </ToggleGroup>}>
    <div className="control-series">{metrics.map(m=><div key={m.key}>
      <div className="help-caption">{m.name}<HelpTip label={m.name}>{m.help}</HelpTip></div>
      <strong>{m.value}</strong>
      <LoadingBoundary fallback={<small>正在加载…</small>}>
        {query.data?.points.some(p=>p[m.key]!=null)?
          <Trend points={query.data.points} field={m.key} label={m.name} day={range==='24h'}/>:
          <small>{query.isLoading?'正在读取…':query.error?'历史不可用':'暂无采样'}</small>}
      </LoadingBoundary>
    </div>)}</div>
    {query.error&&<p className="notice" role="alert">{message(query.error)} <Button variant="link" onClick={()=>void query.refetch()}>重试</Button></p>}
  </SettingsGroup>
}

type Row=[string,string|number|null|undefined]
function Group({name,items,help}:{name:string;items:Row[];help?:string}){
  return <SettingsGroup title={name} help={help}>
    <dl>{items.map(([k,v])=><div key={k}><dt>{k}</dt><dd>{v??'—'}</dd></div>)}</dl>
  </SettingsGroup>
}

export function ControllerStatus({gateway,events}:{gateway?:Gateway;events?:()=>void}){
  const status=useQuery({...statusOptions,refetchInterval:5000})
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
  if(gateway) services.push(['Gateway',r?.gateway_connected==null?'—':(r.gateway_instances??'—')+' 个实例 · '+r.gateway_connected+' 已连接 · '+r.gateway_errors+' 异常'])
  if(gateway?.relay_data)services.push(['中继上行',rate(r?.relay_bps)])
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
      <SettingsGroup title="近期系统事件" actions={events&&<Button variant="link" onClick={events}>查看全部<ChevronRight/></Button>}>
        <Incidents recent={!!events}/>
      </SettingsGroup>
      <div className="control-grid">
        <Group name="版本与入口" help="HTTP 仅监听本机。ET 通告地址用于签发节点管理地址，可能与本机 TCP 监听地址不同。" items={[
          ['兼容客户端','EasyTier '+info.et],['ET 接入地址',info.management_addr??'未配置'],
          ...(info.management_listen&&info.management_listen!==info.management_addr?[['ET 本机监听',info.management_listen]] as Row[]:[]),
          ...(gateway?[['Gateway 模式',gateway.relay_data?'允许中继业务流量':'仅转发信令']] as Row[]:[]),
        ]}/>
        <Group name="接口与监控" help="本机请求需携带 X-LayerNet: 1。采集器可使用独立只读凭据读取指标。" items={[
          ['存活 / 就绪','/healthz · /readyz'],['Prometheus','/api/v1/metrics'],['接口说明','/api/v1/openapi.json'],['网络配置版本数',info.revisions],
        ]}/>
      </div>
    </>}
  </section>
}
