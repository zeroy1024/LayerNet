import assert from 'node:assert/strict'
import test from 'node:test'
import {nodeDependencies} from '../src/lib/node-removal.ts'

const a={id:'a',name:'alpha',ip:'10.0.0.1'}
const b={id:'b',name:'beta',ip:'10.0.0.2'}
const c={id:'c',name:'gamma',ip:'10.0.0.3'}
const network={nodes:[a,b,c]}
const policy={defaults:{},overrides:{},peers:[],routes:[],services:[],vpn:[]}
const targets=(changes)=>nodeDependencies(network,a,{...policy,...changes}).map(d=>d.target)

test('启用或停用的路由、服务和网关均需先移除节点引用，跳转使用资源 ID',()=>{
  const own={node_id:a.id,name:'同名资源',enabled:false}
  const changes={
    routes:[{...own,id:'r',cidr:'10.1.0.0/16'}],
    services:[{...own,id:'s',protocol:'udp',bind_ip:'127.0.0.1',bind_port:8000,enabled:true}],
    vpn:[{...own,id:'v',listen_port:51820}],
  }
  assert.deepEqual(targets(changes),[
    {view:'routes',focus:'r'}, {view:'services',focus:'s'}, {view:'vpn',section:'gateways',focus:'v'},
  ])
  const list=nodeDependencies(network,a,{...policy,...changes})
  assert.match(list[0].description,/已停用/)
  assert.match(list[1].description,/UDP 127.0.0.1:8000/)
})

test('匹配 IP、服务目标地址和节点自身覆盖项不会阻止删除',()=>{
  assert.deepEqual(targets({
    services:[{node_id:b.id,target_ip:a.ip,enabled:true}],
    firewall:{rules:[{sources:['*'],destinations:[a.ip]}]},
    overrides:{a:{advanced:{exit_nodes:[a.ip]}}},
  }),[])
})

test('出口顺序只列实际配置来源，不重复列出继承节点',()=>{
  const exits={advanced:{exit_nodes:[a.ip]}}
  assert.deepEqual(targets({defaults:exits,overrides:{b:exits}}),[
    {view:'routes',section:'consumers',focus:'defaults'},
    {view:'routes',section:'consumers',focus:b.id},
  ])
})

test('手动对端、凭证节点与最后一个正式节点分别定位',()=>{
  const url='tcp://example.invalid:11010'
  assert.deepEqual(targets({peers:['udp://other.invalid:123',url],peer_owners:{[url]:a.id},
    network_options:{credentials:{a:{}}}}),[
    {view:'network',section:'mesh',focus:'peer-1'},{view:'nodes',detail:a.id},
  ])
  assert.deepEqual(targets({network_options:{credentials:{b:{},c:{}}}}),[{view:'network',section:'security'}])
  assert.deepEqual(nodeDependencies({nodes:[a]},a,policy),[])
})
