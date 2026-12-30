import {alerting,role,fecLabel,fecCount,overhead,recoveryShare,qualityLabel,channelLoss,series} from '../src/lib/link-quality.ts'
import {freshSnapshot} from '../src/lib/runtime.ts'
import {directCounts,nodeRoles,nodeSummary} from '../src/lib/node-info.ts'
import {channelLabel,flowRate,millis,percent,routeLabel} from '../src/lib/link-format.ts'
import {rate} from '../src/lib/traffic.ts'
import {channelCounts,pair,peerName} from '../src/features/connections/readings.ts'
import assert from 'node:assert/strict'
import test from 'node:test'
import {channelSummary, targetRows, connectivity, indexTargets, linkReading, linkSnapshot} from '../src/lib/connectivity.ts'
import {linkIntensity, linkTraffic, packetInterval} from '../src/lib/link-traffic.ts'
import {branchLayout, branchesFor, coreLayout, labelPositions, linkCurve, previewLayout, topologyResources} from '../src/lib/topology-layout.ts'

const nodes=['a','b','c','d'].map((id,i)=>({id,ip:'10.0.0.'+(i+1),online:id!=='d'}))
const peer=(peer_id,latency_ms,protocol='udp',loss_rate=null)=>({peer_id,latency_ms,protocol,loss_rate})
const route=(peer_id,next_hop,latency_ms)=>({peer_id,next_hop,latency_ms,ip:'10.0.0.'+peer_id})
const reading=(peer_id,peers=[],routes=[])=>({
  id:nodes[peer_id-1].id,online:true,stats:{peer_id,peers,routes},
})
const summary=(...reports)=>connectivity(nodes,{nodes:reports})

test('拓扑与节点列表区分普通、子网、VPN 和双角色节点，不依赖可见分支和在线状态',()=>{
  const resources={subnets:{a:[],b:['10.1.0.0/24'],d:['10.2.0.0/24']},gateways:['c','d'],overrides:{}}
  const policy={
    routes:nodes.map(({id})=>({node_id:id,enabled:id==='b'||id==='d'})),
    vpn:nodes.map(({id})=>({node_id:id,enabled:id==='c'||id==='d'})),
    vpn_networks:[],
  }
  const expected=nodes.map(n=>nodeSummary(n,resources).role)
  assert.deepEqual(expected,['普通节点','子网网关','VPN 网关','子网及 VPN 网关'])
  assert.deepEqual([...nodeRoles(nodes,resources).values()],expected)
  assert.deepEqual([...nodeRoles(nodes,undefined,policy).values()],expected)
  assert.equal(nodeRoles(nodes,resources,{...policy,vpn:[]}).get('d'),'子网网关')
})

test('完整拓扑按配置挂载通告网段和共享 VPN，不从在线状态推断关联',()=>{
  const subnet={id:'lan',name:'LAN',enabled:true,node_id:'a',cidr:'192.168.1.0/24',mapped_cidr:'10.1.1.0/24'}
  const vpn={id:'work',name:'办公',enabled:true,cidr:'10.2.0.0/24',portal_ids:['d','a','a2','b','removed','other']}
  const items=topologyResources(nodes,{
    routes:[subnet,{...subnet,enabled:false},{...subnet,node_id:'other'}],
    vpn:['d','a','a2','b','other'].map(id=>({id,node_id:id==='a2'?'a':id,enabled:id!=='b'})),
    vpn_networks:[vpn,{...vpn,enabled:false},{...vpn,id:'free',portal_ids:['b']}],
  })
  assert.equal(items.length,3)
  assert.equal(items[0].cidr,subnet.mapped_cidr)
  assert.equal(items[0].actual,subnet.cidr)
  assert.deepEqual(items.map(r=>r.gateways),[['a'],['a','d'],[]])
  assert.deepEqual(branchesFor(items,true),[])
  assert.deepEqual(branchesFor(items,true,'d').map(b=>b.gateways),[['a','d']])
})

