import {useListState,useMatrixViewport} from '@/hooks/use-list-history'
import {Grid3X3,List} from 'lucide-react'
import {TargetList} from './target-list'
import {useMemo, useState} from 'react'
import type {Network, NetworkNode} from '@/api'
import {
  Badge, Button, Table, TableHeader, TableHead, TableBody, TableRow, TableCell, ToggleGroup,
  ToggleGroupItem, Tooltip, TooltipTrigger, TooltipContent, HelpTip, Select, SelectTrigger,
  SelectValue, SelectContent, SelectItem,
} from '@/components/ui'
import {alerting,channelLoss,qualityLabel,fecCount,role,fecLabel} from '@/lib/link-quality'
import {channelSummary, indexTargets} from '@/lib/connectivity'
import {channelLabel, millis, percent, routeLabel} from '@/lib/link-format'
import {pair, peerName, metrics, missing, type Reading, type Metric} from './readings'

function MatrixDetails({network,readings,from,to}:{
  network:Network; readings:Reading; from:NetworkNode; to?:NetworkNode
}) {
  if (!to) return null
  const {channels,next,route}=pair(from,to,readings)
  const quality=readings.get(from.id)?.quality?.[to.id]
  return <div className="ln-channel-details">
    <div><strong>{from.name} → {to.name}</strong>
      <span>{qualityLabel(quality)} · {channels.length} 条通道</span>
    </div>
    {channels.map((c,i)=><div key={i}>
      <span>{[channelLabel(c),role(c),c.fec && 'FEC '+fecLabel(c)].filter(Boolean).join(' · ')}</span>
      <strong>{millis(c.latency_ms)}</strong>
      <span>丢包 {percent(c.loss_rate)}</span>
    </div>)}
    {route?.via_derp ? <p>选路经 DERP 中继 · 路径延迟 {millis(route.latency_ms)}</p> :
      next!=null ? <p>经 {peerName(network,readings,next)} 中继</p> :
      <p>{routeLabel(route,channels.length)}{!channels.length && ' · 未上报直连通道'}</p>}
  </div>
}

const metricLabels={质量:'上报方向的通信质量',延迟:'最低延迟',丢包:'探测丢包率',协议:'通道协议',FEC:'已激活 FEC 的 UDP 通道数 / UDP 通道总数'}
const scopes=['最差','默认','活跃']
const matrixPageSize=16

export function Matrix({network,readings,inspect,metric,setMetric}:{
  network:Network; readings:Reading; inspect:(from:string,to:string)=>void
  metric:Metric; setMetric:(value:Metric)=>void
}) {
  const [scope,setScope]=useState('最差')
  const [list,showList]=useListState('showTargets',false)
  return <>
    <div className="ln-matrix-options">
      <div className="help-caption"><h2>直连通道 <small>{readings.size} / {network.nodes.length} 节点已上报</small></h2>
        <HelpTip label="直连通道">{list?
          '各项指标取自所选来源到目标的直连通道。丢包超限用于排查单条通道。通信质量还考虑持续时间、通道角色和替代路径。':
          '行是来源，列是目标。每格显示'+metricLabels[metric]+'，角标为通道数。'+(metric==='丢包'?'多条活跃通道取最高值。缺少默认或活跃通道时不补值。':'')}</HelpTip>
      </div>
      <Button size="sm" variant="outline" aria-label={list?'切换到矩阵':'切换到列表'} onClick={()=>showList(!list)}>
        {list?<><Grid3X3/>矩阵</>:<><List/>列表</>}
      </Button>
      {!list && metric==='丢包' && <Select value={scope} items={scopes.map(value=>({value,label:value+'通道'}))}
        onValueChange={v=>{if(v)setScope(v)}}>
        <SelectTrigger aria-label="丢包统计范围"><SelectValue/></SelectTrigger>
        <SelectContent>{scopes.map(v=><SelectItem key={v} value={v}>{v}通道</SelectItem>)}</SelectContent>
      </Select>}
      {!list && <ToggleGroup className="select-group" aria-label="矩阵指标" value={[metric]} spacing={1}
        onValueChange={([next])=>setMetric(metrics.find(m=>m===next) ?? metric)}>
        {metrics.map(m=><ToggleGroupItem key={m} value={m}>{m}</ToggleGroupItem>)}
      </ToggleGroup>}
    </div>
    {list?<TargetList network={network} readings={readings} inspect={inspect}/>:
      <Cells scope={scope} network={network} readings={readings} inspect={inspect} metric={metric}/>}
  </>
}

