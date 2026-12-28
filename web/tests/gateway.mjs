import test from 'node:test'
import assert from 'node:assert/strict'
import {gatewayLabel, gatewaySummary, punchDisabled} from '../src/lib/gateway.ts'

test('Gateway 只统计在线正式节点的实际连接状态',()=>{
  const nodes=['a','b','c','d','e','f'].map(id=>({id,online:id!=='f',observing:id==='e'}))
  const report=(id,gateway)=>({id,online:true,stats:{gateway}})
  const stats={nodes:[report('a','connected'),report('b','connecting'),report('c','error'),report('d'),
    report('e','connected'),report('f','connected'),report('outside','connected')]}
  const policy={defaults:{udp_punch:true,tcp_punch:false},overrides:{a:{udp_punch:false},b:{udp_punch:false,tcp_punch:true}}}
  assert.equal(punchDisabled(policy,'a'),true)
  assert.equal(punchDisabled(policy,'b'),false)
  assert.equal(punchDisabled(policy,'c'),false)
  assert.deepEqual(gatewaySummary(nodes,policy,stats),{
    label:'1 台已连接 · 1 台连接中 · 1 台连接异常 · 1 台未上报',disabled:1,failed:1,
  })
  assert.equal(gatewaySummary(nodes,policy).label,'4 台未上报')
  nodes[0].revoked=true
  policy.network_options={credentials:{c:{}}}
  assert.deepEqual(gatewaySummary(nodes,policy,stats),{label:'1 台连接中 · 1 台未上报',disabled:0,failed:0})
  assert.equal(gatewayLabel('connected'),'已连接')
  assert.equal(gatewayLabel(),'未上报')
})