test('资源按画布宽度和网关聚合，组内保留每个网络的原始归属',()=>{
  const items=Array.from({length:4},(_,i)=>({id:String(i),kind:'subnet',gateways:['a']}))
  items.push({id:'shared',kind:'vpn',gateways:['a','b']},{id:'own',kind:'vpn',gateways:['a']})
  assert.equal(branchesFor(items,false).length,6)
  assert.deepEqual(branchesFor(items,false,undefined,true).map(b=>b.items.length),[4,1,1])
  const mobile=branchesFor(items,true,'a')
  assert.deepEqual(mobile.map(b=>b.items.length),[4,2])
  assert.deepEqual(mobile[1].gateways,['a','b'])
  assert.deepEqual(mobile[1].items[0].gateways,['a','b'])
  assert.deepEqual(mobile[1].items[1].gateways,['a'])
  assert.equal(branchesFor(items,true,'b').length,1)
})

test('概览拓扑为每个节点预留延迟和触控空间，窄屏不遮挡相邻节点或底部控件',()=>{
  for (let count=1;count<=8;count++) {
    for (const width of [296,327,440,533]) {
      const height=count>=6 ? 280 : 256
      const {positions,pointSize}=previewLayout(count,width,height)
      const w=pointSize.width, h=pointSize.height+20+8
      assert.equal(positions.length,count)
      for (const [i,{x,y}] of positions.entries()) {
        assert.ok(x>=0 && x+w<=width && y>=0 && y+h<=height)
        assert.ok(x>=44 || y+h<=height-44,'遮挡动画开关')
        assert.ok(x+w<=width-57 || y+h<=height-19,'遮挡署名')
        for (const other of positions.slice(i+1)) {
          assert.ok(Math.abs(x-other.x)>=w || Math.abs(y-other.y)>=h,'节点重叠 '+[count,width,i])
        }
      }
    }
  }
})

test('自动布局分离节点和资源，按网关位置排列分支，上报变化不移动节点',()=>{
  const owners=new Set(['a','b'])
  const core=coreLayout(nodes,owners,false)
  assert.deepEqual(coreLayout(nodes.map(n=>({...n,online:!n.online})),owners,false),core)
  const branches=branchesFor([
    {id:'b',kind:'subnet',gateways:['b']},{id:'a',kind:'subnet',gateways:['a']},
    {id:'shared',kind:'vpn',gateways:['a','b']},
  ],false)
  const leaves=branchLayout(core,branches,false)
  assert.deepEqual(leaves.map(b=>b.id),['subnet:a','vpn:shared','subnet:b'])
  assert.ok(leaves.every(b=>core.every(n=>n.position.y+n.height<b.position.y)))
  for (const compact of [true,false]) {
    for(let count=1;count<=16;count++) {
      const members=Array.from({length:count},(_,i)=>({id:String(i)}))
      const boxes=coreLayout(members,new Set(['0','1']),compact)
      assert.equal(boxes.length,count)
      for(const [i,a] of boxes.entries()) for(const b of boxes.slice(i+1)) {
        assert.ok(Math.abs(a.position.x-b.position.x)>=a.width ||
          Math.abs(a.position.y-b.position.y)>=a.height,'节点重叠 '+[compact,count,a.id,b.id])
      }
    }
  }
})

test('八节点三网关拓扑逐一聚焦，七条延迟都能在线上避让节点和其他读数',()=>{
  const members=Array.from('abcdefgh',id=>({id}))
  const core=coreLayout(members,new Set(['f','g','h']),false)
  const anchors=new Map(core.map(n=>[n.id,{x:n.position.x+n.width/2,y:n.position.y+24}]))
  for (const {id} of members) {
    const links=members.filter(n=>n.id!==id).map(n=>{
      const [source,target]=[id,n.id].sort()
      return {id:source+':'+target,source,target}
    })
    const positions=labelPositions(links,core,id)
    assert.equal(positions.size,7)
    assert.deepEqual(labelPositions([...links].reverse(),core,id),positions)
    const boxes=core.map(({position,width,height})=>({x:position.x+width/2,y:position.y+height/2,width,height}))
    for (const link of links) {
      const curve=linkCurve(link,anchors.get(link.source),anchors.get(link.target))
      const {x,y}=curve.point(positions.get(link.id))
      assert.ok(boxes.every(b=>Math.abs(x-b.x)>=b.width/2+40 || Math.abs(y-b.y)>=b.height/2+14),link.id)
      boxes.push({x,y,width:80,height:28})
    }
  }
})

