import {linkedNetworks,portalError,profileUnavailable} from '../src/features/vpn/portal.ts'
import {networkDraft} from '../src/features/vpn/network-draft.ts'
import assert from 'node:assert/strict'
import test from 'node:test'
import {activeBinding, deviceRoutes, portalLoads, vpnAddressError, vpnBindings, vpnCidrError, vpnOverlapError, vpnRoutesError, vpnStates, vpnUsage} from '../src/lib/vpn.ts'
import {nodeInfo} from '../src/lib/node-info.ts'
import {occupiedAddresses} from '../src/lib/network-fields.ts'

const mesh={cidr:'10.0.0.0/24',nodes:[
  {id:'A',ip:'10.0.0.1',mtu_override:null},{id:'B',ip:'10.0.0.2',mtu_override:null},
]}
const first={id:'x',portal_id:'a',ip:'10.10.0.1',enabled:true}
const second={id:'y',portal_id:'b',ip:'10.10.0.2',enabled:false}
const group={id:'g',cidr:'10.10.0.0/30',portal_ids:['a','b'],enabled:true,clients:[first,second]}
const policy={
  vpn:[
    {id:'a',node_id:'A',enabled:true},
    {id:'b',node_id:'B',enabled:true},
  ],
  vpn_networks:[group,{id:'h',cidr:'10.11.0.0/24',portal_ids:['a'],enabled:false,clients:[
    {id:'z',portal_id:'a',ip:'10.11.0.1',enabled:true},
  ]}],
  routes:[{cidr:'172.16.0.0/16',mapped_cidr:'172.17.0.0/16',enabled:true}],
  services:[{id:'service',target_ip:first.ip,node_id:'A'}],overrides:{},
  firewall:{rules:[
    {id:'net',sources:[group.cidr],destinations:['10.20.0.1']},
    {id:'ip',sources:[first.ip],destinations:['10.20.0.1']},
  ]},
}

test('网络列表与设备详情都只采信当前入口、设备 IP 和已回读版本一致的状态',()=>{
  const network={nodes:mesh.nodes.map(n=>({...n,online:true,state:'applied',revision:8,applied_revision:8}))}
  const stats={nodes:network.nodes.map(n=>({id:n.id,online:true,stats:{vpn:{
    x:{state:n.id==='A'?'online':'connecting',ip:first.ip},
  }}}))}
  const state=vpnStates({network,policy,stats})
  assert.equal(state(group,first),'online')
  assert.equal(state(group,{...first,portal_id:'b'}),'connecting')
  assert.equal(state(group,{...first,ip:second.ip}),undefined)
  assert.equal(state(group,{...first,enabled:false}),null)
  assert.equal(state({...group,enabled:false},first),null)
  assert.equal(vpnStates({network,policy:{vpn:[{...policy.vpn[0],enabled:false}]},stats})(group,first),null)
  assert.equal(vpnStates({network,policy})(group,first),undefined)
  for (const change of [{online:false},{observing:true},{revoked:true},{state:'pending'},{revision:9}]) {
    const nodes=[{...network.nodes[0],...change}]
    assert.equal(vpnStates({network:{nodes},policy,stats})(group,first),undefined)
  }
  stats.nodes[0].online=false
  assert.equal(vpnStates({network,policy,stats})(group,first),undefined)
})

test('独立地址池保留停用设备地址，/30 用完后不回退到主网',()=>{
  assert.deepEqual([...occupiedAddresses(mesh)],['10.0.0.1','10.0.0.2'])
  assert.deepEqual(vpnUsage(group),{total:2,remaining:0,used:2,next:undefined})
  assert.equal(vpnUsage({...group,clients:[second]}).next,first.ip)
  assert.equal(vpnAddressError(group,first),'')
  for (const ip of [first.ip,second.ip,'10.10.0.0','10.10.0.3','10.0.0.3','']) assert.ok(vpnAddressError(group,{id:'new',ip}))
})

test('地址池排除主网、停用的其他 VPN 网络、已启用路由的原网段和映射网段',()=>{
  assert.equal(vpnCidrError(mesh.cidr,policy,group),'')
  for (const cidr of ['10.0.0.0/16','10.11.0.0/30','172.16.1.0/24','172.17.0.0/16'])
    assert.match(vpnCidrError(mesh.cidr,policy,{...group,cidr}),/重叠/)
  assert.match(vpnCidrError(mesh.cidr,policy,{...group,cidr:'10.12.0.0/24'}),/无法容纳/)
  assert.equal(vpnCidrError(mesh.cidr,policy,{...group,clients:[],cidr:'10.10.0.4/30'}),'')
  assert.match(vpnOverlapError(policy,'10.11.0.3/32'),/10.11.0.0\/24/)
  assert.match(vpnOverlapError(policy,'10.10.0.0/16'),/10.10.0.0\/30/)
  assert.equal(vpnOverlapError(policy,'10.10.0.4/30'),'')
})

test('共享地址 VPN 池仍校验重叠和设备路由范围',()=>{
  const pool={...group,cidr:'100.127.255.252/30',clients:[]}
  const shared={...policy,vpn_networks:[pool]}
  assert.equal(vpnCidrError(mesh.cidr,shared,pool),'')
  assert.match(vpnCidrError('100.127.0.0/16',shared,pool),/重叠/)
  assert.equal(vpnUsage(pool).next,'100.127.255.253')
  assert.equal(vpnRoutesError(mesh.cidr,shared,[pool.cidr,'100.127.255.254/32']),'')
  assert.ok(vpnRoutesError(mesh.cidr,shared,['100.127.255.0/24']))
})

