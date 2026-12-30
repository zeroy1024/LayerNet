import test from 'node:test'
import assert from 'node:assert/strict'
import {staleTarget,draftStatus,directSave,canPublish,requiresConfirmation} from '../src/lib/policy/publication.ts'
import {lookup,upsert} from '../src/lib/policy/resources.ts'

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
