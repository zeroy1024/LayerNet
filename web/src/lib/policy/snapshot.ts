import type {Snapshot} from '../../api/history.ts'
import type {Policy,Settings} from '../../api/policy.ts'
import {advancedName,advancedText,options} from '../engine/index.ts'
import {objectIdOf,transport} from '../firewall.ts'
import {vpnBindings} from '../vpn.ts'
import {ownerName,peerRows} from './peers.ts'

export const time=(v:number)=>new Date(v*1000).toLocaleString('zh-CN',{hour12:false})

export function snapshotLines(s:Snapshot){
  const rows=new Map<string,{label:string;detail:string}>()
  const add=(key:string,label:string,detail:string)=>rows.set(key,{label,detail})
  const names=new Map(s.nodes.map(n=>[n.id,n.name]))
  for (const vpn of s.policy.vpn_networks??[]) names.set(vpn.id,vpn.name+' · '+vpn.cidr)
  for (const {client,network} of vpnBindings(s.policy)) names.set(client.id,network.name+' · '+client.name)
  const node=(key:string)=>names.get(key) || (key==='*'?'所有地址':key)
  const flags=(obj:Partial<Settings>)=>options.filter(({id})=>obj[id]!==undefined)
    .map(({id,name})=>name+' '+(obj[id]?'开':'关')).join(' · ')
  const routeNames=new Map(s.policy.routes.map(r=>[r.id,r.name+' · '+(r.mapped_cidr??r.cidr)]))
  const advanced=(scope:string,label:string,obj:Partial<Settings>)=>{
    for(const [key,value] of Object.entries(obj.advanced??{})){
      add('advanced:'+scope+':'+key,label+' · '+advancedName(key),advancedText(key,
        (key==='route_ids'||key==='excluded_route_ids') && Array.isArray(value)?value.map(id=>routeNames.get(id)??'路由已移除'):value))
    }
  }
  add('name','网络名称',s.name)
  add('cidr','地址范围',s.cidr)
  add('default','默认 MTU',s.mtu+' B')
  add('settings','节点默认配置',flags(s.policy.defaults))
  advanced('network','网络默认',s.policy.defaults)
  const intent=s.policy.network_options
  if(intent?.derp) {
    add('derp','DERP 中继',intent.derp.enabled?'开启':'关闭')
    for(const entry of intent.derp.endpoints){
      add('derp:'+entry.url,'DERP · '+entry.url,[entry.region,entry.enabled?'启用':'停用'].filter(Boolean).join(' · '))
    }
  }
  for(const [id,grant] of Object.entries(intent?.credentials??{})){
    add('grant:'+id,'节点凭证 · '+node(id),[
      '到期 '+time(grant.expiry_unix),grant.allow_relay?'允许中继':'禁止中继',grant.reusable?'可复用':'不可复用',
    ].join(' · '))
  }
  const dns=intent?.dns
  if(dns?.domain)add('dns:domain','DNS 域名',dns.domain)
  for(const zone of dns?.zones??[]){
    add('dns:zone:'+zone.origin,'DNS 区域 · '+zone.origin,zone.ttl===undefined?'默认 TTL':'TTL '+zone.ttl+' 秒')
    const positions=new Map<string,number>()
    for(const record of zone.records){
      // One name and record type may have multiple values. Keep changes to
      // unrelated records out of the diff when a new name is inserted.
      const key=JSON.stringify([zone.origin,record.name,record.kind])
      const index=(positions.get(key)??0)+1
      positions.set(key,index)
      add('dns:record:'+key+':'+index,'DNS 记录 · '+zone.origin+' · '+record.name+' '+record.kind+(index>1?' #'+index:''),
        record.value+' · '+(record.ttl===undefined?'继承 TTL':'TTL '+record.ttl+' 秒'))
    }
  }
  const pool=s.policy.ipv4_pool
  add('pool','节点地址分配',pool?(pool.automatic?'自动 · ':'手动 · 保留 ')+pool.start+' – '+pool.end:'全网段自动分配')
  add('listener','组网端口',String(s.policy.listen_port??11010))
  peerRows(s.policy).forEach(({url,owner},i)=>add('peer:'+url,'手动对端（Peers） · '+url,
    (i+1)+' · '+ownerName(owner,s.nodes)+(owner?'（不向自身下发）':'（全部节点）')))
  for(const [url,key] of Object.entries(intent?.peer_keys??{}))add('key:'+url,'对端公钥 · '+url,key)
  for(const n of s.nodes){
    const overrides=s.policy.overrides[n.id]??{}
    add(n.id,'节点 · '+n.name,[n.name,n.ip,n.mtu_override===null?'继承 MTU':n.mtu_override+' B',flags(overrides)].filter(Boolean).join(' · '))
    advanced(n.id,n.name,overrides)
  }
  const on=(v:boolean)=>v?'启用':'停用'
  for(const r of s.policy.routes)add(r.id,'路由 · '+r.name,[r.name,node(r.node_id),routeRange(r),on(r.enabled)].join(' · '))
  for(const r of s.policy.services)add(r.id,'服务 · '+r.name,[r.name,node(r.node_id),r.protocol,r.bind_ip+':'+r.bind_port+' → '+r.target_ip+':'+r.target_port,on(r.enabled)].join(' · '))
  add('fallback','防火墙默认策略',s.policy.firewall.default_action==='allow'?'允许':'拒绝')
  const objectNames = new Map((s.policy.firewall.objects ?? []).map(o=>[o.id, o.name]))
  const formatEndpoint = (v:string) => {
    const id = objectIdOf(v)
    return id ? '对象「'+(objectNames.get(id) ?? id)+'」' : v==='*' ? '任意' : v
  }
  for (const obj of s.policy.firewall.objects ?? []) {
    const parts = [...(obj.entries ?? []), ...(obj.children ?? []).map(id=>'对象「'+(objectNames.get(id) ?? id)+'」')]
    add(obj.id,'地址对象 · '+obj.name, [obj.name, parts.join('、')].filter(Boolean).join(' · '))
  }
  s.policy.firewall.rules.forEach((r,i)=>add(r.id,'防火墙 · '+r.name, [i+1,r.name,r.sources.map(formatEndpoint).join('、')+' → '+r.destinations.map(formatEndpoint).join('、'),transport(r),r.action==='allow'?'允许':'拒绝',on(r.enabled)].join(' · ')))
  for(const v of s.policy.vpn){
    add(v.id,'VPN · '+v.name,[v.name,node(v.node_id),'UDP '+v.listen_port,v.endpoint??'入口地址未指定',on(v.enabled)].join(' · '))
  }
  const portals=new Map(s.policy.vpn.map(p=>[p.id,p.name+'（'+node(p.node_id)+'）']))
  const portal=(id:string)=>portals.get(id)??id
  for(const v of s.policy.vpn_networks??[]){
    add(v.id,'VPN 网络 · '+v.name,[v.name,v.cidr,v.portal_ids.map(portal).join('、')||'未关联入口',
      v.allowed_ips?.join(', ')||'自动路由',on(v.enabled)].join(' · '))
    for(const c of v.clients)add(c.id,'VPN 设备 · '+c.name,[c.name,v.name,c.ip,portal(c.portal_id),
      c.allowed_ips?.join(', ')||'继承网络路由',on(c.enabled)].join(' · '))
  }
  return rows
}

export function routeRange(route:Policy['routes'][number]){
  return route.mapped_cidr ? route.cidr+' → '+route.mapped_cidr : route.cidr
}
