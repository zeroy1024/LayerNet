import {deployment,recordDeployment,deploymentProgress} from '../src/lib/policy/deployment.ts'
import test from 'node:test'
import assert from 'node:assert/strict'
import {staleTarget,draftStatus,directSave,canPublish,requiresConfirmation} from '../src/lib/policy/publication.ts'
import {lookup,newResourceId,upsert} from '../src/lib/policy/resources.ts'

test('缺少 randomUUID 的 HTTP 页面也能生成独立的小写 UUID v4 资源 ID',t=>{
  const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
  assert.match(newResourceId(),uuid)
  const previous=Object.getOwnPropertyDescriptor(crypto,'randomUUID')
  Object.defineProperty(crypto,'randomUUID',{value:undefined,configurable:true})
  t.after(()=>{
    if(previous)Object.defineProperty(crypto,'randomUUID',previous)
    else delete crypto.randomUUID
  })
  const first=newResourceId(), second=newResourceId()
  assert.match(first,uuid)
  assert.match(second,uuid)
  assert.notEqual(first,second)
})

test('网络与节点版本、实例及资源归属任一变化即过期',()=>{
  const net={id:'a',revision:1}
  const n={id:'n',revision:2,instance_id:'i'}
  assert.equal(staleTarget(net,{...net},n,{...n}),false)
  assert.equal(staleTarget(net,net),false)
  for(const next of [{...net,id:'b'},{...net,revision:2}])assert.ok(staleTarget(net,next))
  for(const next of [undefined,{...n,id:'b'},{...n,revision:9},{...n,instance_id:'j'}])assert.ok(staleTarget(net,net,n,next))
})
test('失效草稿禁止预览，待提交只锁定操作，失败后按当前可用性恢复',()=>{
  const draft={open:true,stale:false,pending:false}
  for(const invalid of [{open:false},{disabled:true},{stale:true},{unavailable:'读取失败'}]){
    assert.deepEqual(draftStatus({...draft,...invalid}),{unavailableDraft:true,blocked:true})
  }
  assert.deepEqual(draftStatus({...draft,pending:true}),{unavailableDraft:false,blocked:true})
  assert.deepEqual(draftStatus(draft),{unavailableDraft:false,blocked:false})
  const ready={review:true,canConfirm:true,blocked:false,checking:false,success:true,error:null}
  assert.ok(canPublish(ready))
  for(const deny of [{review:false},{canConfirm:false},{blocked:true},{checking:true},{success:false},{error:Error('读取失败')}]){
    assert.equal(canPublish({...ready,...deny}),false)
  }
})
test('直接保存遵守危险操作、停止和批量限制，重建或有影响且有警告才升级',()=>{
  assert.ok(directSave({direct:true}))
  assert.equal(directSave({}),false)
  for(const flag of ['danger','stop','batch'])assert.equal(directSave({direct:true,[flag]:true}),false)
  for(const affected of [[],['a']])for(const warnings of [[],['风险']])for(const impact of [undefined,'patch','rebuild']){
    assert.equal(requiresConfirmation({affected,warnings,impacts:impact?{a:impact}:undefined}),
      impact==='rebuild'||!!(affected.length&&warnings.length))
  }
})
test('更新已有资源保持顺序且不改原数组，新资源追加至末尾',()=>{
  const items=[{id:'a',name:'A'},{id:'b',name:'B'}]
  const changed={id:'b',name:'new'}
  const extra={id:'c',name:'C'}
  assert.deepEqual(upsert(items,changed),[items[0],changed])
  assert.deepEqual(upsert(items,extra),[...items,extra])
  assert.equal(lookup({nodes:items},'b'),'B')
  assert.equal(lookup({nodes:items},'c'),'已移除的节点')
})

test('发布进度绑定网络与节点目标版本，只核对本次实际受影响的节点',()=>{
  const states=['applied','pending','offline','waiting','observing','revoked','failed','superseded','missing','swapped','oldAck','notAffected']
  const before={id:'net',revision:30,nodes:states.map(id=>({
    id,name:id,revision:7,applied_revision:7,instance_id:id,state:'applied',online:true,
  }))}
  assert.equal(deployment(before,[]),undefined)
  const item=deployment(before,[...states.slice(0,-1),'applied'])
  assert.equal(item.revision,31)
  assert.equal(item.targets.length,11)
  assert.deepEqual(item.targets[0],{id:'applied',revision:8,instance:'applied'})
  const nodes=before.nodes.filter(n=>n.id!=='missing').map(n=>({
    ...n,revision:8,applied_revision:8,...({
      pending:{state:'pending'},offline:{state:'offline',online:false},waiting:{state:'waiting',online:false},
      observing:{observing:true},revoked:{revoked:true},failed:{state:'error'},
      superseded:{revision:9,applied_revision:9},swapped:{instance_id:'changed'},oldAck:{applied_revision:7},
    })[n.id],
  }))
  const now={...before,nodes,revision:32}
  const current=deploymentProgress(item,now)
  assert.equal(current.applied,1)
  assert.equal(current.failed,1)
  assert.equal(current.rows[0].state,'failed')
  assert.deepEqual(Object.fromEntries(current.rows.map(r=>[r.target.id,r.state])),{
    applied:'applied',pending:'pending',offline:'offline',waiting:'waiting',observing:'observing',
    revoked:'revoked',failed:'failed',superseded:'superseded',missing:'missing',swapped:'superseded',oldAck:'pending',
  })
  for(const report of [deploymentProgress(item,before),deploymentProgress(item,{...now,id:'other'}),
    deploymentProgress(item,now,true)])assert.ok(report.rows.every(r=>r.state==='unknown'))
})

test('回读追踪按网络隔离，迟到的旧提交不顶替新提交，保留有限的版本信息',()=>{
  let log=new Map()
  for(const revision of [1,3,4,7,6,6,2,5])log=recordDeployment(log,{network:'a',revision,targets:[]})
  log=recordDeployment(log,{network:'b',revision:1,targets:[]})
  assert.deepEqual(log.get('a').map(d=>d.revision),[7,6,5,4,3])
  assert.deepEqual(log.get('b').map(d=>d.revision),[1])
})
