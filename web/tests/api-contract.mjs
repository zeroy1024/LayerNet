// Exercise the actual UI transport with synthetic values, without a server.
// Keep method, path parameters, body and timeout independent of component tests.
import assert from 'node:assert/strict'
import test from 'node:test'
import {readFileSync} from 'node:fs'
import {api} from '../src/api/networks.ts'
import {nodeApi} from '../src/api/nodes.ts'
import {policyApi} from '../src/api/policy.ts'
import {systemApi} from '../src/api/system.ts'
import {maintenanceApi} from '../src/api/maintenance.ts'
import {historyApi,importApi} from '../src/api/history.ts'
import {sessionApi} from '../src/api/session.ts'
import {telemetryApi} from '../src/api/telemetry.ts'

test('所有控制台 API 使用契约中的方法、作用域与请求内容', async t=>{
  const doc=JSON.parse(readFileSync(new URL('../../docs/openapi.json',import.meta.url),'utf8'))
  const expected=new Set()
  for (const [template,entry] of Object.entries(doc.paths)) {
    if(['/metrics','/openapi.json'].includes(template)) continue
    for(const [verb,operation] of Object.entries(entry)) {
      if(operation.operationId) expected.add(verb.toUpperCase()+' '+template)
    }
  }
  const net={id:'net/a',revision:8}, node={id:'node/b',revision:3,instance_id:'old'}
  const network={name:'N',cidr:'10.42.0.0/24',mtu:1400}
  const member={id:node.id,revision:node.revision,name:'A',ip:'10.42.0.2',mtu_override:null}
  const policy={overrides:{}}, version={revision:8}, sample={...network,nodes:[],policy}
  const auth={token:'fixture'}, target='/networks/{net}', one=target+'/nodes/{id}'
  const gateway={revision:4,address:'',enabled:false,relay_data:false}
  const flow={protocol:'tcp',port:443}
  const requests=[
    ['GET','/session',()=>sessionApi.read()],
    ['POST','/login',()=>sessionApi.login(auth),auth],
    ['POST','/logout',()=>sessionApi.logout()],
    ['GET','/stream',()=>sessionApi.stream(new AbortController().signal),undefined,null],
    ['GET','/networks',()=>api.list()],
    ['POST','/networks',()=>api.createNetwork(network),network],
    ['DELETE',target,()=>api.remove(net),version],
    ['PATCH',target,()=>api.updateConfig(net,{network},policy),{...network,...version,policy}],
    ['POST',target+'/nodes',()=>nodeApi.addNode(net,{name:'A',revision:8}),{name:'A',revision:8}],
    ['PATCH',one,()=>api.updateConfig(net,{node:member},policy),
      {name:member.name,ip:member.ip,revision:3,mtu_override:null,network_revision:8,policy}],
    ['DELETE',one,()=>api.remove(net,node),version],
    ['POST',one+'/activate',()=>nodeApi.activate(net,node,'A'),{...version,confirm_name:'A',instance_id:'old'}],
    ['POST',one+'/retry',()=>nodeApi.retry(net,node),version],
    ['POST',one+'/revoke',()=>nodeApi.revoke(net,node),version],
    ['POST',one+'/rotate',()=>nodeApi.rotate(net,node),version],
    ['GET',target+'/policy',()=>policyApi.read(net)],
    ['PUT',target+'/policy',()=>policyApi.save(net,policy,[node.id]),{...version,policy,reset_mtu:[node.id]}],
    ['POST',target+'/preview',()=>policyApi.preview(net,policy,{node:member}),{...version,policy,node:member}],
    ['POST',target+'/check',()=>policyApi.check(net,flow),flow],
    ['POST',target+'/derp-map',()=>policyApi.derpMap(net,'{}'),{source:'{}'}],
    ['POST',target+'/vpn/{id}/profile',()=>policyApi.profile(net,node.id),{}],
    ['POST','/import/preview',()=>importApi.preview(sample),sample],
    ['POST','/import',()=>importApi.create(sample),sample],
    ['GET',target+'/history',()=>historyApi.versions(net)],
    ['GET',target+'/history/{rev}',()=>historyApi.compare(net,7)],
    ['POST',target+'/history/{rev}/restore',()=>historyApi.restore(net,7,8),version],
    ['GET',target+'/events',()=>historyApi.events(net)],
    ['GET',target+'/telemetry',()=>telemetryApi.stats(net)],
    ['GET',target+'/link-history?source=node%2Fb&target=c&range=15m',()=>telemetryApi.linkHistory(net,node.id,'c','15m')],
    ['GET',target+'/samples?node_id=node%2Fb',()=>telemetryApi.samples(net,node.id)],
    ['GET',target+'/samples?overview=true',()=>telemetryApi.overview(net)],
    ['GET','/gateway',()=>systemApi.gateway()],
    ['PUT','/gateway',()=>systemApi.saveGateway(gateway),gateway],
    ['GET','/status',()=>systemApi.status()],
    ['GET','/status/history?range=24h',()=>systemApi.history('24h')],
    ['GET','/status/events',()=>systemApi.events()],
    ['GET','/maintenance',()=>maintenanceApi.status()],
    ['PUT','/maintenance/backup-policy',()=>maintenanceApi.save(version),version,30000],
    ['POST','/backups',()=>maintenanceApi.create(),undefined,300000],
    ['POST','/backups/{backup}/restore',()=>maintenanceApi.restore('a/b'),undefined,300000],
    ['GET','/backups/{backup}/download',()=>maintenanceApi.download('a/b'),undefined,null],
  ]
  const seen=new Set(),calls=[]
  let timeout
  t.mock.method(AbortSignal,'timeout',ms=>{timeout=ms;return new AbortController().signal})
  t.mock.method(globalThis,'fetch',async (path,{method='GET',body,headers})=>{
    assert.equal(headers['X-LayerNet'],'1')
    calls.push({path,method,data:body&&JSON.parse(body),timeout})
    return Response.json({authenticated:true,version:'1',online:1,revisions:2,et:'2.7.2',management_addr:null})
  })
  for (const [method,template,call,data,limit=15000] of requests){
    timeout=null
    await call()
    const path='/api/v1'+template.replace('{net}','net%2Fa').replace('{id}','node%2Fb')
      .replace('{backup}','a%2Fb').replace('{rev}','7')
    assert.deepEqual(calls.splice(0),[{path,method,data,timeout:limit}],method+' '+template)
    seen.add(method+' '+template.split('?')[0])
  }
  assert.deepEqual(seen,expected)
})
