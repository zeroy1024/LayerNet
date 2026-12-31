import {virtualEntrance} from '../src/lib/firewall.ts'
import {forwardingIndex,forwardingRows} from '../src/features/routing/forwarding-index.ts'
import {entryChange,entryDraft} from '../src/features/routing/entry-draft.ts'
import {exitUsage} from '../src/features/routing/exit-order.ts'
import assert from 'node:assert/strict'
import test from 'node:test'
import {effectiveSettings, setAdvanced} from '../src/lib/engine/inheritance.ts'
import {forwardingPatch, forwardingSource, forwardingValues} from '../src/lib/forwarding.ts'

const defaults = {
  routes:['10.1.0.0/24'],enable_manual_routes:true,exit_nodes:['10.8.0.2','10.8.0.1'],enable_exit_node:true,socks5_port:1080,
}
const policy = {defaults:{advanced:defaults},overrides:{n:{relay:true,advanced:{disable_quic_input:true}}}}

test('端口转发入口只匹配监听节点的虚拟地址，继承和显式 TUN 设置与后端一致',()=>{
  const ip='10.42.0.1'
  const service={node_id:'n',protocol:'udp',bind_ip:ip,bind_port:8091}
  const ingress={destination:ip,protocol:'udp',port:8091}
  const disabled=setAdvanced(policy,undefined,{no_tun:true})
  const enabled=setAdvanced(disabled,'n',{no_tun:false})
  for(const bind_ip of [ip,'0.0.0.0']){
    const input={...service,bind_ip}
    assert.deepEqual(virtualEntrance(policy,input,ip),ingress)
    assert.deepEqual(virtualEntrance(enabled,input,ip),ingress)
    assert.equal(virtualEntrance(disabled,input,ip),undefined)
  }
  assert.equal(virtualEntrance(policy,service),undefined)
  for(const bind_ip of ['127.0.0.1','10.42.0.2','192.168.1.1']){
    assert.equal(virtualEntrance(policy,{...service,bind_ip},ip),undefined)
  }
})

test('集中页按字段覆盖，显式空列表、关闭和端口 0 都不会恢复继承',()=>{
  const manual = setAdvanced(policy,'n',forwardingPatch('manual',undefined,[],0))
  const exit = setAdvanced(manual,'n',forwardingPatch('exit',false,[],0))
  const socks = setAdvanced(exit,'n',forwardingPatch('socks5',false,undefined,1080))
  const advanced = effectiveSettings(socks,'n').advanced
  assert.deepEqual(advanced,{
    disable_quic_input:true,enable_manual_routes:true,routes:[],enable_exit_node:false,exit_nodes:[],socks5_port:0,
  })
  assert.equal(forwardingSource('manual',socks.overrides.n.advanced),'部分覆盖')
  assert.equal(forwardingSource('exit',socks.overrides.n.advanced),'单独设置')
  assert.deepEqual(socks.defaults,policy.defaults)
  const reset=['manual','exit','socks5'].reduce((prev,section)=>
    setAdvanced(prev,'n',forwardingPatch(section,undefined,undefined,0)),socks)
  assert.deepEqual(reset,policy)
  assert.equal(forwardingSource('manual',reset.overrides.n.advanced),'继承')
})

test('出口列表保留先后顺序，只在具体节点排除其自身地址',()=>{
  assert.deepEqual(forwardingValues('exit',defaults,'10.8.0.1').addresses,['10.8.0.2'])
  assert.deepEqual(forwardingValues('exit',defaults).addresses,['10.8.0.2','10.8.0.1'])
  const changed=setAdvanced(policy,undefined,forwardingPatch('socks5',true,undefined,1081))
  assert.equal(effectiveSettings(changed,'n').advanced.socks5_port,1081)
  assert.equal(policy.defaults.advanced.socks5_port,1080)
})

import {receives, receivePatch, receiveMode, exitOrder, removeExitReferences, providesExit} from '../src/lib/route-selection.ts'