function Cells({network,readings,inspect,metric,scope}:{scope:string;
  network:Network; readings:Reading; inspect:(from:string,to:string)=>void; metric:Metric
}) {
  const [axis,setAxis]=useState<{from:string;to:string}>()
  const [sourcePage,setSourcePage]=useListState('sourcePage',0)
  const [targetPage,setTargetPage]=useListState('targetPage',0)
  const viewport=useMatrixViewport()
  const total=network.nodes.length
  const pages=Math.ceil(total/matrixPageSize)
  const pageIndex=(page:number)=>Math.min(page,pages-1)
  const start=pageIndex(sourcePage)*matrixPageSize
  const left=pageIndex(targetPage)*matrixPageSize
  const targets=network.nodes.slice(left,left+matrixPageSize)
  const sources=useMemo(()=>network.nodes.slice(start,start+matrixPageSize).map(from=>({
    from,lookup:indexTargets(readings.get(from.id)?.stats),
  })),[network.nodes,readings,start])
  const ranges=Array.from({length:pages},(_,i)=>({
    value:i,label:(i*matrixPageSize+1)+' – '+Math.min(total,(i+1)*matrixPageSize),
  }))
  function pager(label:string,page:number,change:(page:number)=>void) {
    return <div className="flex items-center gap-2">
      <span className="sub">{label}</span>
      <Select items={ranges} value={pageIndex(page)} onValueChange={value=>{
        if (value!=null) {setAxis(undefined);change(value)}
      }}>
        <SelectTrigger aria-label={label+'节点范围'}><SelectValue/></SelectTrigger>
        <SelectContent>{ranges.map(r=><SelectItem key={r.value} value={r.value}>{r.label}</SelectItem>)}</SelectContent>
      </Select>
    </div>
  }
  return <>
    {pages>1 && <div className="ln-matrix-ranges flex flex-wrap items-center gap-3 mb-3">
      {pager('来源',sourcePage,setSourcePage)}
      {pager('目标',targetPage,setTargetPage)}
      <span className="hint">共 {total} 个节点</span>
    </div>}
      <Table aria-label="链路矩阵" data-layout="matrix" viewport={
        <div ref={viewport} className="table-wrap ln-matrix" role="region" aria-label="链路矩阵滚动区域" tabIndex={0}
          onPointerLeave={()=>setAxis(undefined)} onBlur={()=>setAxis(undefined)}/>
      }><TableHeader><TableRow><TableHead scope="col">来源 / 目标</TableHead>
        {targets.map(n=><TableHead key={n.id} scope="col" data-axis={axis?.to===n.id}>{n.name}</TableHead>)}</TableRow></TableHeader>
        <TableBody>{sources.map(({from,lookup})=><Tooltip key={from.id}>{({payload})=><>
          <TableRow><TableHead scope="row" data-axis={axis?.from===from.id}>{from.name}</TableHead>
          {targets.map(to=>{
            if (to.id===from.id) return <TableCell key={to.id} className="ln-self">·</TableCell>
            const {channels,route,next} = lookup(to.ip,readings.get(to.id)?.stats?.peer_id)
            const {minLatency,maxLoss,protocols}=channelSummary(channels)
            const quality=readings.get(from.id)?.quality?.[to.id]
            const degraded=alerting(quality?.state)
            const selected=routeLabel(route,channels.length)
            const relay=next!=null || !!route?.via_derp
            const value=metric==='质量'?qualityLabel(quality):metric==='FEC'?fecCount(channels):
              metric==='延迟' ? millis(minLatency) : metric==='丢包' ? percent(channelLoss(channels,scope)) :
              protocols.join(' / ')
            const fallback=route ? selected : missing
            const description=channels.length ? [
              selected,channels.length+' 条通道',metricLabels[metric]+(value===missing?'未测':value),
              degraded && metric!=='丢包' && '最高丢包率'+percent(maxLoss),
            ].filter(Boolean).join('，') : fallback===missing?'暂无直连数据':fallback
            const focus=()=>setAxis({from:from.id,to:to.id})
            return <TableCell key={to.id}>
              <TooltipTrigger payload={to.id} onPointerEnter={focus} onFocus={focus} delay={200}
                render={<Button variant="ghost" data-quality={quality?.state} data-degraded={degraded} className={channels.length&&!relay?'ln-connected':''} aria-label={from.name+' 至 '+to.name}
                  aria-description={description}
                  onClick={()=>inspect(from.id,to.id)}/>}>
                {channels.length>1 && <Badge aria-hidden="true" variant="secondary">{channels.length}</Badge>}
                <span className="ln-matrix-value">{channels.length ? value : fallback}
                  {!!channels.length && relay && <small className="ln-relay-choice">{selected}</small>}
                </span>
              </TooltipTrigger>
            </TableCell>
          })}
          </TableRow>
          <TooltipContent className="ln-matrix-tip">
            <MatrixDetails network={network} readings={readings} from={from} to={targets.find(n=>n.id===payload)}/>
          </TooltipContent>
        </>}</Tooltip>)}</TableBody>
      </Table>
  </>
}
