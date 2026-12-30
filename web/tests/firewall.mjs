import {editRule,ruleDraft,saveRules} from '../src/features/firewall/rule-draft.ts'
import {objectDraft,saveObjects} from '../src/features/firewall/object-draft.ts'
import assert from 'node:assert/strict'
import test from 'node:test'
import {
  addressIndex, ruleCoverage, addressListError, addressLookup, allowsPorts, entranceRules, hiddenBy,
  intervalsToCidrs, mergeIntervals, objectRef, objectReferences, parseAddresses,
  portsError, protocolLabel, protocolsError, resolveObjects, transport,
  uncoveredEntrances, wouldCycle,
} from '../src/lib/firewall.ts'

test('服务入口筛选保留来源条件不同的候选规则，支持多协议和地址对象', () => {
  const ip = '10.1.0.2'
  const service = {bind_ip: ip, bind_port: 8080, protocol: 'tcp'}
  const obj = {id: 'o1', name: 'WebNet', entries: ['10.1.0.0/24']}
  const first = {enabled: true, protocols: ['tcp', 'udp'], ports: '22, 8000-8080', destinations: [objectRef('o1')]}
  const any = {enabled: true, protocols: ['any'], ports: '', destinations: ['*']}
  const rules = [{...first, enabled: false}, first, {...first, protocols: ['udp']}, {...first, ports: '80'},
    {...first, destinations: ['10.1.0.3']}, any]
  assert.deepEqual(entranceRules(rules, service, ip, [obj]), [first, any])
  assert.deepEqual(entranceRules(rules, {...service, bind_ip: '0.0.0.0'}, ip, [obj]), [first, any])
  assert.deepEqual(entranceRules(rules, {...service, bind_ip: '127.0.0.1'}, ip, [obj]), [])
  const web = {...service, enabled: true, node_id: 'n', target_ip: '192.168.1.2', target_port: 80}
  const net = {nodes: [{id: 'n', ip}]}
  const deny = {...first, action: 'deny', destinations: ['192.168.1.1-192.168.1.10'], ports: '80'}
  assert.deepEqual(uncoveredEntrances(deny, [web, {...web, enabled: false}], net, [obj]), [web])
  assert.deepEqual(uncoveredEntrances({...any, action: 'deny'}, [web], net, [obj]), [])
})

test('规则保存地址，支持单 IP、IP 范围、CIDR、地址对象与单独通配符', () => {
  assert.deepEqual(
    parseAddresses('10.0.0.1， 172.28.61.10 - 172.28.61.20, 192.168.0.0/24,10.0.0.1'),
    ['10.0.0.1', '172.28.61.10-172.28.61.20', '192.168.0.0/24'],
  )
  const objs = [{id: 'a', name: 'LAN', entries: ['10.22.1.0/24']}]
  for (const text of ['*', '10.0.0.2, 10.0.0.3/32', '0.0.0.0/0', '192.168.10.0/24', '172.28.61.10-172.28.61.20'])
    assert.equal(addressListError(parseAddresses(text), objs), '')
  assert.equal(addressListError([objectRef('a'), '10.0.0.5'], objs), '')
  assert.ok(addressListError([objectRef('missing')], objs))
  assert.ok(addressListError(['*', objectRef('a')], objs))
  for (const text of ['', '*,10.0.0.1', '10.0.0.1/24', '10.0.0.0/+24', '10.0.0.1/34',
    '172.28.61.20-172.28.61.10', '10.0.0.1-10.0.0.2-10.0.0.3',
    'node-1', '00000000-0000-4000-8000-000000000101', '::1'])
    assert.ok(addressListError(parseAddresses(text), objs), text)
  assert.ok(addressListError(Array.from({length: 129}, (_, i) => '10.0.0.' + i), objs))
})

test('地址对象支持嵌套与 IP 范围无损拆最小 CIDR，并拦截循环嵌套、通配符与超深', () => {
  const objects = [
    {id: 'a', name: 'Range', entries: ['172.28.61.10-172.28.61.20']},
    {id: 'b', name: 'Group', entries: ['10.22.1.0/24'], children: ['a']},
  ]
  const res = resolveObjects(objects)
  assert.equal(res.error, '')
  assert.deepEqual(res.map.get('a').cidrs, [
    '172.28.61.10/31', '172.28.61.12/30', '172.28.61.16/30', '172.28.61.20/32',
  ])
  assert.equal(res.map.get('b').depth, 1)
  assert.equal(wouldCycle(objects, 'a', 'b'), true)
  assert.equal(wouldCycle(objects, 'b', 'a'), false)
  assert.equal(wouldCycle(objects, 'a', 'a'), true)

  // Cycle
  assert.ok(resolveObjects([
    {id: 'a', name: 'A', entries: ['10.0.0.1'], children: ['b']},
    {id: 'b', name: 'B', children: ['a']},
  ]).error)
  // Wildcard forbidden
  assert.ok(resolveObjects([{id: 'w', name: 'W', entries: ['*']}]).error)
  // Empty forbidden
  assert.ok(resolveObjects([{id: 'e', name: 'E'}]).error)
  // Duplicate names
  assert.ok(resolveObjects([
    {id: '1', name: 'Home', entries: ['10.0.0.1']},
    {id: '2', name: 'home', entries: ['10.0.0.2']},
  ]).error)
  // Full range merge
  assert.deepEqual(intervalsToCidrs(mergeIntervals([{start: 0, end: 0xFFFFFFFF}])), ['0.0.0.0/0'])

  const refs = objectReferences('a', {
    default_action: 'deny',
    objects,
    rules: [{id: 'r1', name: 'DNS', enabled: true, sources: [objectRef('a')], destinations: ['*'], protocols: ['tcp'], ports: '53', action: 'allow'}],
  })
  assert.deepEqual(refs.objects.map(o => o.id), ['b'])
  assert.deepEqual(refs.rules.map(r => r.id), ['r1'])
})