test('接收策略按路由 ID 跟随映射与启停，自己的发布除外，固定网段保持原值',()=>{
  const origin={id:'r',node_id:'gw',cidr:'10.1.0.0/24',enabled:true}
  const mapped={...origin,mapped_cidr:'10.2.0.0/24'}
  const selected = setAdvanced({...policy,routes:[origin]},undefined,receivePatch('selected',['r'],[]))
  assert.equal(receiveMode(selected.defaults.advanced),'selected')
  assert.equal(receives(selected,{id:'n'},mapped),true)
  assert.equal(receives(selected,{id:'gw'},mapped),false)
  assert.deepEqual(effectiveSettings(selected,'gw').advanced.route_ids,[])
  assert.equal(receives(selected,{id:'n'},{...origin,enabled:false}),false)
  assert.equal(receives(selected,{id:'n'},{...origin,id:'other'}),false)
  const literal = setAdvanced(selected,'n',{routes:[origin.cidr]})
  assert.equal(receives(literal,{id:'n'},origin),true)
  assert.equal(receives(literal,{id:'n'},mapped),false)
  assert.equal(effectiveSettings(literal,'n').advanced.route_ids,undefined)
  const except = setAdvanced(selected,'n',receivePatch('none',[],[]))
  assert.equal(receives(except,{id:'n'},origin),false)
  assert.equal(receiveMode(effectiveSettings(except,'n').advanced),'none')
  const all = setAdvanced(except,'n',receivePatch('all',[],[]))
  assert.equal(receives(all,{id:'n'},{...origin,id:'other'}),true)
  assert.equal(receives(setAdvanced(all,'n',{no_tun:true}),{id:'n'},origin),false)
  assert.equal(forwardingSource('manual',{enable_manual_routes:true,route_ids:[]}), '单独设置')
  assert.deepEqual(setAdvanced(all,'n',receivePatch('inherit',[],[])),selected)
})

test('提供出口与使用出口独立，使用列表清除目标后保持顺序、继承和显式空列表',()=>{
  const node={id:'n',ip:'10.8.0.1'}
  const stop = setAdvanced(policy,'n',{enable_exit_node:false})
  assert.equal(providesExit(stop,node),false)
  assert.deepEqual(exitOrder(stop,node),['10.8.0.2'])
  const users = setAdvanced(stop,'u',{exit_nodes:['10.8.0.1']})
  const clean = removeExitReferences(users,new Set([node.ip]))
  assert.deepEqual(exitOrder(clean),['10.8.0.2'])
  assert.equal(clean.overrides.n.advanced.exit_nodes,undefined)
  assert.deepEqual(clean.overrides.u.advanced.exit_nodes,[])
  assert.deepEqual(users.overrides.u.advanced.exit_nodes,[node.ip])
  assert.equal(providesExit(clean,node),false)
})

import {updateRoute, recipients, references, advertisement, routeReports, routeSummary} from '../src/lib/route-plan.ts'
import {routeAssignment,exitAssignment} from '../src/lib/route-assignment.ts'

const receivers=[{id:'gw',ip:'10.1.1.1'},{id:'a',ip:'10.1.1.2'},{id:'b',ip:'10.1.1.3'}]
const branch={id:'r',node_id:'gw',cidr:'10.80.0.0/24',enabled:true}
const base={routes:[branch],defaults:{},overrides:{}}

test('默认接收与节点例外并存时，保留现有策略和只指定当前名单应分别处理新节点',()=>{
  const [,a,b]=receivers
  const next={id:'new'}
  for(const defaults of [base,setAdvanced(base,undefined,receivePatch('selected',[branch.id],[]))]){
    const policy=setAdvanced(defaults,b.id,receivePatch('none',[],[]))
    const original=routeAssignment(policy,branch,receivers)
    assert.equal(original.selection.mode,'mixed')
    assert.deepEqual(original.selected,[a])
    assert.equal(original.draft,policy)
    assert.equal(receives(original.draft,next,branch),true)

    const choice={mode:'selected',ids:[a.id]}
    const {draft,error}=routeAssignment(policy,branch,receivers,choice)
    assert.equal(error,'')
    assert.deepEqual(recipients([...receivers,next],draft,branch),[a])
    assert.equal(routeAssignment(draft,branch,receivers).selection.mode,'selected')
    assert.equal(receives(policy,next,branch),true)
  }
  const none=setAdvanced(setAdvanced(base,a.id,receivePatch('none',[],[])),b.id,receivePatch('none',[],[]))
  assert.match(routeAssignment(none,branch,receivers,{mode:'selected',ids:[]}).error,/请选择/)
})

