import test from 'node:test'
import assert from 'node:assert/strict'
import {nodeResults,nodeSelection,neighbors,changeSelection} from '../src/lib/node-list.ts'

const members=['Alpha','Beta','Gamma','Delta'].map((name,i)=>({
  name,id:String(i),ip:'10.1.2.'+(i+1),revision:2,applied_revision:2,
  state:i>=2?'offline':'applied',online:i<2,revoked:i===2,observing:i===1,
}))
const [a,b,c,d]=members

test('状态筛选保留撤销、观察、同步版本和自定义配置的原有含义',()=>{
  const summaries=new Map([[b.id,{role:'VPN 网关',custom:['MTU']}]])
  const filter=(status,search='')=>nodeResults(members,search,status,summaries).nodes
  assert.deepEqual(filter('all'),members)
  assert.deepEqual(filter('revoked'),[c])
  assert.deepEqual(filter('attention'),[d])
  assert.deepEqual(filter('observing'),[b])
  assert.deepEqual(filter('online'),[a,b])
  assert.deepEqual(filter('applied'),[a])
  assert.deepEqual(filter('custom',' vpn '),[b])
  assert.deepEqual(filter('all','10.1.2.4'),[d])
  assert.deepEqual(nodeResults([{...a,applied_revision:1}],'','applied').nodes,[])
})
test('仅对筛选结果全选，批量编辑仍按成员顺序保留隐藏项并剔除已删除节点',()=>{
  const old=[d.id,'gone',a.id]
  const selection=nodeSelection(members,[a,b],old)
  assert.deepEqual(selection.pickedNodes,[a,d])
  assert.equal(selection.visibleSelectedCount,1)
  assert.equal(selection.hiddenCount,1)
  assert.equal(nodeSelection(members,[],old).hiddenCount,2)
  assert.equal(nodeSelection(members,members,old).hiddenCount,0)
  assert.equal(selection.someVisibleSelected,true)
  assert.equal(selection.allVisibleSelected,false)
  const updated=changeSelection(members,old,[a.id,b.id],true)
  assert.deepEqual(updated,[d.id,a.id,b.id])
  const next=nodeSelection(members,[a,b],updated)
  assert.equal(next.allVisibleSelected,true)
  assert.equal(next.someVisibleSelected,false)
  assert.deepEqual(changeSelection(members,updated,[a.id,b.id],false),[d.id])
  assert.equal(nodeSelection(members,[],updated).allVisibleSelected,false)
})
test('详情优先遍历筛选结果，外部链接定位到隐藏节点时使用完整列表',()=>{
  assert.deepEqual(neighbors(members,[a,d],d.id),{prevNode:a,nextNode:undefined})
  assert.deepEqual(neighbors(members,[a,d],b.id),{prevNode:a,nextNode:c})
  assert.deepEqual(neighbors(members,[a,d],'gone'),{prevNode:undefined,nextNode:undefined})
})