test('节点重建后，旧对端 ID 不能凭相同 IP 关联到新实例，未上报时仍可按地址补位',()=>{
  const a=reading(1,[],[route(2,3,30)])
  const b=reading(2)
  const lookup=indexTargets(a.stats)
  assert.equal(lookup(nodes[1].ip).next,3)
  assert.equal(summary(a).relay,1)
  assert.equal(summary(a,b).relay,1)
  b.stats.peer_id=42
  assert.equal(summary(a,b).relay,0)
  assert.equal(lookup(nodes[1].ip,42).route,undefined)
})

test('矩阵按来源一次索引多通道和选路，通道存在时保留中继选路',()=>{
  const peers=[peer(2,4),peer(2,8,'tcp'),peer(2,0,'ring'),peer(3,7,'derp')]
  const routes=[route(2,3,17),route(3,3,25)]
  const lookup=indexTargets({peers,routes})
  assert.deepEqual(lookup(nodes[1].ip,2),{channels:peers.slice(0,2),route:routes[0],next:3})
  assert.deepEqual(lookup(nodes[2].ip,3),{channels:[],route:routes[1],next:undefined})
  assert.deepEqual(indexTargets(null)('',2),{channels:[],route:undefined,next:undefined})
})

test('DERP 的内部通道不计作直连，按各自上报的选路区分中继方式',()=>{
  const a=reading(1,[peer(2,0,'ring'),peer(3,0,'DERP')])
  a.stats.derp_overlay=true
  assert.equal(summary(a,reading(2),reading(3)).edges.length,0)
  a.stats.routes.push({...route(2,99,43),via_derp:true})
  const result=summary(a,reading(2,[],[route(1,3,90)]),reading(3))
  assert.equal(result.direct,0)
  assert.equal(result.relay,1)
  const [link]=result.edges
  assert.deepEqual(linkReading(link,'a'),{from:'a',latency:43,protocol:'derp',loss:null})
  assert.deepEqual(linkReading(link,'b'),{from:'b',latency:90,protocol:'',loss:null})
  assert.equal(linkTraffic(result.edges,100).rates.size,0)
  a.stats.peers.push(peer(2,5,'udp',.02))
  const [mixed]=summary(a,reading(2)).edges
  assert.equal(mixed.direct,true)
  assert.deepEqual(linkReading(mixed),{from:'a',latency:5,protocol:'udp',loss:.02})
  assert.equal(mixed.reports[0].route.via_derp,true)
})

test('矩阵按上报方向取最低有效延迟，丢包告警覆盖全部通道，重复协议只列一次',()=>{
  const channels=[peer(2,null,'udp'),peer(2,21,'tcp',.08),peer(2,3,'udp',0)]
  for (const items of [channels,channels.toReversed()]) {
    const [link]=summary(reading(1,items),reading(2,[peer(1,0)])).edges
    const result=channelSummary(link.reports[0].channels)
    assert.deepEqual(result,{minLatency:3,maxLoss:.08,protocols:['TCP','UDP']})
    assert.equal(result.minLatency,linkReading(link,'a').latency)
    assert.equal(channelSummary(link.reports[1].channels).minLatency,0)
  }
})

test('未测延迟不当作零，丢包为零与未测分开',()=>{
  assert.deepEqual(channelSummary([]),{minLatency:null,maxLoss:null,protocols:[]})
  const unavailable=[peer(2,null),peer(2,-2),peer(2,Infinity),peer(2,NaN)]
  assert.equal(channelSummary(unavailable).minLatency,null)
  assert.equal(channelSummary([...unavailable,peer(2,1,'tcp',0)]).maxLoss,0)
})

const channel=(id,tx,rx)=>({...peer(id,1),tx_bytes_per_sec:tx,rx_bytes_per_sec:rx})
const live=(id,at,...channels)=>({...reading(id,channels),updated_at:at})
const sample=(bytesPerSecond,at)=>({bytesPerSecond,at})