test('地址关联使用固定节点 IP 与网关通告网段，忽略旧地址和映射前的地址', () => {
  const network = {nodes: [{id: 'a', ip: '10.0.0.1', name: 'alpha'}, {id: 'b', ip: '10.0.0.2', observed_ip: '10.0.0.4', name: 'beta'}]}
  const policy = {
    vpn: [],
    routes: [{enabled: true, name: 'home', node_id: 'a', cidr: '192.168.1.0/24', mapped_cidr: '10.20.1.0/24'}],
    firewall: {default_action: 'allow', objects: [{id: 'o1', name: '办公网', entries: ['10.20.1.0/24']}], rules: []},
  }
  const label = addressLookup(network, policy)
  assert.equal(label('10.0.0.1/32'), 'alpha')
  assert.equal(label('10.0.0.2'), 'beta')
  assert.equal(label('10.0.0.4'), '')
  assert.equal(label('10.0.0.3'), '')
  assert.equal(label('10.0.0.0/24'), 'alpha、beta')
  assert.equal(label(objectRef('o1')), '办公网')
  for (const value of ['10.20.1.0/24', '10.20.1.9', '10.20.1.128/25', '10.20.1.5-10.20.1.8']) assert.equal(label(value), 'home · 经 alpha')
  for (const value of ['*', '0.0.0.0/0', '192.168.1.12', '10.20.2.0']) assert.equal(label(value), '')
  network.nodes[0].ip = '10.0.0.5'
  assert.equal(addressLookup(network, policy)('10.0.0.1'), '')
})

test('独立 VPN 网段关联地址池，设备地址只提示当前入口', () => {
  const network = {nodes: [{id: 'a', name: 'A', ip: '10.0.0.1'}, {id: 'b', name: 'B', ip: '10.0.0.2'}]}
  const client = {name: '手机', ip: '10.89.0.1', enabled: true, portal_id: 'p1'}
  const pool = {name: '出差', cidr: '10.89.0.0/24', enabled: true, clients: [client], portal_ids: ['p1', 'p2']}
  const policy = {
    routes: [], vpn_networks: [pool], vpn: [
      {id: 'p1', node_id: 'a', enabled: true},
      {id: 'p2', node_id: 'b', enabled: true},
    ],
  }
  const label = addressLookup(network, policy)
  for (const value of [pool.cidr, '10.89.0.0/25', '10.89.0.2']) assert.equal(label(value), 'VPN 网络 · 出差')
  assert.equal(label(client.ip), '出差 · 手机 · 经 A')
  client.portal_id = 'p2'
  assert.equal(addressLookup(network, policy)(client.ip + '/32'), '出差 · 手机 · 经 B')
  pool.enabled = false
  assert.equal(addressLookup(network, policy)(client.ip), '出差 · 手机 · 经 B（已停用）')
  assert.equal(addressLookup(network, policy)(pool.cidr), 'VPN 网络 · 出差（已停用）')
})

