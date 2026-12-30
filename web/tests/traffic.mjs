import {test} from 'node:test'
import assert from 'node:assert/strict'
import {history,mirrorTraffic,nodeSpeed,shortRates,overviewHistory,trafficTimeAxis} from '../src/lib/traffic.ts'

import {freshSnapshot} from '../src/lib/runtime.ts'
import {invalidations} from '../src/queries/invalidation.ts'

test('刷新后首个快照即可显示速率，零值和缺测分开处理',()=>{
  const node={id:'a',revision:2,online:true}
  const row={...node,updated_at:10,rank:0,stats:{rx_bytes_per_sec:0,tx_bytes_per_sec:3.5}}
  const data={nodes:[row],summary:{direct:0}}
  const {snapshot,expires}=freshSnapshot({nodes:[node]},data,11)
  assert.equal(snapshot,data)
  assert.equal(expires,40)
  assert.deepEqual(nodeSpeed(snapshot.nodes[0]),{rx:0,tx:28})
  assert.deepEqual(nodeSpeed({...row,stats:{rx_bytes:200,tx_bytes:50}}),{rx:null,tx:null})
  for (const [member,now] of [[node,40],[{...node,online:false},12],[{...node,revision:3},12]]) {
    const result=freshSnapshot({nodes:[member]},data,now).snapshot
    assert.equal(result.summary,undefined)
    assert.equal(result.nodes[0].rank,undefined)
    assert.deepEqual(nodeSpeed(result.nodes[0]),{rx:null,tx:null})
  }
})

test('短周期按服务端时间对齐，不补齐缺口或复用过期速率',()=>{
  const sample={minute:14+11/12,rx:0,tx:8}
  const points=shortRates([{...sample,minute:0},sample],900)
  assert.equal(points.length,180)
  assert.equal(points[0].rx,null)
  assert.deepEqual(points.at(-2),sample)
  assert.deepEqual(points.at(-1),{minute:15,rx:null,tx:null})
})

test('实时刻度跟随本地整分移动，提示保留五秒精度，末端优先显示现在',()=>{
  const end=new Date(2026,11,29,13,9,50).getTime()/1000
  const axis=trafficTimeAxis(shortRates([],end),true,820)
  assert.deepEqual([...axis.ticks.values()],['12:55','13:00','13:05','现在'])
  assert.equal(axis.labels[0],'12:54:55')
  assert.equal(axis.labels.at(-1),'13:09:50')
  const next=trafficTimeAxis(shortRates([],end+15),true,820)
  assert.deepEqual([...next.ticks.values()],['13:00','13:05','现在'])
  assert.equal(next.ticks.get(58),'13:00')
  assert.equal(next.labels.at(-1),'13:10:05')
})

test('分钟图对齐自然时间，跨日显示日期，窄屏减少刻度但保留所有提示',()=>{
  const end=new Date(2027,0,1,0,10).getTime()/60_000
  const data=history([],[],end).points
  const axis=(minutes,width=800)=>trafficTimeAxis(data.slice(-minutes),false,width)
  assert.deepEqual([...axis(15).ticks.values()],['00:00','00:05','现在'])
  assert.deepEqual([...axis(60).ticks.values()],['23:15','23:30','23:45','00:00','现在'])
  assert.deepEqual([...axis(360).ticks.values()],['19:00','20:00','21:00','22:00','23:00','现在'])
  const wide=axis(1440), narrow=axis(1440,320)
  assert.deepEqual([...wide.ticks.values()],['04:00','08:00','12:00','16:00','20:00','现在'])
  assert.deepEqual([...narrow.ticks.values()],['08:00','16:00','现在'])
  assert.deepEqual(wide.labels,narrow.labels)
  assert.equal(wide.labels[0],'12/31 00:11')
  assert.equal(wide.labels.at(-1),'01/01 00:10')
  const live=trafficTimeAxis(shortRates([],end*60),true,320)
  assert.equal(live.labels[0],'12/31 23:55:05')
  assert.equal(live.labels.at(-1),'01/01 00:10:00')
})