test('按方向合并直连通道，接收观测只在缺少发送观测时补位，超时清空',()=>{
  const a=live(1,100,channel(2,1000,60),channel(2,250,20),channel(2,null,null))
  const b=live(2,104,channel(1,0,1230))
  for(const edges of [summary(a,b).edges,summary(b,a).edges]){
    const current=linkTraffic(edges,110)
    assert.deepEqual(current.rates.get('a:b'),{forward:sample(1250,100),reverse:sample(0,104)})
    assert.equal(current.expires,115)
    assert.deepEqual(linkTraffic(edges,115).rates.get('a:b'),{forward:sample(1230,104),reverse:sample(0,104)})
    assert.equal(linkTraffic(edges,119).rates.size,0)
  }
  assert.deepEqual(linkTraffic(summary(a,reading(2)).edges,110).rates.get('a:b'),{forward:sample(1250,100),reverse:sample(80,100)})
})

test('保留空闲通道的零速率，忽略无效数据，空闲和未测不发光点',()=>{
  const idle=summary(live(1,100,channel(2,0,0)),live(2,100,channel(3,null,null)),live(3,100)).edges
  assert.equal(linkTraffic(idle,101).rates.size,1)
  assert.equal(linkTraffic(idle,101).rates.get('a:b').forward.bytesPerSecond,0)
  assert.equal(linkTraffic(summary(live(1,100,channel(2,NaN,-1)),live(2,100)).edges,101).rates.size,0)
  for (const value of [0,NaN,Infinity,-1,null]) assert.equal(packetInterval(value),0)
})

test('速率越高发射越密集，经过原 512 B/s 分界时亮度和间距均连续',()=>{
  const level=(tx,rx=0)=>linkIntensity({forward:sample(tx,100),reverse:sample(rx,100)})
  assert.equal(linkIntensity(undefined),0)
  assert.equal(level(0),0)
  assert.equal(level(512),level(200,312))
  assert.ok(level(513)>level(511) && level(513)-level(511)<.002)
  assert.ok(level(1e9)<=1)
  assert.ok(packetInterval(511)>packetInterval(513) && packetInterval(511)-packetInterval(513)<20)
  assert.ok(packetInterval(20)>packetInterval(512) && packetInterval(512)>packetInterval(8192))
  assert.ok(packetInterval(1e9)>=1000)
})

test('双向多通道按节点对汇总，显示聚焦端同一通道读数，不用最高丢包自行推断告警',()=>{
  const a=reading(1,[peer(2,null),peer(2,12,'tcp',.05),peer(2,4,'udp',0)],[route(2,3,8)])
  const b=reading(2,[peer(1,0,'tcp',.01)],[route(1,1,3)])
  for (const result of [summary(a,b),summary(b,a)]) {
    assert.equal(result.direct,1)
    assert.equal(result.relay,0)
    const [link]=result.edges
    assert.equal(link.id,'a:b')
    assert.equal(link.reports.length,2)
    assert.equal(link.reports.find(r=>r.from==='a').route.next_hop,3)
    assert.equal(link.loss,.05)
    assert.deepEqual(result.degraded,[])
    assert.equal(link.state,'unknown')
    assert.deepEqual(linkReading(link),{from:'a',latency:4,protocol:'udp',loss:0})
    assert.deepEqual(linkReading(link,'b'),{from:'b',latency:0,protocol:'tcp',loss:.01})
  }
})

test('单侧直连不能混入另一侧的中继指标，未测值不显示为零',()=>{
  const [link]=summary(reading(1,[],[route(2,3,20)]),reading(2,[peer(1,null)])).edges
  assert.equal(link.direct,true)
  assert.deepEqual(linkReading(link,'a'),{from:'b',latency:null,protocol:'udp',loss:null})
})

test('只从中继选路读取路径延迟，忽略自身、外部节点、离线节点及未经证实的直连',()=>{
  const result=summary(
    reading(1,[peer(1,1),peer(4,1),peer(9,1)],[route(2,3,11),route(3,3,5)]),
    reading(2,[],[route(1,3,17),route(2,3,1),route(4,3,1)]),reading(3),reading(4),
  )
  assert.equal(result.direct,0)
  assert.equal(result.relay,1)
  assert.equal(result.offline,3)
  assert.equal(result.unknown,2)
  const [link]=result.edges
  assert.deepEqual(linkReading(link,'a'),{from:'a',latency:11,protocol:'',loss:null})
  assert.deepEqual(linkReading(link,'b'),{from:'b',latency:17,protocol:'',loss:null})
})

