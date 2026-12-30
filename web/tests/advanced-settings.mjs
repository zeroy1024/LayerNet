import {strict as assert} from 'node:assert'
import test from 'node:test'
import {effectiveSettings,setAdvanced,withAdvanced} from '../src/lib/engine/inheritance.ts'
import {nodeInfo} from '../src/lib/node-info.ts'
import {
  groups,options,advancedChanges,advancedErrors,advancedName,advancedOptions,advancedText,customNames,
  implicitValue,normalizeSettings,restoreInherited,togglePolarity,
} from '../src/lib/engine/index.ts'

test('网络和节点共享五类设置，每个开关和参数只属于一个分组',()=>{
  assert.deepEqual(groups.flatMap(g=>g.flags.map(o=>o.id)).sort(),options.map(o=>o.id).sort())
  const layout=Object.groupBy(groups,g=>g.section)
  assert.deepEqual(Object.keys(layout),['general','mesh','dns','security','engine'])
  assert.deepEqual(Object.values(layout).map(list=>list.flatMap(g=>g.items).length),[8,10,0,4,14])
  assert.deepEqual(groups.find(g=>g.name==='直连与打洞').flags.map(o=>o.id),['udp_punch','tcp_punch'])
})

const defaults={latency_first:false,magic_dns:false,relay:false,udp_punch:false,tcp_punch:false}
const base={defaults,overrides:{}}
const central={enable_exit_node:false,exit_nodes:['10.42.0.1'],enable_manual_routes:true,route_ids:['subnet'],routes:[],socks5_port:0}

test('旧策略可编辑，节点字段覆盖只改变指定值，零、空列表和空串都不代表继承',()=>{
  assert.deepEqual(effectiveSettings(base,'one'),defaults)
  const network=setAdvanced(base,undefined,{
    disable_p2p:true,disable_ipv6:false,listener_urls:['udp://0.0.0.0:11010'],
    instance_recv_bps_limit:'8192',socket_mark:3,relay_network_whitelist:['internal'],
  })
  const node=setAdvanced(network,'one',{
    disable_p2p:false,listener_urls:[],instance_recv_bps_limit:'',socket_mark:0,relay_network_whitelist:[],
  })
  assert.deepEqual(effectiveSettings(node,'one').advanced,{
    disable_p2p:false,disable_ipv6:false,listener_urls:[],instance_recv_bps_limit:'',socket_mark:0,relay_network_whitelist:[],
  })
  assert.deepEqual(effectiveSettings(node,'two'),network.defaults)
  assert.deepEqual(base,{defaults,overrides:{}})
  assert.equal(network.overrides.one,undefined)
  const reset=setAdvanced(node,'one',{socket_mark:undefined})
  assert.equal(effectiveSettings(reset,'one').advanced.socket_mark,3)
  assert.equal(node.overrides.one.advanced.socket_mark,0)
  assert.deepEqual(setAdvanced(setAdvanced(base,'one',{socket_mark:1}),'one',{socket_mark:undefined}),base)
})

test('全部恢复继承只清理节点配置页字段，保留路由及服务覆盖',()=>{
  const node=withAdvanced({udp_punch:true},{...central,disable_ipv6:false,dev_name:'',listener_urls:[]})
  assert.deepEqual(customNames(node),['UDP 打洞','TUN 接口名称','启用 IPv6','监听地址'])
  assert.deepEqual(restoreInherited(node),{advanced:central})
  assert.deepEqual(restoreInherited({latency_first:false,advanced:{socket_mark:0}}),{})
  for (const id of Object.keys(central)) assert.notEqual(advancedName(id),id)
  assert.equal(customNames({advanced:central}).length,0)
})

test('36 个管理选项不重复，负向字段按正向文案显示，默认值跟编译策略一致',()=>{
  const option=id=>advancedOptions.find(item=>item.id===id)
  assert.equal(advancedOptions.length,36)
  assert.equal(new Set(advancedOptions.map(o=>o.id)).size,36)
  assert.equal(advancedOptions.filter(o=>o.kind==='flag').length,26)
  for (const {id} of advancedOptions.filter(o=>o.kind==='flag')) {
    assert.equal(togglePolarity(id,togglePolarity(id,true)),true)
    assert.equal(advancedText(id,false),id.startsWith('disable_') || id==='no_tun'?'开启':'关闭')
  }
  assert.equal(implicitValue(option('disable_sym_hole_punching'),false),true)
  assert.equal(implicitValue(option('disable_sym_hole_punching'),true),false)
  assert.equal(implicitValue(option('disable_upnp')),true)
  for (const key of ['disable_kcp_input','disable_quic_input']) {
    assert.equal(advancedText(key,implicitValue(option(key))),'关闭')
    assert.equal(togglePolarity(key,true),false)
  }
  assert.equal(implicitValue(option('enable_private_mode')),true)
  assert.equal(implicitValue(option('bind_device')),false)
  assert.equal(implicitValue(option('socket_mark')),undefined)
  assert.equal(implicitValue(option('data_compress_algo')),'none')
  assert.equal(implicitValue(option('encryption_algorithm')),'aes-gcm')
  assert.equal(option('disable_encryption'),undefined)
  assert.deepEqual(option('encryption_algorithm').choices.map(c=>c.value),['aes-gcm','aes-256-gcm','chacha20'])
  assert.deepEqual(implicitValue(option('listener_urls'),false,1234),['tcp://0.0.0.0:1234','udp://0.0.0.0:1234'])
})

