import {dnsChange} from '../src/features/network/dns-draft.ts'
import assert from 'node:assert/strict'
import test from 'node:test'
import {readFileSync} from 'node:fs'
import sample from '../src/example.json' with {type:'json'}
import {nodeActions} from '../src/lib/engine/admission.ts'
import {advancedOptions,central} from '../src/lib/engine/fields.ts'
import {batchPlan} from '../src/lib/policy/batch.ts'
import {policyDraft,subnetError} from '../src/lib/policy/configuration.ts'
import {peerPlan,peerRows} from '../src/lib/policy/peers.ts'
import {snapshotLines} from '../src/lib/policy/snapshot.ts'
import {parseDraft} from '../src/features/import/import-schema.ts'

test('高级参数只有一个编辑归属，与 OpenAPI 对应',()=>{
  const doc=JSON.parse(readFileSync(new URL('../../docs/openapi.json',import.meta.url),'utf8'))
  const keys=advancedOptions.map(o=>o.id).concat(Object.keys(central))
  assert.deepEqual(keys.sort(),Object.keys(doc.components.schemas.Advanced.properties).sort())
})

test('批量恢复继承保留路由、出口和代理，界面中的负向开关按存储极性提交',()=>{
  const [a,b,c]=sample.nodes
  const fields={routes:[],route_ids:[],excluded_route_ids:[],enable_manual_routes:true,
    exit_nodes:[],enable_exit_node:false,socks5_port:0}
  const saved=policyDraft(sample.policy,a,{udp_punch:false,advanced:{...fields,dev_name:'',socket_mark:0}},11010)
  const snapshot=structuredClone(saved)
  const {draft,resetMtu,changed}=batchPlan(saved,[{...a,mtu_override:1380},b],
    {relay:'false'},{disable_ipv6:'true',disable_upnp:'inherit'},true)
  assert.equal(changed,true)
  assert.deepEqual(resetMtu,[a.id])
  assert.deepEqual(draft.overrides[a.id],{relay:false,advanced:{...fields,disable_ipv6:false}})
  assert.deepEqual(draft.overrides[b.id],{relay:false,advanced:{disable_ipv6:false}})
  assert.deepEqual(draft.overrides[c.id],saved.overrides[c.id])
  assert.deepEqual(saved,snapshot)
  assert.equal(batchPlan(saved,[a],{},{},false).changed,false)
})

test('对端暂不可用时不丢失原策略，变更后保留来源与顺序',()=>{
  const [a,b]=sample.nodes
  const rows=[{url:'tcp://one.invalid:11010',owner:a.id},{url:'udp://two.invalid:11010',owner:b.id}]
  const {policy,error}=peerPlan(sample.policy,rows,sample.nodes)
  assert.equal(error,'')
  assert.deepEqual(peerRows(policy).map(({url,owner})=>({url,owner})),rows)
  const invalid=peerPlan(policy,[rows[0],rows[0]],sample.nodes)
  assert.ok(invalid.error)
  assert.equal(invalid.policy,policy)
  assert.ok(subnetError('100.64.0.0/24',sample,policy))
})

test('导入规范化保留显式零值和空列表，拒绝未知字段与无效关联',async()=>{
  const input=structuredClone(sample)
  input.policy.defaults.advanced={socket_mark:0,mapped_listeners:[],disable_ipv6:false,dev_name:null}
  const parsed=await parseDraft(input)
  assert.deepEqual(parsed.policy.defaults.advanced,{socket_mark:0,mapped_listeners:[],disable_ipv6:false})
  const rows=snapshotLines(parsed)
  assert.ok(rows.has('advanced:network:socket_mark'))
  assert.ok(rows.has(input.nodes[0].id))
  await assert.rejects(parseDraft({...input,unknown:true}),/草稿格式/)
  input.policy.defaults.advanced.route_ids=[input.nodes[0].id]
  await assert.rejects(parseDraft(input),/未知路由/)
})

test('仅观察接管与正式节点重试互斥，离线时均不可用',()=>{
  const node={observing:true,online:true,state:'error'}
  assert.deepEqual(nodeActions(node),{canActivate:false,canRetry:false})
  assert.deepEqual(nodeActions({...node,error:'仅观察 · 已完成比较'}),{canActivate:true,canRetry:false})
  assert.deepEqual(nodeActions({...node,state:'applied'}),{canActivate:true,canRetry:false})
  assert.deepEqual(nodeActions({...node,observing:false}),{canActivate:false,canRetry:true})
  assert.deepEqual(nodeActions({...node,online:false,state:'applied'}),{canActivate:false,canRetry:false})
})

test('DNS 默认开关、域名和区域更新互不覆盖，继承和显式零 TTL 保留',()=>{
  const zone={origin:'lab.test',ttl:0,records:[{name:'host',kind:'A',value:'10.2.3.4'}]}
  const policy={defaults:{magic_dns:true},overrides:{one:{magic_dns:false}},network_options:{dns:{zones:[zone]}}}
  const on=dnsChange(policy,{kind:'magic',enabled:true})
  assert.equal(on.publishDisabled,true)
  const off=dnsChange(policy,{kind:'magic',enabled:false}).draft
  assert.deepEqual(off,{...policy,defaults:{magic_dns:false}})
  const named=dnsChange(policy,{kind:'domain',value:'  demo.test  '}).draft
  assert.deepEqual(named.network_options.dns,{domain:'demo.test',zones:[zone]})
  const cleared=dnsChange(named,{kind:'domain',value:'   '}).draft
  assert.equal(cleared.network_options.dns.domain,undefined)
  assert.deepEqual(cleared.network_options.dns.zones,[zone])
  const edit={kind:'zone',index:0,zone,remove:true}
  assert.equal(dnsChange(named,edit).draft.network_options.dns.domain,'demo.test')
  assert.equal(dnsChange(policy,edit).draft.network_options,undefined)
  assert.equal(policy.network_options.dns.zones[0].ttl,0)
})