test('拓扑、矩阵和路径共用读数格式，保留缺测、零值与方向',()=>{
  assert.equal(millis(null),'—')
  assert.equal(millis(0),'0 ms')
  assert.equal(percent(0),'0%')
  assert.equal(percent(null),'—')
  const traffic={forward:{bytesPerSecond:1000},reverse:null}
  assert.equal(flowRate({source:'a'},traffic,'a'),rate(8000))
  assert.equal(flowRate({source:'a'},traffic,'b'),rate(null))
  const forward={...peer(2,1),hole_punched:true}
  const reverse={...peer(1,2),hole_punched:false}
  const readings=new Map([['a',reading(1,[forward])],['b',reading(2,[reverse])]])
  assert.equal(pair(nodes[0],nodes[1],readings).channels[0],forward)
  assert.equal(pair(nodes[1],nodes[0],readings).channels[0],reverse)
  assert.equal(channelLabel(forward),'UDP · 打洞直连')
  assert.equal(channelCounts([forward,reverse,peer(3,null)]),'打洞 1 · 普通 1 · 方式未知 1')
  assert.equal(peerName({nodes},readings,42),'Peer 42')
})

test('概览只生成可见节点对，在线总数和对端 ID 归属仍使用全网数据',()=>{
  const shown=new Set(['a','b'])
  const first=reading(1,[peer(3,6)],[{...route(3,4,42),ip:nodes[1].ip}])
  const stats={nodes:[first,reading(3,[peer(1,4)])]}
  assert.equal(linkSnapshot(nodes,stats,shown).online,3)
  // The route names an off-screen peer. Its old address now belongs to B.
  assert.deepEqual(linkSnapshot(nodes,stats,shown).edges,[])
  first.stats.routes.push({...route(99,3,12),ip:nodes[1].ip})
  const full=connectivity(nodes,stats)
  const subset=linkSnapshot(nodes,stats,shown)
  assert.equal(subset.edges.length,1)
  assert.deepEqual(subset.edges,full.edges.filter(e=>shown.has(e.source)&&shown.has(e.target)))
  assert.ok(full.edges.length>subset.edges.length)
})

test('选路依据下一跳，直连证据与中继路径分开统计',()=>{
  assert.equal(routeLabel(undefined,2),'未上报选路')
  assert.equal(routeLabel(route(2,2,7),0),'单跳')
  assert.equal(routeLabel(route(2,2,7),1),'直连')
  assert.equal(routeLabel(route(2,3,45),2),'经中继')
  assert.equal(routeLabel({...route(2,3,45),via_derp:true},2),'DERP 中继')
  const first=reading(1,[peer(2,4,'ring'),peer(2,5,'DERP')])
  const second=reading(2,[])
  const measured={nodes:[first,second]}
  assert.deepEqual([...directCounts(nodes,measured)],[['a',0],['b',0]])
  first.stats.peers.push(peer(2,7,'udp'))
  assert.deepEqual([...directCounts(nodes,measured)],[['a',1],['b',1]])
  assert.equal(directCounts(nodes,{nodes:[first]}).has('a'),false)
})

test('单一来源链路按直连指标排序，保留零值和独立选路并排除自身与无效测量',()=>{
  const named=nodes.map(n=>({...n,name:'Node-'+n.id}))
  const readings=new Map([
    ['a',reading(1,[peer(2,0,'tcp',.02),{...peer(3,15,'udp',.05),loss_band:'mild'},peer(3,1,'tcp',0),
      peer(4,-1,'udp',2),peer(4,4,'derp',.9)],[route(3,2,32),route(4,4,1)])],
    ['b',reading(2,[peer(1,10,'tcp',.8)])],
    ['c',reading(3)],
  ])
  const view=(query='',order='nodes',lossOnly=false)=>targetRows(named,readings,'a',query,order,lossOnly)
  const order=key=>view('',key).map(r=>r.target.id)
  assert.deepEqual(order('nodes'),['b','c','d'])
  assert.deepEqual(order('minLatency'),['c','b','d'])
  assert.deepEqual(order('maxLoss'),['c','b','d'])
  assert.deepEqual(view('NODE-c'),view('10.0.0.3'))
  assert.deepEqual(view('','maxLoss',true).map(r=>r.target.id),['c'])
  const [zero,mixed,unknown]=view()
  assert.equal(zero.minLatency,0)
  assert.equal(zero.degraded,false)
  assert.equal(mixed.minLatency,1)
  assert.equal(mixed.maxLoss,.05)
  assert.equal(routeLabel(mixed.route,mixed.count),'经中继')
  assert.equal(unknown.maxLoss,null)
  assert.equal(unknown.minLatency,null)
  assert.deepEqual(unknown.protocols,['UDP'])
  readings.delete('a')
  assert.deepEqual(view('','nodes',true),[])
  assert.equal(view()[0].minLatency,null)
})