test('出口混合继承改为指定相同名单时保留当前顺序，后续节点仅继承其他出口',()=>{
  const [gateway,a,b]=receivers
  const next={id:'new',ip:'10.1.1.4'}
  const defaults=setAdvanced(base,undefined,{exit_nodes:[b.ip,gateway.ip]})
  const policy=setAdvanced(defaults,b.id,{exit_nodes:[]})
  const original=exitAssignment(policy,gateway,receivers,{})
  assert.equal(original.selection.mode,'mixed')
  assert.deepEqual(original.selected,[a])
  assert.deepEqual(original.draft,policy)
  assert.deepEqual(exitOrder(original.draft,next),[b.ip,gateway.ip])

  const {draft,error}=exitAssignment(policy,gateway,receivers,{selection:{mode:'selected',ids:[a.id]}})
  assert.equal(error,'')
  assert.deepEqual(exitOrder(draft,a),[b.ip,gateway.ip])
  assert.deepEqual(exitOrder(draft,b),[])
  assert.deepEqual(exitOrder(draft,next),[b.ip])
  assert.deepEqual(exitOrder(policy,next),[b.ip,gateway.ip])
})

test('按路由指定节点、停启与新增路由不冻结自动策略，删除或换网关会清理排除项',()=>{
  const [gateway,a,b]=receivers
  const result=routeAssignment(base,branch,receivers,{mode:'selected',ids:['a']})
  assert.equal(result.error,'')
  assert.deepEqual(result.draft.defaults.advanced.excluded_route_ids,['r'])
  assert.deepEqual(recipients(receivers,result.draft,branch),[a])
  assert.deepEqual(result.draft.overrides.a.advanced.excluded_route_ids,[])
  assert.equal(receives(result.draft,b,{...branch,id:'later'}),true)
  assert.equal(receives(result.draft,{id:'new'},branch),false)
  const paused={...branch,enabled:false}
  assert.deepEqual(routeAssignment(result.draft,paused,receivers).selected,[a])
  assert.deepEqual(recipients(receivers,result.draft,paused),[])
  const all=routeAssignment(result.draft,branch,receivers,{mode:'all',ids:[]})
  assert.deepEqual(recipients(receivers,all.draft,branch),[a,b])
  const explicit=setAdvanced(base,b.id,receivePatch('except',['r'],[]))
  assert.equal(receiveMode(explicit.overrides.b.advanced),'except')
  assert.equal(receives(explicit,b,branch),false)
  assert.equal(receives(explicit,gateway,branch),false)
  assert.deepEqual(updateRoute(explicit,{...branch,node_id:b.id}).overrides.b.advanced.excluded_route_ids,[])
  assert.deepEqual(updateRoute(result.draft,branch,true).defaults.advanced.excluded_route_ids,[])
  assert.deepEqual(setAdvanced(explicit,b.id,receivePatch('inherit',[],[])),base)
  assert.deepEqual(base.overrides,{})
})

test('路由分配保留额外网段、其他路由和无关设置，拒绝静默移除固定 CIDR 或超限',()=>{
  const manual={enable_manual_routes:true,route_ids:['other'],routes:['10.5.0.0/16'],socks5_port:1080}
  const input=setAdvanced(base,'a',manual)
  const nodes=[...receivers,{id:'removed',revoked:true},{id:'read',observing:true},{id:'off'}]
  const result=routeAssignment(setAdvanced(input,'off',{no_tun:true}),branch,nodes,{mode:'all',ids:[]})
  assert.deepEqual(result.candidates,receivers.slice(1))
  assert.deepEqual(result.draft.overrides.a.advanced,{...manual,route_ids:['other','r']})
  assert.deepEqual(routeAssignment(result.draft,branch,nodes,{mode:'none',ids:[]}).draft.overrides.a.advanced,manual)
  const literal=setAdvanced(input,'a',{routes:[branch.cidr]})
  assert.match(routeAssignment(literal,branch,receivers,{mode:'none',ids:[]}).error,/手动填写/)
  const max=setAdvanced(input,'a',{route_ids:Array.from({length:127},(_,i)=>String(i))})
  assert.match(routeAssignment(max,branch,receivers,{mode:'all',ids:[]}).error,/128/)
})

