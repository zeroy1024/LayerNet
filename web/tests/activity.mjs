import {networkHealth,affectedPaths} from '../src/lib/network-health.ts'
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

test('当前异常按节点去重，网关优先，待接入、撤权和历史告警不占名额',()=>{
  const nodes=[{id:'error',state:'error'},{id:'off',state:'offline'},{id:'waiting',state:'waiting'},
    {id:'revoked',state:'offline',revoked:true},{id:'gateway',state:'offline'}]
  const result=networkHealth({nodes,resources:{gateways:['gateway'],subnets:{gateway:['a','b']}},degraded:2})
  assert.equal(result.count,5)
  assert.deepEqual(result.issues.map(x=>x.node.id),['gateway','error','off'])
  assert.equal(result.gateways,1)
  assert.equal(result.issues[0].subnets,2)
  assert.equal(networkHealth({nodes:nodes.slice(2,4)}).count,0)
})

test('丢包链路按节点对聚合，定位最差方向，忽略未上报和内部通道',()=>{
  const nodes=['a','b'].map(id=>({id,name:id,online:true}))
  const signal={state:'degraded',pair_state:'degraded',alert_loss:.12,reason:'active'}
  const row=(i,loss_rate)=>({id:nodes[i].id,online:true,updated_at:88,
    quality:{[nodes[1-i].id]:loss_rate===.12?signal:{state:'partial',pair_state:'degraded',worst_loss:loss_rate}},stats:{
    peer_id:i+1,peers:[{peer_id:2-i,protocol:'udp',loss_rate},{peer_id:2-i,protocol:'ring',loss_rate:1}],routes:[],
  }})
  assert.deepEqual(affectedPaths(nodes,{nodes:[row(0,.55),row(1,.12)]}),[
    {from:'b',to:'a',source:'b',target:'a',loss:.12,at:88,quality:signal},
  ])
  assert.deepEqual(affectedPaths(nodes,{nodes:[row(0,.02),row(1,null)]}),[])
  assert.deepEqual(affectedPaths(nodes),[])
})
