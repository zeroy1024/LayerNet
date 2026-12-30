import assert from 'node:assert/strict'
import test from 'node:test'
import {QueryClient} from '@tanstack/react-query'
import {keys} from '../src/queries/keys.ts'
import {invalidateUpdates,networkChanged,rememberCreated} from '../src/queries/invalidation.ts'
import {policyOptions,removalOptions,configPreviewOptions,policyPreviewOptions} from '../src/queries/policy.ts'
import {policyApi} from '../src/api/policy.ts'
import {api} from '../src/api/networks.ts'
import {nodeApi} from '../src/api/nodes.ts'

const net={id:'net/a',revision:3}
const member={id:'node/b',revision:8,instance_id:'instance'}
test('配置、预览、删除依赖及成员采样使用独立的缓存身份',()=>{
  const policy={overrides:{}}
  assert.deepEqual(policyOptions(net).queryKey,['policy',net.id,3])
  assert.deepEqual(removalOptions(net,member).queryKey,['node-removal',net.id,3,member.id])
  assert.notDeepEqual(keys.policy(net),keys.policy({...net,revision:4}))
  assert.notDeepEqual(keys.policyPreview(net,{draft:policy}),keys.policyPreview(net,{draft:policy,resetMtu:['b']}))
  assert.notDeepEqual(keys.configPreview(net,{node:member},policy),keys.policyPreview(net,{draft:policy}))
  assert.notDeepEqual(keys.overviewSamples({...net,nodes:[member]}),keys.overviewSamples({...net,nodes:[]}))
})

test('缓存失效按网络合并，保留慢请求和其他网络',()=>{
  const calls=[]
  const client={invalidateQueries:({queryKey},options)=>calls.push([queryKey,options?.cancelRefetch])}
  invalidateUpdates(client,new Set(['stats:a','config:a','node:a','unknown:b']))
  assert.deepEqual(calls,[[['stats','a'],false],[['networks'],false],[['status'],false],
    [['events','a'],false],[['history','a'],false]])
  calls.length=0
  networkChanged(client,net)
  assert.deepEqual(calls,[[['networks'],undefined],[['events',net.id],false],[['stats',net.id],false]])
  const cache=new QueryClient()
  cache.setQueryData(keys.networks,{networks:[net]})
  rememberCreated(cache,net)
  rememberCreated(cache,{...net,id:'new'})
  assert.deepEqual(cache.getQueryData(keys.networks).networks.map(n=>n.id),[net.id,'new'])
  cache.clear()
})

test('Query 取消只终止读取，版本化写入和节点操作使用各自的信号',async t=>{
  const client=new QueryClient()
  const calls=[]
  const written=Promise.withResolvers()
  t.mock.method(globalThis,'fetch',async (path,{method,signal,body,headers})=>{
    assert.equal(headers['X-LayerNet'],'1')
    calls.push({method,path,signal,data:body&&JSON.parse(body)})
    if(method==='GET')return new Promise((_,reject)=>signal.addEventListener('abort',()=>reject(signal.reason),{once:true}))
    await written.promise
    return Response.json({ok:true})
  })
  const reading=client.fetchQuery(policyOptions(net))
  const policy={defaults:{},overrides:{}}
  const fields={revision:member.revision,name:'name',ip:'10.42.0.2',mtu_override:null}
  const updates=[policyApi.save(net,policy,['b']),api.updateConfig(net,{node:{id:member.id,...fields}},policy),
    nodeApi.retry(net,member),nodeApi.activate(net,member,'name')]
  await client.cancelQueries({queryKey:keys.policy(net)})
  await assert.rejects(reading)
  assert.equal(calls[0].signal.aborted,true)
  for(const c of calls.slice(1)) assert.equal(c.signal.aborted,false)
  const prefix='/api/v1/networks/net%2Fa'
  const node=prefix+'/nodes/node%2Fb'
  assert.deepEqual(calls.map(({method,path,data})=>[method,path,data]),[
    ['GET',prefix+'/policy',undefined],
    ['PUT',prefix+'/policy',{revision:3,policy,reset_mtu:['b']}],
    ['PATCH',node,{...fields,network_revision:3,policy}],
    ['POST',node+'/retry',{revision:3}],
    ['POST',node+'/activate',{revision:3,instance_id:'instance',confirm_name:'name'}],
  ])
  written.resolve()
  await Promise.all(updates)
  client.clear()
})

test('预览无持久缓存，编辑、禁用和可提交状态保留不同的查询身份',()=>{
  const draft={overrides:{}}
  const config={node:member}
  const editing={review:false,enabled:true}
  const active={review:true,enabled:true}
  const disabled={review:true,enabled:false}
  const node=configPreviewOptions(net,config,draft,active)
  const network=configPreviewOptions(net,undefined,draft,active)
  const policy=policyPreviewOptions(net,draft,['b'],active)
  assert.deepEqual(node.queryKey,['preview',net.id,3,config,draft])
  assert.deepEqual(network.queryKey,['preview',net.id,3,null,draft])
  assert.deepEqual(policy.queryKey,['preview',net.id,3,{draft,resetMtu:['b']}])
  for(const query of [node,network,policy]){
    assert.equal(query.enabled,true)
    assert.equal(query.gcTime,0)
    assert.equal(query.retry,false)
    assert.equal(query.refetchOnWindowFocus,false)
  }
  assert.equal(configPreviewOptions(net,config,undefined,active).enabled,false)
  assert.equal(configPreviewOptions(net,config,draft,disabled).enabled,false)
  assert.equal(policyPreviewOptions(net,draft,undefined,disabled).enabled,false)
  assert.deepEqual(configPreviewOptions(net,config,draft,editing).queryKey,['preview',net.id,3,null,null])
  assert.deepEqual(policyPreviewOptions(net,draft,undefined,editing).queryKey,['preview',net.id,3,null])
})
