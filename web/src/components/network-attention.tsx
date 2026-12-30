import {useMemo,useState} from 'react'
import {ChevronRight,CircleAlert} from 'lucide-react'
import type {Network,NetworkEvent} from '@/api'
import type {WorkspaceLinks} from '@/lib/navigation'
import {networkHealth,affectedPaths} from '@/lib/network-health'
import {stamp} from '@/lib/time'
import {qualityLabel,reasonName} from '@/lib/link-quality'
import {percent} from '@/lib/link-format'
import {useTelemetry} from '@/queries/telemetry'
import {useOverlay} from '@/hooks/use-overlay'
import {Button,Sheet,SheetContent,SheetHeader,SheetTitle,SheetDescription,SheetFooter,ScrollPanel} from './ui'

type Props={
  network:Network
  events?:NetworkEvent[]
  stale?:boolean
  showDetail:(id:string)=>void
  openPath:WorkspaceLinks['openPath']
}

export function NetworkAttention(props:Props) {
  const [open,setOpen]=useState(false)
  const {network,stale}=props
  const health=useMemo(()=>networkHealth(network),[network])
  if(!health.count && !open)return null
  return <>
    {!!health.count && <section className="network-attention" aria-label="网络异常摘要">
      <strong><CircleAlert aria-hidden/>{stale?'上次快照':'需要关注'} · {health.count} 项</strong>
      <div className="min-w-0">
        {health.parts.map(part=><span key={part}>{part}</span>)}
        {health.gateways>0 && <span>涉及 {health.gateways} 台网关</span>}
      </div>
      <Button size="sm" variant="link" onClick={()=>setOpen(true)}>查看异常<ChevronRight/></Button>
    </section>}
    {open && <AttentionDetails {...props} health={health} dismiss={()=>setOpen(false)}/>}
  </>
}

function AttentionDetails({network,events,health,stale,showDetail,openPath,dismiss}:Props & {
  health:ReturnType<typeof networkHealth>;dismiss:()=>void
}) {
  const {rootProps,close}=useOverlay(dismiss)
  const {issues,degraded,count}=health
  const telemetry=useTelemetry(network,degraded>0)
  const paths=useMemo(()=>degraded?affectedPaths(network.nodes,telemetry.data):[],[network.nodes,telemetry.data,degraded])
  const last=new Map<string,NetworkEvent>()
  for(const e of events??[]){
    if(e.node_id && (e.kind==='offline'||e.kind==='error') && !last.has(e.node_id))last.set(e.node_id,e)
  }

  return <Sheet {...rootProps}>
    <SheetContent>
      <SheetHeader>
        <SheetTitle>{stale?'上次快照':'当前异常'} · {count} 项</SheetTitle>
        <SheetDescription>{network.name} · v{network.revision}</SheetDescription>
      </SheetHeader>
      <ScrollPanel className="body-fields">
        {!count && <p role="status" className="hint">当前没有待处理的节点或链路异常。</p>}
        {!!issues.length && <section>
          <h3>节点 · {issues.length} 台</h3>
          {issues.map(({node,role,subnets})=>{
            const event=last.get(node.id)
            return <div key={node.id} className="setting-line wrap">
              <div className="min-w-0 wrap-anywhere">
                <strong>{node.name}</strong> <span className={node.state==='error'?'red':'notice'}>{node.state==='error'?'同步失败':'离线'}</span>
                <small className="micro">{node.ip}{role && ' · '+role}{subnets>0 && ' · '+subnets+' 条子网路由'}</small>
                {node.error && <p className="red">{node.error}</p>}
                {event?.kind===node.state && <small className="micro">最近记录 {stamp(event.at)}</small>}
              </div>
              <Button variant="link" size="sm" aria-label={'查看节点 '+node.name} onClick={()=>showDetail(node.id)}>查看节点</Button>
            </div>
          })}
        </section>}
        {degraded>0 && <section>
          <h3>通信质量异常 · {degraded} 对</h3>
          {telemetry.error && <p className="notice">链路刷新失败，等待新的上报。</p>}
          {telemetry.isPending?<p className="hint">正在读取链路…</p>:paths.length!==degraded &&
            <p className="hint">当前快照中可定位 {paths.length} 对异常链路。</p>}
          {paths.map(path=><div className="setting-line wrap" key={path.from+':'+path.to}>
            <div className="min-w-0 wrap-anywhere">
              <strong>{path.source} → {path.target}</strong> <span className={path.quality.state==='critical'?'red':'notice'}>{qualityLabel(path.quality)} · {percent(path.loss)}</span>
              <small className="micro">{reasonName[path.quality.reason]} · 峰值 {percent(path.quality.peak_loss)} · {stamp(path.at)}</small>
            </div>
            <Button variant="link" size="sm" aria-label={'查看路径 '+path.source+' 至 '+path.target}
              onClick={()=>openPath(path.from,path.to)}>查看路径</Button>
          </div>)}
        </section>}
      </ScrollPanel>
      <SheetFooter><Button variant="ghost" onClick={close}>关闭详情</Button></SheetFooter>
    </SheetContent>
  </Sheet>
}
