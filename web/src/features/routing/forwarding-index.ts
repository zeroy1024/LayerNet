import type {Network} from '../../api/networks.ts'
import type {Policy,Route,Service} from '../../api/policy.ts'
import {addressNumber as ipv4} from '../../lib/network-fields.ts'
import {effectiveSettings} from '../../lib/engine/inheritance.ts'
import {activeBinding,vpnBindings,type Binding} from '../../lib/vpn.ts'
import {lookup} from '../../lib/policy/resources.ts'

export type Entry = Service | Route
export const protocols = {tcp:'TCP',udp:'UDP'}
export const loopback = '127.0.0.1'
export const wildcard = '0.0.0.0'

export function bindScope(ip:string, virtualIp?:string) {
  if (ip===wildcard) return '全部接口'
  if (ip.startsWith('127.')) return '仅本机'
  return ip===virtualIp ? '虚拟网络' : '指定 IPv4'
}

function subnet(cidr:string) {
  const [address, bits] = cidr.split('/')
  const base = ipv4(address)
  if (base === undefined || !/^(0|[1-9]|[12]\d|3[0-2])$/.test(bits)) return ()=>false
  const size = 2 ** (32 - Number(bits))
  const start = Math.floor(base / size) * size
  return (ip:number | undefined)=>ip !== undefined && ip >= start && ip < start + size
}

function describe(item: Entry) {
  return 'cidr' in item ? item.cidr+(item.mapped_cidr?' → '+item.mapped_cidr:'') :
    `${item.protocol.toUpperCase()} · ${item.bind_ip}:${item.bind_port} → ${item.target_ip}:${item.target_port}`
}

export function forwardingIndex(network:Network,policy:Policy) {
  const owners=new Map(network.nodes.map(n=>[n.id,n]))
  const routes = policy.routes.map(route=>({route, contains:subnet(route.mapped_cidr ?? route.cidr)}))
  const targets = policy.services.map(item=>({item, ip:ipv4(item.target_ip)}))
  const virtualRange = subnet(network.cidr)
  const allowsVirtual = (id:string)=>!effectiveSettings(policy,id).advanced?.no_tun
  function serviceConflict(item:Entry) {
    if (!('bind_ip' in item)) return ''
    const bind = item.bind_ip.trim()
    const virtual = virtualRange(ipv4(bind))
    if (virtual && !allowsVirtual(item.node_id)) return '绑定虚拟 IP 需要先启用监听节点的 TUN。'
    return ''
  }
  const vpnTargets = new Map<string,Binding>()
  for (const binding of vpnBindings(policy).filter(activeBinding)) {
    vpnTargets.set(binding.client.ip,binding)
  }

  // The same resolver powers the editor hint, list and read-only details.
  function serviceTarget(value:string) {
    const ip = ipv4(value)
    if (ip === undefined) return {label:'请输入完整的 IPv4 地址'}
    const node = network.nodes.find(n=>n.ip === value)
    if (node) return {node,label:'节点 · ' + node.name}
    const route = routes.find(r=>r.route.enabled && r.contains(ip))?.route
    if (route) return {route,label:`路由 · ${route.name} 经 ${lookup(network, route.node_id)}`}
    const vpn=vpnTargets.get(value)
    if (vpn) return {vpn,label:'VPN 设备 · ' + vpn.client.name}
    return {label:''}
  }

  const targetInfo=(value:string)=>serviceTarget(value).label

  function impact(next:Entry, remove = false) {
    if (!('cidr' in next)) return ''
    const before = policy.routes.find(r=>r.id === next.id)
    if (!before || (!remove && before.enabled === next.enabled && before.node_id === next.node_id &&
      before.cidr === next.cidr && before.mapped_cidr === next.mapped_cidr))
      return ''
    const oldRange = subnet(before.mapped_cidr ?? before.cidr)
    const newRange = subnet(next.mapped_cidr ?? next.cidr)
    const linked = targets.filter(t=>oldRange(t.ip) || (!remove && next.enabled && newRange(t.ip))).map(t=>t.item)
    if (!linked.length) return ''
    const names = linked.map(s=>s.name).join('、')
    const enabled = linked.filter(s=>s.enabled).length
    return `关联 ${linked.length} 个服务（${names}），其中 ${enabled} 个已启用。${enabled ? '变更可能影响已启用服务的访问。' : ''}转发目标保持不变。`
  }

  return {network,policy,owners,virtualRange,allowsVirtual,serviceConflict,targetInfo,serviceTarget,impact}
}

export type ForwardingIndex=ReturnType<typeof forwardingIndex>

export function forwardingRows(index:ForwardingIndex,kind:'routes'|'services',search:string,matches?:string[]) {
  const {policy,owners,targetInfo}=index
  const routing = kind === 'routes'
  const label = routing ? '路由' : '服务'
  const all: Entry[] = policy[kind]
  const scoped = all.filter(r=>!matches || matches.includes(r.id))
  const enabled = scoped.filter(item=>item.enabled)
  // Node-scoped links refer to that node's published routes only. VPN return
  // routes are derived from enabled address pools, never edited as proxies.
  const pools=routing && !matches ? policy.vpn_networks?.filter(v=>v.enabled) ?? [] : []
  const portals=new Map(policy.vpn.map(p=>[p.id,p]))
  const generated=pools.map(pool=>({
    pool,
    gateways:pool.portal_ids.flatMap(id=>{
      const portal=portals.get(id)
      return portal ? [{portal,node:owners.get(portal.node_id)}] : []
    }),
  }))
  const total=scoped.length+generated.length
  const pending = enabled.filter(item=>owners.get(item.node_id)?.state!=='applied').length
  const summary = [
    ...(generated.length ? ['手动配置 '+scoped.length,'系统生成 '+generated.length] : [
      '已启用 '+enabled.length,
      (routing?'网关节点 ':'监听节点 ')+new Set(enabled.map(item=>item.node_id)).size,
    ]),
    pending && pending+' 项待核对同步',
  ].filter(Boolean).join(' · ')
  const query = search.trim().toLowerCase()
  const queryIp = routing ? ipv4(query) : undefined
  const words=query.split(/\s+/)
  const systemRows=generated.filter(({pool,gateways})=>{
    if (!query) return true
    if (queryIp!==undefined) return subnet(pool.cidr)(queryIp) || gateways.some(g=>g.node?.ip===query)
    const text=[pool.name,pool.cidr,'VPN 回程路由 系统生成 已启用',
      ...gateways.flatMap(({portal,node})=>[portal.name,node?.name,node?.ip])].join(' ').toLowerCase()
    return words.every(word=>text.includes(word))
  })
  const rows = scoped.filter(item => {
    if (!query) return true
    const node = owners.get(item.node_id)
    if ('cidr' in item && queryIp !== undefined)
      return subnet(item.cidr)(queryIp) || (item.mapped_cidr && subnet(item.mapped_cidr)(queryIp)) || node?.ip===query
    const terms = [item.name, node?.name, node?.ip, describe(item), item.enabled?'启用':'停用',
      'cidr' in item ? '' : bindScope(item.bind_ip,node?.ip),
      'cidr' in item ? '' : targetInfo(item.target_ip)]
    const text = terms.join(' ').toLowerCase()
    return words.every(word=>text.includes(word))
  })
  const matched=rows.length+systemRows.length

  return {routing,label,total,summary,query,rows,systemRows,matched}
}