test('入口与网络停用仍占用已启用设备名额，编辑时只释放当前设备的名额',()=>{
  const full=structuredClone(policy)
  full.vpn[0].enabled=false
  for (let i=2;i<=63;i++) full.vpn_networks[1].clients.push({
    id:'client-'+i,portal_id:'a',enabled:true,ip:'10.11.0.'+i,
  })
  const bindings=vpnBindings(full)
  assert.equal(portalLoads(bindings).get('a'),64)
  assert.equal(portalLoads(bindings,'x').get('a'),63)
  assert.equal(portalLoads(bindings,'y').get('a'),64)
  assert.equal(bindings.filter(activeBinding).length,0)
})

test('默认设备路由只自动纳入通告地址，设备覆盖和网络默认路由可分别恢复继承',()=>{
  assert.deepEqual(deviceRoutes(mesh.cidr,policy,group,first),[mesh.cidr,group.cidr,'172.17.0.0/16'])
  const custom={...group,allowed_ips:['10.0.0.1/32']}
  assert.deepEqual(deviceRoutes(mesh.cidr,policy,custom,{...first,allowed_ips:[]}),custom.allowed_ips)
  const allowed_ips=['10.11.0.1/32','172.17.0.0/24',group.cidr]
  assert.deepEqual(deviceRoutes(mesh.cidr,policy,custom,{...first,allowed_ips}),allowed_ips)
  assert.equal(vpnRoutesError(mesh.cidr,policy,allowed_ips),'')
  for (const cidr of ['172.16.0.0/16','10.11.0.0/16','10.0.0.1/24','0.0.0.0/0'])
    assert.ok(vpnRoutesError(mesh.cidr,policy,[cidr]))
})

test('只在已有设备的实际路由范围改变时提示重新导入',()=>{
  const initial={...group,name:'Office'}
  const inherited=deviceRoutes(mesh.cidr,policy,initial)
  assert.equal(networkDraft(mesh,policy,initial,initial,mesh.cidr).affected,true)
  assert.equal(networkDraft(mesh,policy,initial,initial,[...inherited.reverse(),mesh.cidr].join(',')).affected,false)
  const custom={...initial,clients:[{...first,allowed_ips:[mesh.cidr]}]}
  assert.equal(networkDraft(mesh,policy,custom,{...custom,cidr:'10.10.0.0/29'},group.cidr).affected,false)
  assert.equal(networkDraft(mesh,policy,{...initial,allowed_ips:[mesh.cidr]},initial,'').affected,true)
})

test('入口限额按跨网络已启用设备累计，入口切换后仅新网关关联设备，网络规则关联全部入口',()=>{
  const before=vpnBindings(policy)
  assert.equal(before.length,3)
  assert.equal(portalLoads(before).get('a'),2)
  assert.equal(portalLoads(before,'x').get('a'),1)
  assert.deepEqual(before.filter(activeBinding).map(b=>b.client.id),['x'])
  const after=structuredClone(policy)
  after.vpn_networks[0].clients[0].portal_id='b'
  assert.equal(portalLoads(vpnBindings(after)).get('b'),1)
  const info=nodeInfo(mesh.nodes,after)
  assert.deepEqual(info.get('A').firewallIds,['net'])
  assert.deepEqual(info.get('B').firewallIds,['net','ip'])
  assert.deepEqual(info.get('B').serviceIds,['service'])
})

test('网关取消再选保持提交顺序，停用设备仍阻止解除入口关联',()=>{
  const initial={...group,name:'Mobile'}
  const reordered=networkDraft(mesh,policy,initial,{...initial,portal_ids:['b','a']},'')
  assert.deepEqual(reordered.value.portal_ids,['a','b'])
  assert.equal(reordered.detaching,false)
  assert.equal(reordered.inUse,false)
  const removed=networkDraft(mesh,policy,initial,{...initial,portal_ids:['a']},'')
  assert.deepEqual(removed.removed,['b'])
  assert.equal(removed.inUse,true)
  assert.deepEqual(linkedNetworks(policy,'a').map(n=>n.id),['g','h'])
})
test('配置获取要求当前入口可用、已同步且未撤销，网关配置校验保留凭证限制',()=>{
  const node={...mesh.nodes[0],online:true,state:'applied',revision:3,applied_revision:3}
  const portal={...policy.vpn[0],endpoint:'example.invalid:51820',listen_port:51820,name:'Primary'}
  const canRead=patch=>profileUnavailable({network:{nodes:[{...node,...patch}]},policy},portal,first,group)
  assert.equal(canRead({}),'')
  assert.match(canRead({revoked:true}),/撤销/)
  assert.match(canRead({observing:true}),/接管/)
  assert.match(canRead({applied_revision:2}),/同步/)
  assert.match(canRead({online:false}),/未连接/)
  const scope={network:mesh,policy:{...policy,network_options:{credentials:{A:{}}}}}
  assert.match(portalError(scope,portal),/限时凭证/)
  assert.equal(portalError(scope,{...portal,enabled:false}),'')
  assert.match(portalError(scope,{...portal,id:'new'}),/一个/)
})
