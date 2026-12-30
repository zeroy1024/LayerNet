import {useState} from 'react'
import {useQuery} from '@tanstack/react-query'
import {CheckCircle2, CircleAlert} from 'lucide-react'
import {message, serverNowSec} from '@/api'
import type {Incident} from '@/api/system'
import {incidentsOptions} from '@/queries/system'
import {useOverlay} from '@/hooks/use-overlay'
import {Header} from '@/components/feature-header'
import {
  ScrollPanel, Alert, AlertDescription, Button, Dialog, DialogContent, DialogHeader, DialogTitle,
  DialogDescription,
} from '@/components/ui'
import {stamp, duration} from '@/lib/time'

const guidance:Record<string,string>={
  storage:'检查数据库连接、权限、可用空间和服务端错误日志。确认就绪检查恢复并且分钟采样继续更新。',
  disk:'数据目录所在文件系统的可用空间持续低于 10%。检查数据库、WAL 和备份占用。',
  connections:'一分钟内至少两台节点断开且未重连，数量超过剩余在线节点。检查管理入口和独立管理链路。',
  flapping:'检查活动中的上线与掉线记录，定位十分钟内反复接入的节点。',
  sync:'在节点列表核对待同步和失败的节点，再检查最近一次配置变更及回读错误。',
  telemetry:'核对节点的最近采集时间与版本。缺少有效上报时，流量和链路状态可能过期。',
  gateway:'检查 Gateway 接入地址、实例及客户端连接状态。',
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
export function Incidents({recent=false}:{recent?:boolean}){
  const [selected,setSelected]=useState<Incident>()
  const q=useQuery(incidentsOptions)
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
