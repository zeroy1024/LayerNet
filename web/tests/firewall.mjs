import assert from 'node:assert/strict'
import test from 'node:test'
import {addressListError,addressLookup,entranceRules,parseAddresses,portsError,transport,uncoveredEntrances} from '../src/lib/firewall.ts'

test('服务入口筛选保留来源条件不同的候选规则，不混用后端端口或宿主机地址',()=>{
  const ip='10.1.0.2'
  const service={bind_ip:ip,bind_port:8080,protocol:'tcp'}
  const first={enabled:true,protocol:'tcp',ports:'22, 8000-8080',destinations:['10.1.0.0/24']}
  const any={enabled:true,protocol:'any',ports:'',destinations:['*']}
  const rules=[{...first,enabled:false},first,{...first,protocol:'udp'},{...first,ports:'80'},
    {...first,destinations:['10.1.0.3']},any]
  assert.deepEqual(entranceRules(rules,service,ip),[first,any])
  assert.deepEqual(entranceRules(rules,{...service,bind_ip:'0.0.0.0'},ip),[first,any])
  assert.deepEqual(entranceRules(rules,{...service,bind_ip:'127.0.0.1'},ip),[])
  const web={...service,enabled:true,node_id:'n',target_ip:'192.168.1.2',target_port:80}
  const net={nodes:[{id:'n',ip}]}
  const deny={...first,action:'deny',destinations:['192.168.1.0/24'],ports:'80'}
  assert.deepEqual(uncoveredEntrances(deny,[web,{...web,enabled:false}],net),[web])
  assert.deepEqual(uncoveredEntrances({...any,action:'deny'},[web],net),[])
})

test('规则保存地址，支持多项、单独的通配符和规范 IPv4 网段',()=>{
  assert.deepEqual(parseAddresses('10.0.0.1， 192.168.0.0/24,10.0.0.1'),['10.0.0.1','192.168.0.0/24'])
  for (const text of ['*','10.0.0.2, 10.0.0.3/32','0.0.0.0/0','192.168.10.0/24'])
    assert.equal(addressListError(parseAddresses(text)),'')
  for (const text of ['', '*,10.0.0.1','10.0.0.1/24','10.0.0.0/+24','10.0.0.1/34',
      'node-1','00000000-0000-4000-8000-000000000101','::1'])
    assert.ok(addressListError(parseAddresses(text)))
  assert.ok(addressListError(Array.from({length:129},(_,i)=>'10.0.0.'+i)))
})

test('地址关联使用当前节点 IP、VPN 设备与网关通告网段，忽略未分配租约及映射前的地址',()=>{
  const network={nodes:[{id:'a',ip:'10.0.0.1',name:'alpha'},{id:'b',ip:'待分配',reserved_ip:'10.0.0.2',name:'beta'}]}
  const policy={
    vpn:[{enabled:true,clients:[{ip:'10.0.0.3',name:'phone',enabled:true}]}],
    routes:[{enabled:true,name:'home',node_id:'a',cidr:'192.168.1.0/24',mapped_cidr:'10.20.1.0/24'}],
  }
  const label=addressLookup(network,policy)
  assert.equal(label('10.0.0.1/32'),'alpha')
  assert.equal(label('10.0.0.2'),'')
  assert.equal(label('10.0.0.3'),'VPN · phone')
  assert.equal(label('10.0.0.0/24'),'alpha、VPN · phone')
  for (const value of ['10.20.1.0/24','10.20.1.9','10.20.1.128/25']) assert.equal(label(value),'home · 经 alpha')
  for (const value of ['*','0.0.0.0/0','192.168.1.12','10.20.2.0']) assert.equal(label(value),'')
  network.nodes[0].ip='10.0.0.5'
  assert.equal(addressLookup(network,policy)('10.0.0.1'),'')
})

test('独立 VPN 网段关联地址池，设备地址只提示当前入口',()=>{
  const network={nodes:[{id:'a',name:'A',ip:'10.0.0.1'},{id:'b',name:'B',ip:'10.0.0.2'}]}
  const client={name:'手机',ip:'10.89.0.1',enabled:true,portal_id:'p1'}
  const pool={name:'出差',cidr:'10.89.0.0/24',enabled:true,clients:[client],portal_ids:['p1','p2']}
  const policy={routes:[],vpn_networks:[pool],vpn:[
    {id:'p1',node_id:'a',enabled:true,clients:[]},
    {id:'p2',node_id:'b',enabled:true,clients:[]},
  ]}
  const label=addressLookup(network,policy)
  for (const value of [pool.cidr,'10.89.0.0/25','10.89.0.2']) assert.equal(label(value),'VPN 网络 · 出差')
  assert.equal(label(client.ip),'出差 · 手机 · 经 A')
  client.portal_id='p2'
  assert.equal(addressLookup(network,policy)(client.ip+'/32'),'出差 · 手机 · 经 B')
  pool.enabled=false
  assert.equal(addressLookup(network,policy)(client.ip),'出差 · 手机 · 经 B（已停用）')
  assert.equal(addressLookup(network,policy)(pool.cidr),'VPN 网络 · 出差（已停用）')
})

test('两端端口相互独立，预览和版本比较区分源与目标',()=>{
  for (const value of ['', '1, 2-65535','8080-8080']) assert.equal(portsError(value),'')
  for (const value of ['0','65536','20-10','-1','443,','+22','1,,4','1-2-3','1'.repeat(513)])
    assert.ok(portsError(value))
  assert.equal(transport({protocol:'tcp',source_ports:'50000-52000',ports:'443'}),'TCP · 源端口 50000-52000 · 目标端口 443')
  assert.equal(transport({protocol:'udp',ports:'53'}),'UDP · 源端口 任意 · 目标端口 53')
  assert.equal(transport({protocol:'icmp'}),'ICMP')
})