test('预览保留显式空值，表单清理空行但不清理路由，继承与相同默认值的显式覆盖可区分',()=>{
  const values=normalizeSettings({advanced:{...central,listener_urls:['  ',''],mapped_listeners:[' tcp://203.0.113.1:11010 ',''],disable_ipv6:true}})
  assert.deepEqual(values.advanced,{...central,listener_urls:[],mapped_listeners:['tcp://203.0.113.1:11010'],disable_ipv6:true})
  assert.deepEqual(advancedChanges({},values,defaults,true,11010,11010),[
    '启用 IPv6 · 继承（关闭） → 关闭',
    '监听地址 · 继承（tcp://0.0.0.0:11010、udp://0.0.0.0:11010） → 不监听',
    '监听映射 · 继承（无） → tcp://203.0.113.1:11010',
  ])
  assert.deepEqual(advancedChanges(values,values,defaults,true,11010,11010),[])
})

test('限速使用无精度损失的十进制字符串，校验标记范围、网卡名及列表格式',()=>{
  const errors=advanced=>advancedErrors({advanced})
  assert.deepEqual(errors({socket_mark:0,instance_recv_bps_limit:''}),{})
  assert.deepEqual(errors({socket_mark:4294967295,instance_recv_bps_limit:'18446744073709551615'}),{})
  for (const instance_recv_bps_limit of ['0','-5','1.2','1e3','18446744073709551616'])
    assert.ok(errors({instance_recv_bps_limit}).instance_recv_bps_limit)
  for (const socket_mark of [-1,0.5,4294967296,NaN]) assert.ok(errors({socket_mark}).socket_mark)
  assert.ok(errors({listener_urls:['tcp://:2345']}).listener_urls)
  assert.ok(errors({dev_name:'../tun'}).dev_name)
  assert.ok(errors({mapped_listeners:['udp://server:42','udp://server:42']}).mapped_listeners)
  assert.ok(errors({relay_network_whitelist:['two words']}).relay_network_whitelist)
  assert.ok(errors({relay_network_whitelist:['*','office-*']}).relay_network_whitelist)
  assert.deepEqual(errors({relay_network_whitelist:['*']}),{})
  assert.deepEqual(errors({relay_network_whitelist:[],listener_urls:[],mapped_listeners:['tcp://[::]:11010']}),{})
})

test('前端校验 IPv6 DHCP 与公网前缀合法性及主机位归零',()=>{
  const errors=advanced=>advancedErrors({advanced})
  assert.deepEqual(errors({dhcp_ipv6_cidr:'fd00:42::/64',ipv6_public_addr_prefix:'2001:db8:42::/64'}),{})
  assert.ok(errors({dhcp_ipv6_cidr:'fd00:42::1/64'}).dhcp_ipv6_cidr)
  assert.ok(errors({dhcp_ipv6_cidr:'fe80::/64'}).dhcp_ipv6_cidr)
  assert.ok(errors({dhcp_ipv6_cidr:'fd00:42::/127'}).dhcp_ipv6_cidr)
  assert.ok(errors({ipv6_public_addr_prefix:'fd00:42::/64'}).ipv6_public_addr_prefix)
  assert.ok(errors({ipv6_public_addr_prefix:'2001:db8:42::1/64'}).ipv6_public_addr_prefix)
  assert.ok(errors({ipv6_public_addr_prefix:'not-ipv6'}).ipv6_public_addr_prefix)
})

test('nodeInfo 按固定 IP 关联待接入节点并分别统计节点和转发覆盖',()=>{
  const nodes=[
    {id:'n1',name:'alpha',ip:'10.42.0.1',mtu_override:null,effective_mtu:1380,online:false,observing:false,state:'waiting',revision:1,applied_revision:0},
    {id:'n2',name:'beta',ip:'10.42.0.2',mtu_override:1400,effective_mtu:1400,online:true,observing:false,state:'applied',revision:1,applied_revision:1},
  ]
  const policy={
    defaults,
    overrides:{
      n1:{advanced:{disable_ipv6:false,enable_manual_routes:true,socks5_port:1080}},
      n2:{latency_first:true,advanced:{enable_exit_node:true}},
    },
    peers:[],routes:[],services:[],vpn:[],
    firewall:{default_action:'allow',rules:[
      {id:'r1',name:'disabled-ip-rule',enabled:false,action:'deny',sources:['10.42.0.1'],destinations:['10.42.0.2/32'],protocols:['tcp'],ports:'22'},
      {id:'r2',name:'any',enabled:true,action:'allow',sources:['*'],destinations:['*'],protocols:['tcp'],ports:'80'},
    ]},
  }
  const info=nodeInfo(nodes,policy)
  assert.deepEqual(info.get('n1').firewallIds,['r1','r2'])
  assert.deepEqual(info.get('n2').firewallIds,['r1','r2'])
  assert.deepEqual(info.get('n1').custom,['启用 IPv6'])
  assert.deepEqual(info.get('n1').forwardingCustom,['路由接收','SOCKS5 代理'])
  assert.deepEqual(info.get('n2').custom,['MTU','延迟优先'])
  assert.deepEqual(info.get('n2').forwardingCustom,['出口节点'])
})
