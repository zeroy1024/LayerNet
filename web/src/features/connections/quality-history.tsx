import {useMemo,useState} from 'react'
import {ChevronDown} from 'lucide-react'
import type {Network,NetworkNode} from '@/api'
import {message} from '@/api'
import type {LinkRange,LinkHistory} from '@/api/telemetry'
import {useLinkHistory} from '@/queries/telemetry'
import {deferred,LoadingBoundary} from '@/components/deferred'
import {
  Button,Collapsible,CollapsibleContent,CollapsibleTrigger,HelpTip,ToggleGroup,ToggleGroupItem,
  Select,SelectTrigger,SelectValue,SelectContent,SelectItem,
} from '@/components/ui'
import {stamp} from '@/lib/time'
import {bytes} from '@/lib/traffic'
import {overhead,recoveryShare,protocolTone,type QualityMetric} from '@/lib/link-quality'

const Trend=deferred(async()=>(await import('./link-trend')).default)
const ranges:Record<LinkRange,string>={'15m':'15 分钟','1h':'1 小时','24h':'24 小时','7d':'7 天'}
const fields:Record<QualityMetric,string>={loss:'探测丢包',rtt_ms:'往返延迟',jitter_ms:'RTT 波动',bytes_per_sec:'收发速率',recovered:'恢复包数',overhead:'冗余开销'}
const items=Object.entries(fields).map(([value,label])=>({value:value as QualityMetric,label}))

function Records({history}:{history:LinkHistory}){
  const [limit,setLimit]=useState(8)
  const summary=useMemo(()=>{
    const changes=history.points.flatMap(p=>p.changes).reverse()
    const omitted=history.points.reduce((n,p)=>n+p.omitted,0)
    const reconnects=history.points.reduce((n,p)=>n+p.reconnects,0)
    const deltas=history.points.flatMap(p=>p.protocols.UDP?.fec??[])
    const sum=deltas.reduce((s,d)=>({tx_source_bytes:s.tx_source_bytes+d.tx_source_bytes,
      tx_repair_bytes:s.tx_repair_bytes+d.tx_repair_bytes,recovered:s.recovered+d.recovered,
      rx_sources:s.rx_sources+d.rx_sources,repairs:s.repairs+d.repairs}),
      {tx_source_bytes:0,tx_repair_bytes:0,recovered:0,rx_sources:0,repairs:0})
    return {changes,omitted,reconnects,sum,fec:!!deltas.length}
  },[history])
  const {changes,omitted,reconnects,sum,fec}=summary
  return <>
    {fec&&<div className="ln-fec-totals">
      <span className="help-caption">时段 FEC<HelpTip label="时段 FEC">仅统计可连续比较的 UDP 通道。冗余开销为纠错发送字节与原始发送字节之比。恢复计数不代表应用已经收到数据。</HelpTip></span>
      <span>发送纠错 <strong>{sum.repairs} 包</strong></span>
      <span>恢复 <strong>{sum.recovered} 包</strong></span>
      <span className="help-caption">恢复占比 <strong>{recoveryShare(sum)}</strong>
        <HelpTip label="恢复占比">恢复包除以收到的原始包与恢复包之和。重复、乱序会影响数值，不能用来推算实际丢包率。</HelpTip>
      </span>
      <span>原始发送 <strong>{bytes(sum.tx_source_bytes)}</strong></span>
      <span>冗余发送 <strong>{bytes(sum.tx_repair_bytes)}</strong></span><span>开销 <strong>{overhead(sum)}</strong></span>
    </div>}
    {!!(changes.length||omitted)&&<Collapsible className="ln-link-changes">
      <CollapsibleTrigger render={<Button variant="link" size="sm"/>}>
        通道变化 · {changes.length+omitted} 项{reconnects>0?' · 重连 '+reconnects+' 次':''}<ChevronDown/>
      </CollapsibleTrigger>
      <CollapsibleContent>
        {changes.slice(0,limit).map(({at,text},i)=><div key={at+'-'+i}><time>{stamp(at)}</time><span>{text}</span></div>)}
        {limit<changes.length && <Button variant="link" size="sm" onClick={()=>setLimit(n=>n+20)}>查看更多</Button>}
        {omitted>0&&<span className="hint">汇总时省略了 {omitted} 项变更</span>}
      </CollapsibleContent>
    </Collapsible>}
  </>
}

export function QualityHistory({network,source,target}:{
  network:Network;source:NetworkNode;target:NetworkNode
}){
  const [range,setRange]=useState<LinkRange>('15m')
  const [metric,setMetric]=useState<QualityMetric>('loss')
  const [filter,setFilter]=useState('')
  const {data,error,isPending,refetch}=useLinkHistory(network,source.id,target.id,range)
  const fec=metric==='recovered'||metric==='overhead'
  const all=useMemo(()=>Array.from(new Set(data?.points.flatMap(p=>Object.keys(p.protocols)))).sort(),[data])
  const selected=filter && all.includes(filter)?filter:''
  const protocols=useMemo(()=>fec?['UDP']:selected?[selected]:all,[all,fec,selected])
  return <section className="ln-quality-history" aria-label="链路历史">
    <div className="ln-quality-tools">
      <div className="help-caption">
        <h2>链路趋势 <small>{source.name} → {target.name}</small></h2>
        <HelpTip label="链路趋势">按来源节点和协议统计。探测丢包、RTT、波动取最高值，速率取通道收发总和的峰值，恢复包按区间累加。缺测处断开。</HelpTip>
      </div>
      <Select items={items} value={metric} onValueChange={v=>{if(v)setMetric(v)}}>
        <SelectTrigger aria-label="趋势指标"><SelectValue/></SelectTrigger>
        <SelectContent>{items.map(m=><SelectItem key={m.value} value={m.value}>{m.label}</SelectItem>)}</SelectContent>
      </Select>
      <ToggleGroup className="select-group" spacing={1} value={[range]} aria-label="链路时段"
        onValueChange={([v])=>{if(Object.hasOwn(ranges,v))setRange(v as LinkRange)}}>
        {Object.entries(ranges).map(([k,label])=><ToggleGroupItem key={k} value={k}>{label}</ToggleGroupItem>)}
      </ToggleGroup>
    </div>
    {isPending?<p className="hint" role="status">正在读取链路历史…</p>:error?
      <p className="notice" role="alert">{message(error)} <Button variant="link" onClick={()=>void refetch()}>重试</Button></p>:
      !data?.points.length?<p className="hint">此方向暂无历史采样。</p>:<>
      <div className="ln-protocol-legend">
        {fec?<span className="ln-series"><i data-proto="UDP" style={{borderColor:'var(--teal)'}}/>UDP</span>:all.map(proto=>
          <Button key={proto} variant="ghost" size="sm" className="ln-series" data-proto={proto}
            aria-label={'筛选 '+proto} aria-pressed={!selected||selected===proto} onClick={()=>setFilter(selected===proto?'':proto)}>
            <i data-proto={proto} style={{borderColor:'var(--'+protocolTone(proto)+')'}}/>{proto}
          </Button>)}
        <small>{data.span===5?'逐次采样':data.span===60?'每分钟汇总':'每 5 分钟汇总'}
          {data.at-data.points[data.points.length-1].at>Math.max(15,2*data.span) && ' · 最后观测 '+stamp(data.points[data.points.length-1].at)}
        </small>
      </div>
      <LoadingBoundary fallback={<p className="hint">正在加载趋势图…</p>}>
        <Trend history={data} metric={metric} label={fields[metric]} protocols={protocols}/>
      </LoadingBoundary>
      <Records key={source.id+target.id+range} history={data}/>
    </>}
  </section>
}
