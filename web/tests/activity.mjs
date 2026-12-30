import assert from 'node:assert/strict'
import test from 'node:test'
import {eventRows,versionRows} from '../src/features/activity/filter.ts'

const network={name:'Review',nodes:[{id:'a',ip:'10.1.1.9',name:'Alpha'}]}
const records=['audit','change','offline','loss','online','recovered','error'].map((kind,id)=>({
  kind,id,at:1000+id,node_id:id===1?null:id===3?'gone':'a',message:'消息'+id,
}))
test('事件过滤同时保留原顺序、全量告警数和移除对象的语义',()=>{
  const filter=(tab,needle='')=>eventRows(network,records,tab,needle)
  assert.deepEqual(filter('audit').rows.map(e=>e.id),[0,1])
  assert.deepEqual(filter('alerts').rows.map(e=>e.id),[2,3,5,6])
  assert.deepEqual(filter('alerts','alpha').rows.map(e=>e.id),[2,5,6])
  assert.equal(filter('alerts','alpha').alertCount,4)
  assert.deepEqual(filter('events','已移除').rows,[records[3]])
  assert.deepEqual(filter('audit','review').rows,[records[1]])
  assert.equal(filter('events','10.1.1.9').rows.length,5)
})
test('历史筛选可按版本和摘要查找',()=>{
  const versions=[{revision:9,summary:'Initial',at:1000},{revision:14,summary:'Modified',at:2000}]
  assert.deepEqual(versionRows(versions,'v14'),[versions[1]])
  assert.deepEqual(versionRows(versions,'initial'),[versions[0]])
})
