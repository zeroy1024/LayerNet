import assert from 'node:assert/strict'
import sample from '../src/example.json' with {type:'json'}
import {advancedOptions} from '../src/components/config-options.ts'

// Only run in the managed UI fixture with /import/preview intercepted. This
// exercises the file reader, strict schema, peer plan and immutable preview.
export async function advancedImport(page) {
  const draft=structuredClone(sample)
  const {policy,nodes}=draft
  const node=nodes[0].id
  const endpoint='tcp://203.0.113.7:11010'
  const key=Buffer.alloc(32,42).toString('base64')
  policy.network_options={
    peer_keys:{[endpoint]:key},
    credentials:{[node]:{expiry_unix:2000000000,allow_relay:true,reusable:false}},
    dns:{domain:'lab.test',zones:[{origin:'apps.test',ttl:120,records:[
      {name:'api',kind:'A',value:'10.42.0.3',ttl:60},
      {name:'api',kind:'A',value:'10.42.0.4',ttl:60},
    ]}]},
  }
  policy.peers=[endpoint]
  policy.routes[0].mapped_cidr='172.21.5.0/24'
  const flags=advancedOptions.filter(option=>option.kind==='flag').map(({id})=>[id,false])
  policy.defaults.advanced={
    ...Object.fromEntries(flags),listener_urls:[],mapped_listeners:['udp://203.0.113.9:11010'],
    dev_name:'ln0',socket_mark:0,data_compress_algo:'lzo',encryption_algorithm:'aes-256-gcm',
    instance_recv_bps_limit:'18446744073709551615',relay_network_whitelist:['lab-*'],
    ipv6_public_addr_prefix:'',dhcp_ipv6_cidr:'fd42::/64',enable_manual_routes:true,routes:['10.80.0.0/16'],
    enable_exit_node:false,exit_nodes:[],socks5_port:0,
  }
  assert.equal(Object.keys(policy.defaults.advanced).length,41)
  policy.overrides[node]={advanced:{disable_p2p:true,instance_recv_bps_limit:'',relay_network_whitelist:[]}}
  const load=data=>page.getByLabel('选择网络草稿文件').setInputFiles({
    name:'draft.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(data)),
  })
  const button=name=>page.getByRole('button',{name,exact:true})
  const dialog=page.getByRole('dialog')
  const rule={id:crypto.randomUUID(),name:'Test',enabled:true,sources:['*'],destinations:['*'],ports:'22',action:'allow'}
  const portal={id:crypto.randomUUID(),node_id:nodes[1].id,name:'Gateway',listen_port:51820,enabled:true}
  for(const invalid of [
    data=>{data.policy.network_options.client_dhcp=true},
    data=>{data.policy.network_options.secure_mode=false},
    data=>{data.policy.network_options.secure_mode=true},
    data=>{data.policy.defaults.advanced.disable_encryption=false},
    data=>{data.policy.firewall.rules=[{...rule,protocol:'tcp'}]},
    data=>{data.policy.firewall.rules=[{...rule,protocols:['tcp','tcp']}]},
    data=>{data.policy.vpn=[{...portal,clients:[]}]},
    data=>{
      data.policy.vpn=[portal]
      data.policy.vpn_networks=[{id:crypto.randomUUID(),name:'Office',cidr:'10.89.0.0/24',enabled:true,
        portal_ids:[portal.id],clients:[{id:crypto.randomUUID(),name:'Phone',ip:'10.89.0.2',enabled:true}]}]
    },
    data=>{data.policy.network_options.credentials[node].private_key='rejected'},
    data=>{data.policy.overrides[node].advanced.private_key='rejected'},
    data=>{data.policy.defaults.advanced.disable_encryption=true},
    data=>{data.policy.overrides[node].advanced.encryption_algorithm='xor'},
    data=>{data.policy.defaults.advanced.instance_recv_bps_limit='18446744073709551616'},
    data=>{data.policy.network_options.dns.zones[0].records[0].kind='UNKNOWN'},
  ]){
    const candidate=structuredClone(draft)
    invalid(candidate)
    await load(candidate)
    await page.getByText(/草稿格式或字段无效/).waitFor()
    assert.equal(await button('校验导入').count(),0)
    // Clear the previous error before the next assertion.
    await button('加载 8 节点示例').click()
    await button('取消').click()
    await page.getByText(/草稿格式或字段无效/).waitFor({state:'hidden'})
  }
  await load(draft)
  await page.getByText(/172\.28\.61\.0\/24 → 172\.21\.5\.0\/24/).waitFor()
  const preview=page.waitForRequest(request=>request.url().endsWith('/import/preview'))
  await button('校验导入').click()
  assert.deepEqual((await preview).postDataJSON(),draft)
  await dialog.getByRole('heading',{name:'导入配置明细'}).waitFor()
  await dialog.getByText('DNS 记录 · apps.test · api A #2',{exact:true}).waitFor()
  await dialog.getByText('10.42.0.4 · TTL 60 秒',{exact:true}).waitFor()
  await dialog.getByText('节点凭证 · Atlas',{exact:true}).waitFor()
  await dialog.getByText(key,{exact:true}).waitFor()
  await dialog.getByText('18446744073709551615 B/s',{exact:true}).waitFor()
  await button('返回修改').click()
  await dialog.waitFor({state:'hidden'})
  await button('取消').click()
  console.log('✓ 高级选项、DNS、凭证策略、公钥、映射网段导入核对，拒绝私钥及非法字段')
}