test('多协议校验、端口开关、覆盖检测和展示文本保持一致', () => {
  for (const value of ['', '1, 2-65535', '8080-8080']) assert.equal(portsError(value), '')
  for (const value of ['0', '65536', '20-10', '-1', '443,', '+22', '1,,4', '1-2-3', '1'.repeat(513)])
    assert.ok(portsError(value))
  assert.equal(protocolsError(['tcp', 'udp']), '')
  assert.equal(protocolsError(['any']), '')
  assert.ok(protocolsError([]))
  assert.ok(protocolsError(['any', 'tcp']))
  assert.ok(protocolsError(['tcp', 'tcp']))
  assert.equal(allowsPorts(['tcp', 'udp']), true)
  assert.equal(allowsPorts(['tcp', 'icmp']), false)
  assert.equal(allowsPorts(['any']), false)
  assert.equal(protocolLabel(['udp', 'tcp']), 'TCP / UDP')
  assert.equal(transport({protocols: ['tcp'], source_ports: '50000-52000', ports: '443'}), 'TCP · 源端口 50000-52000 · 目标端口 443')
  assert.equal(transport({protocols: ['udp', 'tcp'], ports: '53'}), 'TCP / UDP · 源端口 任意 · 目标端口 53')
  assert.equal(transport({protocols: ['tcp', 'icmp']}), 'TCP / ICMP')
  assert.equal(transport({protocols: ['any']}), '任意协议')

  const objs = [{id: 'o1', name: 'Lan', entries: ['10.0.0.0/24']}]
  const rules = [
    {id: '1', name: 'Both', enabled: true, sources: [objectRef('o1')], destinations: ['10.1.0.1'], protocols: ['tcp', 'udp'], ports: '53', action: 'allow'},
    {id: '2', name: 'Sub', enabled: true, sources: ['10.0.0.5'], destinations: ['10.1.0.1'], protocols: ['udp'], ports: '53', action: 'deny'},
    {id: '3', name: 'Icmp', enabled: true, sources: ['10.0.0.5'], destinations: ['10.1.0.1'], protocols: ['icmp'], ports: '', action: 'deny'},
  ]
  assert.equal(hiddenBy(rules, 1, objs)?.id, '1')
  assert.equal(hiddenBy(rules, 2, objs), undefined)
})

test('规则草稿保留排序语义，插入位置消失时不能落到末尾',()=>{
  const first={id:'a',name:'A',enabled:true,action:'allow',sources:['*'],destinations:['*'],protocols:['any'],ports:''}
  const last={...first,id:'b',name:'B',protocols:['tcp'],ports:'443',source_ports:'3000'}
  const original=[first,last]
  const policy={firewall:{rules:original,default_action:'deny'},services:[]}
  const next={...editRule(last),name:'Next'}
  const build=(edit,before)=>ruleDraft({nodes:[]},policy,original,[],edit,before)
  const renamed=build(next,null)
  assert.equal(renamed.renameOnly,true)
  assert.equal(renamed.shadow,first)
  assert.equal(build(next,'a').renameOnly,false)
  assert.equal(build(next,'gone').proposedIndex,-1)
  const icmp=build({...next,protocols:['icmp']},null)
  assert.equal(icmp.showPorts,false)
  assert.equal(icmp.candidate.source_ports,undefined)
  assert.equal(icmp.candidate.ports,'')
  const changed=build({...next,ports:' 80，443 ',sourceText:'10.3.4.5, 10.3.4.5'},'a')
  assert.deepEqual(changed.candidate.sources,['10.3.4.5'])
  assert.equal(changed.candidate.ports,'80,443')
  assert.deepEqual(saveRules(policy,changed.proposed).firewall.rules.map(r=>r.id),['b','a'])
  assert.deepEqual(original.map(r=>r.id),['a','b'])
})
test('对象编辑保留禁用规则引用，阻止重名和循环子对象，删除最后一项清空配置',()=>{
  const a={id:'a',name:'Office',entries:['10.0.0.2']}
  const b={id:'b',name:'Mobile',children:['a']}
  const rule={id:'r',enabled:false,name:'First',sources:[objectRef('a')],destinations:['*']}
  const policy={firewall:{rules:[rule],objects:[a,b]}}
  const input={id:'a',name:'Office',entriesText:'10.0.0.3',children:[]}
  const result=objectDraft(policy,input)
  assert.deepEqual(result.refs.rules.map(r=>r.id),['r'])
  assert.equal(result.referenced,true)
  assert.deepEqual(result.eligibleChildren,[])
  assert.equal(result.skippedCycleCount,1)
  assert.equal(objectDraft(policy,{...input,name:'mobile'}).nameDuplicate,true)
  assert.equal(objectDraft(policy,{...input,children:['b']}).invalid,true)
  assert.equal(saveObjects(policy,[]).firewall.objects,undefined)
  assert.deepEqual(policy.firewall.objects[0].entries,['10.0.0.2'])
})

test('批量覆盖提示保留首条启用规则，按新顺序和地址对象版本重新计算',()=>{
  const obj={id:'o',name:'Group',entries:['10.1.2.0/24']}
  const index=addressIndex([obj])
  const base={name:'A',enabled:true,sources:[objectRef('o')],destinations:['*'],protocols:['any'],ports:''}
  const first={...base,id:'a',action:'allow'}
  const second={...base,id:'b',action:'deny'}
  const last={...base,id:'c',sources:['10.1.2.3'],protocols:['udp','tcp'],ports:'53,443',source_ports:'5000'}
  assert.deepEqual(ruleCoverage([first,second,last],index),[undefined,first,first])
  assert.equal(ruleCoverage([second,first,last],index)[2],second)
  assert.equal(ruleCoverage([{...first,enabled:false},second,last],index)[2],second)
  const changed=addressIndex([{...obj,entries:['10.1.3.0/24']}])
  assert.equal(ruleCoverage([first,second,last],changed)[2],undefined)
  assert.equal(ruleCoverage([first,second,last],index)[2],first)
  assert.equal(ruleCoverage([{...first,source_ports:'1-50'},last],index)[1],undefined)
})
