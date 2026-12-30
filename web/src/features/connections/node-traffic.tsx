import {deferred,LoadingBoundary} from '@/components/deferred'
import {useEffect, useMemo, useState} from 'react'
import {useSamples} from '@/queries/traffic'
import {useViewChoice} from '@/hooks/use-view-choice'
import {add, bytes, history, periods, total, type Duplex} from '@/lib/traffic'
import {CircleAlert, Activity, ArrowDown, ArrowUp} from 'lucide-react'
import {message, serverNowMs, type Network, type NetworkNode} from '@/api'
import {
  Alert, AlertDescription, Button, HelpTip, Select, SelectTrigger, SelectValue, SelectContent,
  SelectItem,
} from '@/components/ui'

const TrafficChart = deferred(async()=>(await import('@/traffic-chart')).default)

export function NodeTraffic({network,node}:{network:Network; node:NetworkNode}) {
  const samples = useSamples(network,node.id)
  const [minute,setMinute]=useState(()=>Math.floor(serverNowMs()/60_000))
  useEffect(()=>{
    const update=()=>setMinute(Math.floor(serverNowMs()/60_000))
    update()
    const timer=window.setInterval(update,30_000)
    return ()=>window.clearInterval(timer)
  },[samples.dataUpdatedAt])
  const {points} = useMemo(()=>history(samples.data?.samples??[],[node.id],minute), [samples.data,node.id,minute])
  const [range,setRange]=useViewChoice('traffic-range',Object.keys(periods),'')
  const start=points.findIndex(p=>total(p)!=null)
  const span=start<0 ? 0 : points.length-start
  const period=range || Object.keys(periods).find(k=>Number(k)>=span) || '1440'
  const slice=useMemo(()=>points.slice(-Number(period)),[points,period])
  const sum:Duplex={rx:null,tx:null}
  let coverage=0
  for (const point of slice) {
    if (total(point)==null) continue
    add(sum,point)
    coverage++
  }
  return <section className="ln-traffic" aria-label="节点流量">
    <div className="ln-traffic-head">
      <div className="help-caption"><h3>节点流量</h3>
        <HelpTip label="节点流量">图中显示每分钟收发量。缺少相邻采样或计数器归零的分钟留空，未计入区间总量。</HelpTip>
      </div>
      <Select items={periods} value={period} onValueChange={n=>{if(n)setRange(n)}}>
        <SelectTrigger aria-label="节点流量时间范围"><SelectValue/></SelectTrigger>
        <SelectContent align="end">
          {Object.entries(periods).map(([value,label])=><SelectItem key={value} value={value}>{label}</SelectItem>)}
        </SelectContent>
      </Select>
    </div>
    {coverage>0 && <div className="traffic-measures">
      <span className="status blue"><ArrowUp/>发送 <strong>{bytes(sum.tx)}</strong></span>
      <span className="status green"><ArrowDown/>接收 <strong>{bytes(sum.rx)}</strong></span>
    </div>}
    {samples.error && <Alert variant="destructive"><CircleAlert/><AlertDescription>
      {message(samples.error)}{coverage>0 && ' 当前显示上次读取的流量。'}
      <Button variant="link" disabled={samples.isFetching} onClick={()=>void samples.refetch()}>重试</Button>
    </AlertDescription></Alert>}
    {coverage>0 ?
      <LoadingBoundary fallback={<div className="ln-no-samples" role="status">正在载入流量图…</div>}>
        <TrafficChart name={node.name} data={slice}/>
      </LoadingBoundary> :
      !samples.error && <div className="ln-no-samples" role="status">
        <span><Activity size="var(--icon-md)"/>{samples.isPaused?'等待网络恢复…':samples.isPending?'正在加载历史流量…':'该时段暂无连续两分钟的采样'}</span>
        {span>0 && <Button variant="link" onClick={()=>setRange('1440')}>查看近 24 小时</Button>}
      </div>}
    {coverage>0 && <div className="ln-traffic-foot">
      <span>区间总量 <strong>{bytes(total(sum))}</strong></span>
      <span>覆盖 {coverage} / {period} 分钟</span>
    </div>}
  </section>
}
