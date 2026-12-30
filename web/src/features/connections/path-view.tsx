import {Fragment} from 'react'
import {bytes} from '@/lib/traffic'
import {ArrowRight, ArrowRightLeft} from 'lucide-react'
import type {Network, NetworkNode} from '@/api'
import {nodeChoices, nodeLabel} from '@/components/resource-fields'
import {
  Badge, Button, Table, TableHeader, TableHead, TableBody, TableRow, TableCell, Combobox,
  ComboboxTrigger, ComboboxValue, ComboboxContent, ComboboxInput, ComboboxEmpty, ComboboxList,
  ComboboxItem, Tooltip, TooltipTrigger, TooltipContent, HelpTip,
} from '@/components/ui'
import {lossLimit,channelSummary,indexTargets} from '@/lib/connectivity'
import {channelLabel, millis, percent, routeLabel} from '@/lib/link-format'
import {pair, peerName, missing, type Reading} from './readings'

export function PathView({network, readings, source, target, inspect}:{
  network: Network; readings:Reading; source:NetworkNode; target?:NetworkNode; inspect:(from:string,to:string)=>void
}) {
  const from = readings.get(source.id)?.stats
  const lookup=indexTargets(from)
  const {channels,route,next} = target ? lookup(target.ip,readings.get(target.id)?.stats?.peer_id) : {channels:[],route:undefined,next:undefined}
  const reverse=target && pair(target,source,readings)
  const directions=target && reverse ? [
    {a:source,b:target,channels,route,next}, {a:target,b:source,...reverse},
  ] : []
  const endpoints = [
    {label:'来源节点', selected:source, nodes:network.nodes,
      select:(id:string)=>inspect(id,id===target?.id ? source.id : target?.id ?? '')},
    {label:'目标节点', selected:target, nodes:network.nodes.filter(n=>n.id!==source.id),
      select:(id:string)=>inspect(source.id,id)},
  ]
  return <>
    <div className="ln-path">
      {endpoints.map(({label,selected,nodes,select},index)=><Fragment key={label}>
        <div className="path-endpoint">
        <span className="subtle">{label}</span>
        <Combobox {...nodeChoices(nodes,selected?.id)} disabled={!selected} onValueChange={item=>{
          if (item && nodes.some(n=>n.id===item.id)) select(item.id)
        }}>
          <ComboboxTrigger render={<Button variant="outline"/>} aria-label={label} aria-description={selected && nodeLabel(selected)}>
            <span className="min-w-0 truncate"><ComboboxValue placeholder="尚无其他节点"/></span>
          </ComboboxTrigger>
          <ComboboxContent>
            <ComboboxInput showTrigger={false} aria-label={'搜索'+label} placeholder="搜索名称或虚拟 IP"/>
            <ComboboxEmpty>没有匹配的节点</ComboboxEmpty>
            <ComboboxList>{(n:NetworkNode)=>
              <ComboboxItem key={n.id} value={n}><span className="min-w-0 wrap-anywhere">{nodeLabel(n)}</span></ComboboxItem>}
            </ComboboxList>
          </ComboboxContent>
        </Combobox>
        </div>
        {index===0 && <Tooltip disabled={!target}>
          <TooltipTrigger render={<Button variant="ghost" size="icon" className="ln-swap" disabled={!target}
            aria-label="交换起点和终点" onClick={()=>target&&inspect(target.id,source.id)}/>}>
            <ArrowRightLeft/>
          </TooltipTrigger>
          <TooltipContent>交换起点和终点</TooltipContent>
        </Tooltip>}
      </Fragment>)}
    </div>
    {!target ? <p className="notice-row">需要至少两个节点来分析路径。</p> : <>
      <div className="ln-path-result">
        {directions.map(({a,b,route,next,channels})=>{
          const {minLatency,maxLoss}=channelSummary(channels)
          const stamp=readings.get(a.id)?.updated_at
          const selected=routeLabel(route,channels.length)
          return <div key={a.id} className="path-direction">
            <div className="path-hops">
              <strong>{a.name}</strong><ArrowRight/>
              {next!=null && <><span>{route?.via_derp?'DERP':'下一跳 '+peerName(network,readings,next)}</span><ArrowRight/></>}
              <strong>{b.name}</strong>
              {route && <Badge variant="secondary" className="tag">{selected}</Badge>}
            </div>
            <div className="subtle">
              {!a.online?'来源节点离线':!readings.has(a.id)?'等待来源节点上报':!route?selected:<>
                <span>路径延迟 <strong>{millis(route.latency_ms)}</strong></span><span>代价 {route.cost}</span>
              </>}
              {!!stamp && <span>采集于 {new Date(stamp*1000).toLocaleTimeString('zh-CN',{hour12:false})}</span>}
            </div>
            {!!channels.length && <div className="subtle">
              <span>直连通道 {channels.length} 条</span>
              <span>{channels.length>1?'最低延迟':'延迟'} <strong>{millis(minLatency)}</strong></span>
              <span className={maxLoss!=null && maxLoss>lossLimit?'notice':''}>
                {channels.length>1?'最高丢包':'丢包'} {percent(maxLoss)}
              </span>
            </div>}
            {selected==='单跳' && <p className="hint mt-2">未上报直连通道</p>}
            {!!channels.length && (next!=null || !!route?.via_derp) && <p className="notice mt-2">有直连通道，当前选路经中继。</p>}
          </div>
        })}
      </div>
      <div className="path-channels">
        <div className="help-caption"><h2>直连通道 <small>{directions.reduce((n,d)=>n+d.channels.length,0)} 条上报</small></h2>
          <HelpTip label="直连通道">每个节点独立测量通道。路径延迟来自路由表，实际选路可能经过中继。</HelpTip>
        </div>
        {directions.some(d=>d.channels.length) ? <>
          <Table aria-label="双向通道">
            <TableHeader><TableRow>{['方向','连接方式','通道延迟','丢包率','累计发送','累计接收'].map(t=>
              <TableHead key={t}>{t}</TableHead>)}</TableRow></TableHeader>
            <TableBody>{directions.map(({a,b,channels})=>channels.map((c,i)=>
              <TableRow key={a.id+'-'+i}>
                <TableCell data-kind="title" data-label="方向"><span className="path-hops"><strong>{a.name}</strong><ArrowRight/>{b.name}</span></TableCell>
                <TableCell data-label="连接方式">{channelLabel(c)}</TableCell>
                <TableCell data-label="通道延迟">{millis(c.latency_ms)}</TableCell>
                <TableCell data-label="丢包率" className={c.loss_rate!=null && c.loss_rate>lossLimit?'notice':''}>{percent(c.loss_rate)}</TableCell>
                <TableCell data-label="累计发送">{bytes(c.tx_bytes)}</TableCell>
                <TableCell data-label="累计接收">{bytes(c.rx_bytes)}</TableCell>
              </TableRow>
            ))}</TableBody>
          </Table>
        </> : <p className="hint">双方暂无直连通道上报。</p>}
      </div>
    </>}
    <section className="ln-routes">
      <h2>{source.name} 的路由表 {from && <small>{from.routes.length} 条</small>}</h2>
      {!from?.routes.length ? <p className="hint">暂无路由上报。</p> :
      <div className="table-wrap">
        <Table aria-label="客户端路由表"><TableHeader><TableRow><TableHead>目标</TableHead><TableHead>虚拟地址</TableHead><TableHead>下一跳</TableHead><TableHead>代价</TableHead><TableHead>发布的网段</TableHead><TableHead>路径延迟</TableHead></TableRow></TableHeader>
          <TableBody>{from.routes.map((r,i)=><TableRow key={r.peer_id+'-'+i} data-result={r===route || undefined}>
            <TableCell data-label="目标" data-kind="title">{r.hostname||peerName(network,readings,r.peer_id)}</TableCell>
            <TableCell data-label="虚拟地址">{r.ip||missing}</TableCell>
            <TableCell data-label="下一跳">{r.next_hop!==r.peer_id && !r.via_derp ? peerName(network,readings,r.next_hop) : routeLabel(r,lookup(r.ip,r.peer_id).channels.length)}</TableCell>
            <TableCell data-label="代价">{r.cost}</TableCell>
            <TableCell data-label="发布的网段">{r.cidrs.join(' · ')||missing}</TableCell>
            <TableCell data-label="路径延迟">{millis(r.latency_ms)}</TableCell>
          </TableRow>)}</TableBody>
        </Table>
      </div>}
    </section>
  </>
}