test('镜像吞吐图按双向峰值定刻度，下行仅绘制时取负，保留零值和缺测',()=>{
  const points=[{minute:1,tx:1200,rx:9360},{minute:2,tx:null,rx:0},{minute:3,tx:0,rx:null}]
  const {tx,rx,interval,formatValue}=mirrorTraffic(points,['00:01','00:02','00:03'],true)
  assert.deepEqual(tx.map(p=>p.value),[1200,null,0])
  assert.deepEqual(rx.map(p=>p.value),[-9360,0,null])
  assert.equal(interval,5000)
  assert.equal(points[0].rx,9360)
  assert.equal(formatValue(rx[0].value),'9.36 Kbps')
  assert.equal(formatValue(0),'0 bps')
  assert.equal(formatValue(null),'—')
})

test('节点流量图按字节显示，单向和全零采样都有有效刻度',()=>{
  const chart=(tx,rx)=>mirrorTraffic([{minute:1,tx,rx}],['00:01'],false)
  const sent=chart(4096,null)
  assert.equal(sent.interval,2048)
  assert.equal(sent.formatValue(sent.tx[0].value),'4 KB')
  assert.equal(sent.rx[0].value,null)
  const received=chart(null,2560)
  assert.equal(received.formatValue(received.rx[0].value),'2.5 KB')
  const zero=chart(0,0)
  assert.equal(zero.interval,1)
  assert.equal(zero.formatValue(zero.rx[0].value),'0 B')
})

test('不同网络的通知只刷新相关查询，节点事件覆盖同批重复的遥测',()=>{
  assert.deepEqual(invalidations(new Set(['stats:a','events:b'])),[['stats','a'],['networks'],['events','b']])
  const queries=invalidations(new Set(['node:a','stats:a','config:a']))
  assert.equal(queries.filter(([k])=>k==='stats').length,1)
  assert.ok(queries.some(([k,id])=>k==='history'&&id==='a'))
  assert.ok(!queries.some(([k])=>k==='samples'||k==='policy'))
  assert.ok(invalidations(new Set(['refresh'])).some(([k])=>k==='networks'))
})

test('历史按节点和周期计算，排除断档并分别处理每个方向的回退',()=>{
  const sample=(minute,rx,tx,counter_epoch)=>({node_id:'a',minute,rx,tx,counter_epoch})
  const result=history([
    sample(-1,1,1,null),sample(0,9,9,null),
    sample(1,10,10,'first'),sample(2,20,30,'first'),sample(3,999,999,'new'),
    sample(4,1000,2,'new'),sample(6,1200,3,'new'),sample(7,10,10,'new'),
  ],['a'],7)
  assert.deepEqual(result.day,{rx:11,tx:27})
  assert.deepEqual(result.points.at(-8),{minute:0,rx:null,tx:null})
  assert.deepEqual(result.points.at(-6),{minute:2,rx:10,tx:20})
  assert.deepEqual(result.points.at(-5),{minute:3,rx:null,tx:null})
  assert.deepEqual(result.points.at(-1),{minute:7,rx:null,tx:7})
})

test('总览汇总按分钟对齐，未采集节点保持空值，图表保留真实缺口和零值',()=>{
  const data={points:[{minute:99,rx:0,tx:10},{minute:97,rx:7,tx:null}],nodes:[
    {node_id:'a',day:{rx:7,tx:10},recent:[{minute:97,rx:7,tx:null},{minute:99,rx:0,tx:10}]},
  ]}
  const result=overviewHistory(data,['a','b'],100)
  assert.equal(result.points.length,1440)
  assert.deepEqual(result.day,{rx:7,tx:10})
  assert.deepEqual(result.nodes.get('b').day,{rx:null,tx:null})
  assert.deepEqual(result.nodes.get('a').recent,result.points.slice(-15))
  assert.deepEqual(result.points.at(-3),{minute:98,rx:null,tx:null})
  assert.deepEqual(result.points.at(-2),{minute:99,rx:0,tx:10})
})