test('从网关分配使用节点时保留其他出口顺序、独立首选、默认继承和显式不使用',()=>{
  const [gateway,a,b]=receivers
  const original=[a.ip,b.ip]
  const input=setAdvanced(base,undefined,{exit_nodes:original})
  const all=exitAssignment(input,gateway,receivers,{selection:{mode:'all',ids:[]}})
  assert.deepEqual(all.draft.defaults.advanced.exit_nodes,[...original,gateway.ip])
  assert.deepEqual(all.draft.overrides,{})
  assert.deepEqual(exitOrder(all.draft,gateway),original)
  const first=exitAssignment(all.draft,gateway,receivers,{positions:{a:0}})
  assert.deepEqual(exitOrder(first.draft,a),[gateway.ip,b.ip])
  assert.deepEqual(exitOrder(first.draft,b),[a.ip,gateway.ip])
  assert.deepEqual(exitOrder(first.draft),[...original,gateway.ip])
  const removed=exitAssignment(first.draft,gateway,receivers,{selection:{mode:'selected',ids:['b']}})
  assert.deepEqual(exitOrder(removed.draft,a),[b.ip])
  assert.deepEqual(exitOrder(removed.draft,b),[a.ip,gateway.ip])
  assert.deepEqual(exitOrder(removed.draft),original)
  assert.deepEqual(exitOrder(input),original)
  const only=setAdvanced(base,a.id,{exit_nodes:[gateway.ip]})
  const none=exitAssignment(only,gateway,receivers,{selection:{mode:'none',ids:[]}})
  assert.deepEqual(none.draft.overrides.a.advanced.exit_nodes,[])
  assert.match(exitAssignment(base,gateway,receivers,{selection:{mode:'selected',ids:[]}}).error,/请选择/)
})

const subnet={id:'home',node_id:'gateway',cidr:'192.168.1.0/24',mapped_cidr:'10.90.1.0/24',enabled:true}
test('更换网关和删除只清理需要清理的路由 ID，保留显式空列表和旧网段',()=>{
  const input={routes:[subnet],defaults:{advanced:{enable_manual_routes:true,route_ids:['home']}},
    overrides:{new:{advanced:{route_ids:['home']}},receiver:{advanced:{route_ids:['home'],routes:[subnet.cidr]}}}}
  const next=updateRoute(input,{...subnet,node_id:'new'})
  assert.deepEqual(next.overrides.new.advanced.route_ids,[])
  assert.equal(next.overrides.receiver,input.overrides.receiver)
  assert.equal(next.defaults,input.defaults)
  assert.deepEqual(input.overrides.new.advanced.route_ids,['home'])
  const deleted=updateRoute(next,subnet,true)
  assert.deepEqual(deleted.routes,[])
  assert.deepEqual(deleted.defaults.advanced.route_ids,[])
  assert.deepEqual(deleted.overrides.receiver.advanced,{route_ids:[],routes:[subnet.cidr]})
  assert.equal(receiveMode(effectiveSettings(deleted,'new').advanced),'none')
})

test('预计接收排除网关、仅观察、撤权和无 TUN，离线策略仍计入',()=>{
  const input={defaults:{},routes:[subnet],overrides:{off:{advanced:{no_tun:true}}}}
  const nodes=[{id:'gateway'},{id:'off'},{id:'watch',observing:true},{id:'old',revoked:true},{id:'wait',online:false}]
  assert.deepEqual(recipients(nodes,input,subnet),[nodes[4]])
  assert.deepEqual(recipients(nodes,input,{...subnet,enabled:false}),[])
})

