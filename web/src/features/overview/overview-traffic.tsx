import {deferred,LoadingBoundary} from '@/components/deferred'
import {useOverviewSamples} from '@/queries/traffic'
import {useEffect, useMemo, useState} from 'react'
import {ArrowDown, ArrowRightLeft, ArrowUp, ChevronRight, CircleAlert, Hexagon} from 'lucide-react'
import {message, serverNowMs, serverNowSec, type Network} from '@/api'
import type {Telemetry} from '@/policy'
import {add, bytes, overviewHistory, periods, nodeSpeed, shortRates, rate, throughput, total, type Duplex} from '@/lib/traffic'
import {
  Alert, AlertDescription, Button, Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow, ToggleGroup, ToggleGroupItem,
  HelpTip,
} from '@/components/ui'
import {useViewChoice} from '@/hooks/use-view-choice'
import '@/overview-traffic.css'

const TrafficChart = deferred(async()=>(await import('@/traffic-chart')).default)
const missing:Duplex = {rx:null,tx:null}

type Props = {
  network:Network
  gatewayIds:ReadonlySet<string>
  telemetry?:Telemetry
  onNode:(id:string)=>void
}

function Reading({value}:{value:string}) {
  const [amount,unit]=value.split(' ')
  return <span className="traffic-reading">{amount}{unit && <> <small>{unit}</small></>}</span>
}

