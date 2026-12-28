import assert from 'node:assert/strict'
import test from 'node:test'
import {
  derpCandidates,derpDraft,derpReports,matchEndpoint,normalizeDerpUrl,regionError,sourceError,sourceLimit,
} from '../src/lib/derp.ts'

const first={url:'derp://relay.example:443',enabled:true}
const active={enabled:true,endpoints:[first]}

test('DERP 主机、IPv6 和默认端口规范化，与 ET 使用的地址保持一致',()=>{
  assert.equal(normalizeDerpUrl('DERP://Relay.EXAMPLE/'),first.url)
  assert.equal(normalizeDerpUrl('derp://203.0.113.33:8443'),'derp://203.0.113.33:8443')
  assert.equal(normalizeDerpUrl('derp://[2001:0db8::1000]/'),'derp://[2001:db8::1000]:443')
  for (const raw of ['https://a.test/derp','derp://','derp://test:','derp://test:0','derp://test:65536',
    'derp://user@relay','derp://relay/a','derp://relay?foo','derp://a#','derp://a-.net','derp://.host',
    'derp://[::]','derp://[ff02::1]','derp://0.0.0.0','derp://224.0.0.1','derp://255.255.255.255',
    'derp://127.1','derp://a\n','derp://'+'a'.repeat(64)+'.test']) assert.equal(normalizeDerpUrl(raw),undefined,raw)
  assert.equal(regionError('港'.repeat(80)),'')
  for (const raw of ['','  ','\nB','港'.repeat(81)]) assert.ok(regionError(raw))
})

test('地图支持 JSON、文件、公网 HTTPS 链接，按 UTF-8 字节限制原文',()=>{
  assert.equal(sourceError('https://maps.example:9443/map?q=1'),'')
  assert.equal(sourceError('{"Regions":{}}',true),'')
  assert.equal(sourceError('{}'+' '.repeat(sourceLimit-2)),'')
  assert.ok(sourceError('{}'+' '.repeat(sourceLimit-3)+'港'))
  assert.ok(sourceError('https://maps.example',true))
  for (const source of ['https://user@map.test','https://@map.test','https://map.test/#',
    'https://map.test:0','https://map.test/a b','http://map.test','{broken']) assert.ok(sourceError(source))
})

test('导入按规范化地址去重，保留已停用地址，由用户筛选地区和主机',()=>{
  const second={url:'derp://hk.test:443',region:'香港',enabled:true}
  const items=derpCandidates([{...first,enabled:false}],{
    endpoints:[{url:'derp://relay.EXAMPLE/',enabled:true},second,{...second,url:'derp://HK.TEST'},{url:'invalid'}],
    skipped:4,
  })
  assert.deepEqual(items,{candidates:[second],duplicates:2,skipped:5})
  assert.ok(matchEndpoint(second,' HK '))
  assert.ok(matchEndpoint(second,'香港'))
  assert.equal(matchEndpoint(second,'上海'),false)
})

test('DERP 操作始终保留托管安全模式和其他网络配置',()=>{
  const policy={network_options:{dns:{domain:'lan.test'}}}
  const enabled=derpDraft(policy,active)
  assert.deepEqual(enabled.network_options,{...policy.network_options,secure_mode:true,derp:active})
  const stopped=derpDraft(enabled,{...active,enabled:false})
  assert.equal(stopped.network_options.secure_mode,true)
  const removed=derpDraft(stopped,{enabled:false,endpoints:[]})
  assert.deepEqual(removed.network_options,{...policy.network_options,secure_mode:true})
  assert.equal(policy.network_options.derp,undefined)
})

test('配置下发排除凭证、仅观察和已撤销节点，运行报告仅取在线且已回读当前版本的节点',()=>{
  const policy={network_options:{credentials:{grant:{}},secure_mode:true,derp:active}}
  const members=[{id:'ok'},{id:'old',applied_revision:1},{id:'offline',online:false},{id:'grant'},{id:'watch',observing:true},{id:'revoked',revoked:true}]
    .map(item=>({online:true,state:'applied',revision:2,applied_revision:2,...item}))
  const stats={nodes:members.map(n=>({id:n.id,online:true,stats:{derp_overlay:true,routes:[{via_derp:true},{}]}}))}
  const rows=derpReports(members,policy,stats)
  assert.deepEqual(rows.map(row=>row.included),[true,true,true,false,false,false])
  assert.deepEqual(rows.map(row=>row.overlay),[true,false,false,false,false,false])
  assert.deepEqual(rows.map(row=>row.routes),[1,0,0,0,0,0])
  assert.equal(derpReports(members,policy)[0].synced,true)
  assert.equal(derpReports(members,{}).some(row=>row.included),false)
})