test('ET 通告同时检查上报新鲜度、网关当前 peer ID、回读版本及映射网段',()=>{
  const gateway={id:'gateway',online:true,state:'applied',revision:2,applied_revision:2}
  const source={id:'receiver',online:true,revision:1}
  const check=(peer,cidr,time=90,owner=gateway)=>advertisement(routeReports({nodes:[
    {id:source.id,online:true,revision:1,updated_at:time,stats:{routes:[{peer_id:peer,cidrs:[cidr]}]}},
    {id:owner.id,online:true,revision:2,updated_at:90,stats:{peer_id:7,routes:[]}},
  ]},100),owner,subnet)(source)
  assert.equal(check(7,subnet.mapped_cidr),'已通告')
  assert.equal(check(7,subnet.cidr),'未见通告')
  assert.equal(check(8,subnet.mapped_cidr),'未见通告')
  assert.equal(check(7,subnet.mapped_cidr,50),'暂无上报')
  assert.equal(check(7,subnet.mapped_cidr,90,{...gateway,revision:3}),'暂无上报')
})

test('关联项基于有效通告网段，排除任意地址、原网段和被设备覆盖的 VPN 默认范围',()=>{
  const input={
    services:[{target_ip:'10.90.1.5'},{target_ip:'192.168.1.5'}],
    firewall:{rules:[{sources:['*'],destinations:['nodeId']},{sources:['10.90.0.0/16'],destinations:['*']}]},
    vpn:[{id:'p',enabled:true}],
    vpn_networks:[{enabled:true,portal_ids:['p'],allowed_ips:['10.90.1.0/24'],clients:[
      {id:'inherits',portal_id:'p',enabled:true},
      {id:'override',portal_id:'p',enabled:true,allowed_ips:['192.168.1.1/32']},
    ]}],
  }
  const found=references(input,subnet)
  assert.deepEqual(found.services,[input.services[0]])
  assert.deepEqual(found.rules,[input.firewall.rules[1]])
  assert.deepEqual(found.devices.map(c=>c.id),['inherits'])
  assert.equal(found.networks.length,1)
})

