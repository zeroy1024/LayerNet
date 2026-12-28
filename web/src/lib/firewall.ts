import type { Network } from '../api'
import type { Policy, Rule, Service } from '../policy'
import { addressNumber, routeCidrError } from './network-fields.ts'
import { activeBinding, vpnBindings } from './vpn.ts'

export function parseAddresses(text:string) {
  return [...new Set(text.split(/[,，\s]+/).filter(Boolean))]
}

export function addressListError(values:string[]) {
  if (!values.length) return '请输入地址，任意地址请填 *。'
  if (values.length>128) return '最多可填写 128 个地址或网段。'
  if (values.includes('*')) return values.length===1 ? '' : '任意地址 * 必须单独使用。'
  for (const value of values) {
    if (addressNumber(value)!==undefined) continue
    if (!value.includes('/')) return '请填写 IPv4、CIDR 或 *。'
    const error=routeCidrError(value)
    if (error) return error
  }
  return ''
}

export function portsError(value:string) {
  if (!value) return ''
  if (value.length>512) return '端口列表不能超过 512 个字符。'
  for (const part of value.split(',')) {
    const match=part.match(/^\s*(\d+)\s*(?:-\s*(\d+)\s*)?$/)
    if (!match || +match[1]<1 || +(match[2]??match[1])>65535 || +match[1]>+(match[2]??match[1]))
      return '端口须为 1 至 65535，范围起点不能大于终点。'
  }
  return ''
}

export function transport(rule:Rule) {
  if (rule.protocol==='any') return '任意协议'
  if (rule.protocol==='icmp') return 'ICMP'
  return rule.protocol.toUpperCase()+' · 源端口 '+(rule.source_ports || '任意')+' · 目标端口 '+(rule.ports || '任意')
}

// Only called with validated selectors or the current view's host address.
// DHCP nodes without a verified lease have no address for matching.
export function block(value:string) {
  const [ip,prefix='32']=value.split('/')
  const start=addressNumber(ip)
  return start===undefined ? null : {start,end:start+2**(32-Number(prefix))-1}
}

// Candidate selection only. The server decides the first match for a source.
function matchesDestination(rule:Rule,protocol:Service['protocol'],address:string,port:number) {
  const ip=addressNumber(address)
  return ip!==undefined && rule.enabled && (rule.protocol==='any' || rule.protocol===protocol) &&
    rule.destinations.some(value=>{
      if (value==='*') return true
      const range=block(value)
      return range && range.start<=ip && ip<=range.end
    }) && (!rule.ports || rule.ports.split(',').some(part=>{
      const [start,end=start]=part.split('-').map(Number)
      return start<=port && port<=end
    }))
}

export function entranceRules(rules:Rule[],service:Service,virtualIp:string) {
  if (!service.bind_port || ![virtualIp,'0.0.0.0'].includes(service.bind_ip.trim())) return []
  return rules.filter(rule=>matchesDestination(rule,service.protocol,virtualIp,service.bind_port))
}

export function uncoveredEntrances(rule:Rule,services:Service[],network:Network) {
  if (rule.action!=='deny' || !rule.enabled) return []
  return services.filter(s=>{
    if (!s.enabled || !matchesDestination(rule,s.protocol,s.target_ip,s.target_port)) return false
    const node=network.nodes.find(n=>n.id===s.node_id)
    return network.client_dhcp || !node || !entranceRules([rule],s,node.reserved_ip ?? node.ip).length
  })
}

// Hints describe the current network only. The policy keeps the exact addresses.
export function addressLookup(network:Network,policy:Policy) {
  const names=new Map(network.nodes.map(n=>[n.id,n.name]))
  const hosts=new Map<number,string>()
  for (const node of network.nodes) {
    const ip=addressNumber(node.ip)
    if (ip!==undefined) hosts.set(ip,node.name)
  }
  // A pool can have multiple gateways. Only its assigned devices have a
  // specific gateway, so keep their host labels separate from the pool CIDR.
  const devices=new Map<number,string>()
  for (const binding of vpnBindings(policy)) {
    const {client,portal,network:pool}=binding
    const ip=addressNumber(client.ip)
    if (ip===undefined) continue
    const status=activeBinding(binding)?'':'（已停用）'
    if (pool) devices.set(ip,pool.name+' · '+client.name+' · 经 '+names.get(portal.node_id)+status)
    else hosts.set(ip,'VPN · '+client.name+status)
  }
  const pools=(policy.vpn_networks??[]).map(pool=>({
    range:block(pool.cidr),label:'VPN 网络 · '+pool.name+(!pool.enabled?'（已停用）':''),
  }))
  const routes=policy.routes.map(route=>({
    range:block(route.mapped_cidr??route.cidr),
    label:route.name+' · 经 '+names.get(route.node_id)+(!route.enabled?'（已停用）':''),
  }))
  return (value:string)=>{
    if (value==='*' || value==='0.0.0.0/0') return ''
    const target=block(value)
    if (!target) return ''
    const {start,end}=target
    const matches:string[]=[]
    const device=start===end && devices.get(start)
    if (device) return device
    if (start===end) {
      const name=hosts.get(start)
      if (name) matches.push(name)
    } else {
      for (const [ip,name] of hosts) if (start<=ip && ip<=end) matches.push(name)
    }
    for (const {range,label} of pools)
      if (range && range.start<=end && start<=range.end) matches.push(label)
    for (const {range,label} of routes)
      if (range && range.start<=end && start<=range.end) matches.push(label)
    return matches.length>2 ? matches.slice(0,2).join('、')+' 等 '+matches.length+' 项' : matches.join('、')
  }
}
