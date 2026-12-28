import {test} from 'node:test'
import assert from 'node:assert/strict'
import {history,nodeSpeed,shortRates,overviewHistory} from '../src/lib/traffic.ts'

import {freshSnapshot,invalidations} from '../src/lib/runtime.ts'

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
    sample(1,10,10,null),sample(2,20,30,null),sample(3,999,999,'new'),
    sample(4,1000,2,'new'),sample(6,1200,3,'new'),sample(7,10,10,'new'),
  ],['a'],7)
  assert.deepEqual(result.day,{rx:11,tx:27})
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