export function OverviewTraffic({network,gatewayIds,telemetry,onNode}:Props) {
  const [period,setPeriod]=useViewChoice('overview-range',Object.keys(periods),'15')
  const [order,setOrder]=useViewChoice('ranking',['live','day'],'live')
  const live=order==='live'
  const samples=useOverviewSamples(network)
  const snapshot=telemetry?.summary
  const readings=new Map(telemetry?.nodes.map(row=>[row.id,row]))
  const [minute,setMinute]=useState(()=>Math.floor(serverNowMs()/60_000))
  useEffect(()=>{
    setMinute(Math.floor(serverNowMs()/60_000))
    const timer=window.setInterval(()=>setMinute(Math.floor(serverNowMs()/60_000)),30_000)
    return ()=>window.clearInterval(timer)
  },[samples.dataUpdatedAt])
  const usage=useMemo(()=>overviewHistory(samples.data,network.nodes.map(n=>n.id),minute),
    [samples.data,network.nodes,minute])
  const current=snapshot?.current ?? {...missing}
  const rows=network.nodes.map(node=>{
    const summary=usage.nodes.get(node.id)!
    const row=readings.get(node.id)
    const speed=node.online ? nodeSpeed(row) : missing
    if (!snapshot) add(current,speed)
    const values=live ? speed : summary.day
    const trend=new Map(row?.trend)
    const recent=summary.recent.map(p=>({minute:p.minute,rx:trend.get(p.minute)??null,tx:null}))
    const shortSeries=recent.some(p=>total(p)!=null)
    return {node,values,amount:total(values),rank:row?.rank,
      recent:shortSeries?recent:summary.recent,shortSeries}
  }).sort((a,b)=>live && snapshot ? (a.rank??network.nodes.length)-(b.rank??network.nodes.length) : (b.amount??-1)-(a.amount??-1))
  const short=period==='15' && snapshot?.points.length ? shortRates(snapshot.points,serverNowSec()) : null
  const points=short??throughput(usage.points,Number(period),current)
  const peaks=short ? snapshot?.peak : samples.data?.peaks?.[period]
  const peak=(key:keyof Duplex)=>rate(Math.max(peaks?.[key]??-1,current[key]??-1))
  const format=live ? rate : bytes
  const send=live ? '上行' : '已发送'
  const receive=live ? '下行' : '已接收'
  const trend=live ? '近 15 分钟' : '24 小时合计'
  const reporting=rows.filter(row=>row.amount!=null).length
  const waiting=network.nodes.length>0 && samples.isPending
  const empty=waiting ? samples.isPaused ? '等待网络恢复…' : '正在读取流量…'
    : !rows.length ? '接入节点后可查看流量' : network.nodes.some(n=>n.online) ? '等待连续两次流量上报' : '暂无在线节点上报流量'
  return <>
    <section className="overview-throughput" aria-label="实时吞吐">
      <div className="throughput-head">
        <div className="help-caption"><h2>实时吞吐</h2>
          <HelpTip label="流量统计">同一传输在两端分别计入。近 15 分钟优先使用每 5 秒保存的速率，较长区间的历史速率按分钟平均。缺测或计数器回退时不计入。</HelpTip>
        </div>
        <div className="throughput-rates">
          <span className="blue"><ArrowUp/><span className="sr-only">上行</span><Reading value={rate(current.tx)}/></span>
          <span className="green"><ArrowDown/><span className="sr-only">下行</span><Reading value={rate(current.rx)}/></span>
        </div>
        <Select value={period} items={periods} onValueChange={value=>{if(value)setPeriod(value)}}>
          <SelectTrigger aria-label="流量时间范围"><SelectValue/></SelectTrigger>
          <SelectContent align="end">
            {Object.entries(periods).map(([value,label])=><SelectItem key={value} value={value}>{label}</SelectItem>)}
          </SelectContent>
        </Select>
      </div>
      {samples.error && <Alert variant="destructive"><CircleAlert/><AlertDescription>
        {message(samples.error)}{samples.data && ' 历史数据来自上次采样。'}
        <Button variant="link" disabled={samples.isFetching} onClick={()=>void samples.refetch()}>重试</Button>
      </AlertDescription></Alert>}
      <div className="throughput-plot">
        {points.some(p=>total(p)!=null) ?
          <LoadingBoundary fallback={<span role="status">正在载入流量图…</span>}>
            <TrafficChart mode="throughput" name={network.name} data={points} shortSeries={points===short}/>
          </LoadingBoundary> : <span role="status">{samples.error ? '历史流量暂不可用' : empty}</span>}
      </div>
      <div className="throughput-foot">
        <span>24 小时总流量 <strong>{bytes(total(usage.day))}</strong>
        </span>
        <span>峰值 <ArrowUp/>{peak('tx')} / <ArrowDown/>{peak('rx')}</span>
      </div>
    </section>
    <section className="overview-usage" aria-label="节点流量">
      <div className="usage-head">
        <h2>节点流量 <small>{live ? reporting ? reporting+' 台已采样' : network.nodes.some(n=>n.online)?'等待采样':'暂无在线节点' : '按收发总量'}</small></h2>
        <ToggleGroup className="select-group" spacing={1} aria-label="节点流量排序" value={[order]}
          onValueChange={([key])=>{if (key==='live'||key==='day') setOrder(key)}}>
          <ToggleGroupItem value="live">实时速率</ToggleGroupItem>
          <ToggleGroupItem value="day">24 小时</ToggleGroupItem>
        </ToggleGroup>
      </div>
      {rows.length===0 ? <p className="hint">此网络暂无节点。</p> :
        <Table className="usage-table" aria-label="节点流量" data-layout="ordered">
          <TableHeader><TableRow>
            <TableHead>节点</TableHead><TableHead>虚拟 IP</TableHead>
            <TableHead><ArrowUp className="blue" aria-hidden/>{send}</TableHead>
            <TableHead><ArrowDown className="green" aria-hidden/>{receive}</TableHead><TableHead>{trend}</TableHead>
            <TableHead aria-label="查看节点流量"/>
          </TableRow></TableHeader>
          <TableBody>{rows.map(({node,values,amount,recent,shortSeries})=><TableRow key={node.id}>
            <TableCell data-kind="title" data-label="节点">
              <Button variant="ghost" className="row-label" aria-label={'查看 '+node.name+' 的流量'} onClick={()=>onNode(node.id)}>
                <span className="avatar round" data-online={node.online} data-gateway={gatewayIds.has(node.id)}>
                  {gatewayIds.has(node.id) ? <ArrowRightLeft/> : <Hexagon/>}
                </span>
                <strong>{node.name}</strong>
                {!node.online && <small>{node.revoked?'已撤销授权':node.state==='waiting'?'待接入':'离线'}</small>}
              </Button>
            </TableCell>
            <TableCell data-label="虚拟 IP" className="sub">{node.ip}</TableCell>
            <TableCell data-label={send}><Reading value={format(values.tx)}/></TableCell>
            <TableCell data-label={receive}><Reading value={format(values.rx)}/></TableCell>
            <TableCell data-label={trend}>{!live ? <strong>{bytes(amount)}</strong> :
              recent.some(p=>total(p)!=null) ?
                <LoadingBoundary fallback="—"><TrafficChart mode="trend" name={node.name} data={recent} shortSeries={shortSeries}/></LoadingBoundary> : '—'}
            </TableCell>
            <TableCell aria-hidden="true"><ChevronRight/></TableCell>
          </TableRow>)}</TableBody>
        </Table>}
    </section>
  </>
}