test('同一方向的默认、活跃、最差通道独立，只有服务端确认异常才告警',()=>{
  const idle={...peer(2,8,'udp',.25),active:false,is_default:false,loss_band:'extreme'}
  const active={...peer(2,65,'tcp',0),active:true,is_default:false}
  const primary={...peer(2,42,'udp',.07),active:false,is_default:true}
  const peers=[idle,active,primary]
  const a=reading(1,peers), b=reading(2,[peer(1,1,'tcp',0)])
  a.quality={b:{state:'partial',pair_state:'partial',reason:'alternate'}}
  const current=summary(a,b)
  assert.equal(current.partial.length,1)
  assert.equal(current.degraded.length,0)
  assert.deepEqual(linkReading(current.edges[0],'a'),{from:'a',protocol:'udp',latency:42,loss:.07})
  assert.equal(channelLoss(peers,'默认'),.07)
  assert.equal(channelLoss(peers,'活跃'),0)
  assert.equal(channelLoss(peers,'最差'),.25)
  assert.equal(channelLoss([idle],'默认'),null)
  assert.equal(role(primary),'默认 · 低流量')
  assert.equal(qualityLabel({...a.quality.b,recovering:true}),'恢复观察')
  assert.equal(alerting('critical'),true)
  assert.equal(alerting('partial'),false)
  a.quality.b={state:'degraded',pair_state:'degraded',reason:'default'}
  assert.equal(summary(a,b).degraded.length,1)
  Object.assign(a,{updated_at:55,revision:1})
  Object.assign(b,{updated_at:21,revision:1})
  const data=freshSnapshot({nodes:nodes.slice(0,2).map(n=>({...n,revision:1}))},{nodes:[a,b]},60)
  assert.deepEqual(data.snapshot.nodes[0].quality,{})
  assert.equal(data.snapshot.nodes[1].stats,null)
})

test('FEC 区分未上报、未启用和已激活，冗余开销不截断至 100%',()=>{
  const udp=peer(2,18)
  assert.equal(fecLabel(udp),'未知')
  assert.equal(fecCount([udp]),'—')
  const off={...udp,fec:{active:false,supported:true}}
  const on={...udp,fec:{active:true,supported:true}}
  assert.equal(fecLabel(off),'未激活')
  assert.equal(fecLabel(on),'已激活')
  assert.equal(fecCount([off,on,peer(2,0,'tcp')]),'1 / 2')
  assert.equal(fecCount([off,on,udp]),'1 / 3 · 1 未知')
  assert.equal(overhead({tx_source_bytes:0,tx_repair_bytes:1}),'—')
  assert.equal(overhead({tx_source_bytes:100,tx_repair_bytes:136}),'136%')
  assert.equal(recoveryShare({recovered:0,rx_sources:0}),'—')
  assert.equal(recoveryShare({recovered:2,rx_sources:8}),'20%')
})

test('按协议读取观测趋势，空窗、计数周期变化和 FEC 缺测不补零',()=>{
  const points=[{at:5,protocols:{UDP:{loss:0,fec:{recovered:0}}}},
    {at:35,protocols:{UDP:{loss:.09}}},{at:40,protocols:{TCP:{loss:.01}}},
    {at:45,gap:true,protocols:{UDP:{loss:.02,fec:{recovered:3}}}}]
  assert.deepEqual(series(points,5,'UDP','loss').map(x=>x.value),[0,null,.09,null,null,.02])
  assert.deepEqual(series(points,5,'UDP','recovered').map(x=>x.value),[0,null,null,null,null,3])
})
