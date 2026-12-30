import {Fragment} from 'react'
import {bytes,rate} from '@/lib/traffic'
import {duration} from '@/lib/time'
import type {Stats} from '@/api/telemetry'
import {QualityHistory} from './quality-history'
import {ArrowRight, ArrowRightLeft} from 'lucide-react'
import type {Network, NetworkNode} from '@/api'
import {nodeChoices, nodeLabel} from '@/components/resource-fields'
import {
  Badge, Button, Table, TableHeader, TableHead, TableBody, TableRow, TableCell, Combobox,
  ComboboxTrigger, ComboboxValue, ComboboxContent, ComboboxInput, ComboboxEmpty, ComboboxList,
  ComboboxItem, Tooltip, TooltipTrigger, TooltipContent, HelpTip,
} from '@/components/ui'
import {channelSummary,indexTargets} from '@/lib/connectivity'
import {elevated,fecLabel,overhead,qualityLabel,reasonName,role} from '@/lib/link-quality'
import {channelLabel, millis, percent, routeLabel} from '@/lib/link-format'
import {pair, peerName, missing, type Reading} from './readings'

function FecReading({channel}:{channel:Stats['peers'][number]}){
  const f=channel.fec
  if(!f?.active)return fecLabel(channel)
  return <span className="ln-fec-reading">
    <HelpTip label="已激活" variant="tag">
      <div className="ln-fec-tip">
      <strong>UDP 前向纠错 · 连接累计</strong>
      <div>发送 <span>{f.tx_sources} 原始包 · {f.tx_repairs} 纠错包</span></div>
      <div>接收 <span>{f.rx_sources} 原始包 · {f.rx_repairs} 纠错包</span></div>
      <div>原始发送 <span>{bytes(f.tx_source_bytes)}</span></div>
      <div>冗余发送 <span>{bytes(f.tx_repair_bytes)} · {overhead(f)}</span></div>
      <div>恢复 / 重复 / 无效 <span>{f.recovered} / {f.duplicates} / {f.invalid_packets}</span></div>
      <div>最近间隔冗余开销 <span>{overhead(f.delta)}</span></div>
      </div>
    </HelpTip>
    <small className="micro">恢复 {f.recovered} 包</small>
  </span>
}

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
          const {maxLoss}=channelSummary(channels)
          const primary=channels.find(c=>c.is_default)
          const stamp=readings.get(a.id)?.updated_at
          const selected=routeLabel(route,channels.length)
          const q=readings.get(a.id)?.quality?.[b.id]
          return <div key={a.id} className="path-direction">
            <div className="path-hops">
              <strong>{a.name}</strong><ArrowRight/>
              {next!=null && <><span>{route?.via_derp?'DERP':'下一跳 '+peerName(network,readings,next)}</span><ArrowRight/></>}
              <strong>{b.name}</strong>
              {route && <Badge variant="secondary" className="tag">{selected}</Badge>}
              {q && <strong data-quality={q.state}>{qualityLabel(q)}</strong>}
            </div>
            <div className="subtle">
              {!a.online?'来源节点离线':!readings.has(a.id)?'等待来源节点上报':!route?selected:<>
                <span>路径延迟 <strong>{millis(route.latency_ms)}</strong></span><span>代价 {route.cost}</span>
              </>}
              {!!stamp && <span>采集于 {new Date(stamp*1000).toLocaleTimeString('zh-CN',{hour12:false})}</span>}
            </div>
            {!!channels.length && <div className="subtle">
              <span>直连通道 {channels.length} 条</span>
              {primary?<span>默认 {primary.protocol.toUpperCase()} · <strong>{millis(primary.latency_ms)}</strong> ·
                <span className={elevated(primary)?'notice':''}> 丢包 {percent(primary.loss_rate)}</span></span>
                :<span>默认通道未知</span>}
              {(!primary||channels.length>1) && <span className={channels.some(elevated)?'notice':''}>
                {channels.length>1?'最高丢包':'丢包'} {percent(maxLoss)}
              </span>}
            </div>}
            {q && <div className="subtle">
              {q.reason!=='measured' && q.reason!=='relayed' && q.reason!=='pending' && <span>{reasonName[q.reason]}</span>}
              {!!channels.length && <span>健康 {q.healthy_channels} 条</span>}
              {q.since!=null && stamp!=null && <span>持续 {duration(stamp-(q.detected_at??q.since))} · 告警通道当前 {percent(q.alert_loss)} · 峰值 {percent(q.peak_loss)}</span>}
              {q.reconnects>0 && <span>重连 {q.reconnects} 次</span>}
              {q.default_switches>0 && <span>默认切换 {q.default_switches} 次</span>}
              {q.active_switches>0 && <span>活跃变化 {q.active_switches} 次</span>}
            </div>}
            {selected==='单跳' && <p className="hint mt-2">未上报直连通道</p>}
            {!!channels.length && (next!=null || !!route?.via_derp) && <p className="notice mt-2">有直连通道，当前选路经中继。</p>}
          </div>
        })}
      </div>
      <div className="path-channels">
        <div className="help-caption"><h2>直连通道 <small>{directions.reduce((n,d)=>n+d.channels.length,0)} 条上报</small></h2>
          <HelpTip label="直连通道">默认通道由客户端上报，活跃通道按近期流量估计。编号和时长从本次连续观测开始计算。波动取近一分钟相邻 RTT 的平均绝对差，探测丢包不反映 FEC 恢复后的业务丢包。</HelpTip>
        </div>
        {directions.some(d=>d.channels.length) ? <>
          <Table className="ln-quality-table" aria-label="双向通道">
            <TableHeader><TableRow>{['方向','连接方式','通道延迟','RTT 波动','探测丢包','发送','接收','FEC'].map(t=>
              <TableHead key={t}>{t}</TableHead>)}</TableRow></TableHeader>
            <TableBody>{directions.map(({a,b,channels})=>channels.map((c,i)=>
              <TableRow key={a.id+'-'+(c.channel??'row'+i)}>
                <TableCell data-kind="title" data-label="方向"><span className="path-hops"><strong>{a.name}</strong><ArrowRight/>{b.name}</span>
                  {c.channel!=null && <small className="micro">#{c.channel} · 已观测 {duration(c.observed_seconds??0)}</small>}
                </TableCell>
                <TableCell data-label="连接方式">{channelLabel(c)}
                  {!!role(c) && <small className={'micro '+(c.active||c.is_default?'blue':'')}>{role(c)}</small>}
                </TableCell>
                <TableCell data-label="通道延迟">{millis(c.latency_ms)}</TableCell>
                <TableCell data-label="RTT 波动">{millis(c.jitter_ms)}</TableCell>
                <TableCell data-label="探测丢包" className={elevated(c)?'notice':''}>{percent(c.loss_rate)}</TableCell>
                <TableCell data-label="发送">{rate(c.tx_bytes_per_sec==null?null:c.tx_bytes_per_sec*8)}<small className="micro">累计 {bytes(c.tx_bytes)}</small></TableCell>
                <TableCell data-label="接收">{rate(c.rx_bytes_per_sec==null?null:c.rx_bytes_per_sec*8)}<small className="micro">累计 {bytes(c.rx_bytes)}</small></TableCell>
                <TableCell data-label="FEC"><FecReading channel={c}/></TableCell>
              </TableRow>
            ))}</TableBody>
          </Table>
        </> : <p className="hint">双方暂无直连通道上报。</p>}
      </div>
      <QualityHistory network={network} source={source} target={target}/>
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