function forwardingFixture(){
  const gateway={id:'gw',name:'Gateway',ip:'10.42.0.1',state:'applied'}
  const network={nodes:[gateway,{id:'b',name:'Peer',ip:'10.42.0.2'}],cidr:'10.42.0.0/24'}
  const route={id:'r',node_id:'gw',name:'Lab',cidr:'192.168.1.0/24',mapped_cidr:'100.64.5.0/24',enabled:true}
  const service={id:'s',node_id:'gw',name:'Web',bind_ip:gateway.ip,bind_port:8080,target_ip:'100.64.5.1',target_port:80,protocol:'tcp',enabled:true}
  const policy={defaults:{},overrides:{},routes:[route],services:[service],firewall:{rules:[]},
    vpn:[{id:'v',enabled:true,node_id:'b'}],vpn_networks:[{id:'pool',name:'Mobile',enabled:true,cidr:'10.88.0.0/24',portal_ids:['v'],
      clients:[{enabled:true,portal_id:'v',name:'Client',ip:'10.88.0.9'}]}]}
  return {network,policy,service,route,index:forwardingIndex(network,policy)}
}
test('搜索匹配实际与映射网段，服务只匹配通告范围，节点关联排除自动回程',()=>{
  const {index,route}=forwardingFixture()
  for(const ip of ['192.168.1.20','100.64.5.20'])assert.deepEqual(forwardingRows(index,'routes',ip).rows,[route])
  assert.equal(forwardingRows(index,'routes','10.88.0.9').systemRows.length,1)
  assert.equal(forwardingRows(index,'routes','',['r']).systemRows.length,0)
  assert.equal(index.targetInfo('192.168.1.20'),'')
  assert.equal(index.targetInfo('100.64.5.20'),'路由 · Lab 经 Gateway')
  assert.equal(index.targetInfo('10.88.0.9'),'VPN 设备 · Client')
  assert.match(entryChange(index,route,true).description,/关联 1 个服务/)
})
test('路由地址映射、VPN 冲突与监听节点 TUN 校验相互独立',()=>{
  const {index,route,service,policy,network}=forwardingFixture()
  assert.equal(entryDraft(index,route).mappingError,'')
  assert.match(entryDraft(index,{...route,mapped_cidr:'100.64.5.0/25'}).mappingError,/前缀/)
  assert.match(entryDraft(index,{...route,mapped_cidr:'10.88.0.0/24'}).mappingError,/重叠/)
  assert.equal(entryDraft(index,{...route,enabled:false,mapped_cidr:'10.88.0.0/24'}).mappingError,'')
  assert.match(entryDraft(index,{...service,bind_ip:'10.42.0.2'}).bindError,/自己的虚拟 IP/)
  assert.equal(entryDraft(index,service).error,'')
  const noTun=forwardingIndex(network,setAdvanced(policy,'gw',{no_tun:true}))
  assert.match(entryDraft(noTun,service).conflict,/TUN/)
  assert.equal(entryDraft(noTun,{...service,bind_ip:'127.0.0.1'}).conflict,'')
  assert.equal(entryChange(index,service,false).draft.services[0].enabled,false)
  assert.equal(policy.services[0].enabled,true)
})
test('出口使用统计区分首选和备用，跳过已撤销和仅观察节点',()=>{
  const {network,policy}=forwardingFixture()
  const [a,b]=network.nodes
  const c={id:'c',ip:'10.42.0.3'}
  network.nodes.push(c,{id:'d',revoked:true},{id:'e',observing:true})
  const {users}=exitUsage(network,setAdvanced(policy,undefined,{exit_nodes:[a.ip,b.ip]}))
  assert.deepEqual(users.get(a.ip),{first:[b,c],backup:[]})
  assert.deepEqual(users.get(b.ip),{first:[a],backup:[c]})
})

test('通告汇总区分实际观测、未见与未知，过期、离线和旧版上报不冒充故障',()=>{
  const g={id:'gateway',online:true,state:'applied',revision:3,applied_revision:3}
  const nodes=['seen','missing','stale','old','offline','absent'].map(id=>({id,revision:3,online:id!=='offline'}))
  const reports=routeReports({nodes:[g,...nodes.slice(0,-1)].map(({id})=>({
    id,revision:id==='old'?2:3,updated_at:id==='stale'?70:99,online:true,stats:{
      peer_id:id==='gateway'?7:42,
      routes:[{peer_id:7,cidrs:id==='missing'?[subnet.cidr]:[subnet.mapped_cidr]}],
    },
  }))},100)
  assert.deepEqual(routeSummary(nodes,advertisement(reports,g,subnet)),{seen:1,missing:1,unknown:4})
  for(const gateway of [undefined,{...g,revoked:true},{...g,observing:true},{...g,online:false},
    {...g,revision:4,applied_revision:4}]){
    assert.deepEqual(routeSummary(nodes,advertisement(reports,gateway,subnet)),{seen:0,missing:0,unknown:6})
  }
})

test('ET 单主机通告兼容裸 IPv4 和 /32，仍按映射后的完整前缀匹配',()=>{
  const gateway={id:'gateway',online:true,state:'applied',revision:2,applied_revision:2}
  const source={id:'receiver',online:true,revision:1}
  const host={...subnet,cidr:'192.168.1.5/32',mapped_cidr:'10.90.1.5/32'}
  const check=(cidr,route=host)=>advertisement(routeReports({nodes:[
    {...source,updated_at:90,stats:{routes:[{peer_id:7,cidrs:[cidr]}]}},
    {...gateway,updated_at:90,stats:{peer_id:7,routes:[]}},
  ]},100),gateway,route)(source)
  assert.equal(check('10.90.1.5'),'已通告')
  assert.equal(check('10.90.1.5/32'),'已通告')
  assert.equal(check('192.168.1.5'),'未见通告')
  assert.equal(check('10.90.1.0',subnet),'未见通告')
})
