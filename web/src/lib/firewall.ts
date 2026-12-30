import type { Network } from '../api'
import type { AddressObject, Policy, Protocol, Rule, Service } from '../policy'
import { addressNumber, routeCidrError } from './network-fields.ts'
import { effectiveSettings } from './engine/inheritance.ts'
import { activeBinding, vpnBindings } from './vpn.ts'

export const OBJECT_PREFIX = 'object:'
export const MAX_OBJECTS = 256
export const MAX_OBJECT_ENTRIES = 128
export const MAX_OBJECT_CHILDREN = 64
export const MAX_OBJECT_DEPTH = 5
export const MAX_EXPANDED_CIDRS = 256
export const PROTOCOL_ORDER: Protocol[] = ['tcp', 'udp', 'icmp', 'any']
export const PROTOCOL_LABELS: Record<Protocol, string> = {
  any: '任意',
  tcp: 'TCP',
  udp: 'UDP',
  icmp: 'ICMP',
}

export type Interval = { start: number; end: number }
export type ResolvedObject = { intervals: Interval[]; cidrs: string[]; depth: number }

export function objectRef(id: string) {
  return OBJECT_PREFIX + id
}

export function objectIdOf(value: string) {
  return value.startsWith(OBJECT_PREFIX) ? value.slice(OBJECT_PREFIX.length) : null
}

export function parseAddresses(text: string) {
  const normalized = text.replace(/(\d+(?:\.\d+){3})\s*-\s*(\d+(?:\.\d+){3})/g, '$1-$2')
  return [...new Set(normalized.split(/[,，\s]+/).filter(Boolean))]
}

export function parseRange(value: string): Interval | null {
  const idx = value.indexOf('-')
  if (idx < 0 || value.indexOf('-', idx + 1) >= 0) return null
  const start = addressNumber(value.slice(0, idx))
  const end = addressNumber(value.slice(idx + 1))
  if (start === undefined || end === undefined || start > end) return null
  return { start, end }
}

// Parses a single IPv4 host, canonical IPv4 CIDR, or IPv4 start-end range.
export function block(value: string): Interval | null {
  if (value.includes('-')) return parseRange(value)
  if (value.includes('/')) {
    if (routeCidrError(value)) return null
    const [ip, prefix] = value.split('/')
    const start = addressNumber(ip)
    return start === undefined ? null : { start, end: start + 2 ** (32 - Number(prefix)) - 1 }
  }
  const start = addressNumber(value)
  return start === undefined ? null : { start, end: start }
}

export function entryError(value: string) {
  if (!value) return '请输入有效的 IPv4、IP 范围或网段。'
  if (value === '*') return '地址对象不能包含任意地址 *。'
  if (objectIdOf(value) !== null) return '嵌套子对象请在下方子对象列表中选择。'
  if (value.includes('-')) {
    const idx = value.indexOf('-')
    if (value.indexOf('-', idx + 1) >= 0) return 'IP 范围格式无效，应为 起始IP-结束IP。'
    const start = addressNumber(value.slice(0, idx))
    const end = addressNumber(value.slice(idx + 1))
    if (start === undefined || end === undefined) return 'IP 范围须填写有效的起止 IPv4 地址。'
    if (start > end) return 'IP 范围起点不能大于终点。'
    return ''
  }
  if (addressNumber(value) !== undefined) return ''
  if (!value.includes('/')) return '请填写 IPv4、IP 范围或 CIDR。'
  return routeCidrError(value)
}

export function mergeIntervals(raw: Interval[]): Interval[] {
  if (!raw.length) return []
  const sorted = [...raw].sort((a, b) => a.start - b.start || a.end - b.end)
  const merged: Interval[] = [{ ...sorted[0] }]
  for (let i = 1; i < sorted.length; i++) {
    const cur = sorted[i]
    const last = merged[merged.length - 1]
    if (cur.start <= last.end + 1) {
      if (cur.end > last.end) last.end = cur.end
    } else {
      merged.push({ ...cur })
    }
  }
  return merged
}

export function intervalsToCidrs(intervals: Interval[]): string[] | null {
  const cidrs: string[] = []
  for (const { start, end } of intervals) {
    let cur = BigInt(start)
    const last = BigInt(end)
    while (cur <= last) {
      let align = 32
      if (cur !== 0n) {
        align = 0
        let t = cur
        while ((t & 1n) === 0n && align < 32) {
          align++
          t >>= 1n
        }
      }
      const rem = last - cur + 1n
      let span = 0
      while ((1n << BigInt(span + 1)) <= rem && span < 32) span++
      const hostBits = Math.min(align, span)
      const prefix = 32 - hostBits
      const n = Number(cur)
      const ip = [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join('.')
      cidrs.push(ip + '/' + prefix)
      if (cidrs.length > MAX_EXPANDED_CIDRS) return null
      cur += 1n << BigInt(hostBits)
    }
  }
  return cidrs
}

export function resolveObjects(objects: AddressObject[] = []): {
  map: Map<string, ResolvedObject>
  error: string
} {
  const map = new Map<string, ResolvedObject>()
  if (objects.length > MAX_OBJECTS) return { map, error: '地址对象最多 256 个。' }
  const byId = new Map<string, AddressObject>()
  const names = new Set<string>()
  for (const obj of objects) {
    if (!obj.id || byId.has(obj.id)) return { map, error: '地址对象 ID 无效或重复。' }
    const key = obj.name.trim().toLowerCase()
    if (!key) return { map, error: '请填写地址对象名称。' }
    if (names.has(key)) return { map, error: '地址对象名称不能重复。' }
    names.add(key)
    byId.set(obj.id, obj)
  }
  const visiting = new Set<string>()
  const visit = (id: string): { result?: ResolvedObject; error: string } => {
    const cached = map.get(id)
    if (cached) return { result: cached, error: '' }
    if (visiting.has(id)) return { error: '地址对象存在循环嵌套。' }
    const obj = byId.get(id)
    if (!obj) return { error: '地址对象引用了不存在的子对象。' }
    const entries = obj.entries ?? []
    const children = obj.children ?? []
    if (entries.length > MAX_OBJECT_ENTRIES) return { error: '单个地址对象最多 128 个地址条目。' }
    if (children.length > MAX_OBJECT_CHILDREN) return { error: '单个地址对象最多嵌套 64 个子对象。' }
    if (!entries.length && !children.length) return { error: '地址对象至少需要一个地址条目或子对象。' }
    visiting.add(id)
    const intervals: Interval[] = []
    for (const entry of entries) {
      const err = entryError(entry)
      if (err) return { error: err }
      const iv = block(entry)
      if (!iv) return { error: '请填写 IPv4、IP 范围或 CIDR。' }
      intervals.push(iv)
    }
    const seen = new Set<string>()
    let depth = 0
    for (const childId of children) {
      if (childId === id) return { error: '地址对象不能嵌套自身。' }
      if (seen.has(childId)) return { error: '同一地址对象不能重复嵌套相同的子对象。' }
      seen.add(childId)
      const sub = visit(childId)
      if (sub.error || !sub.result) return { error: sub.error || '地址对象无效。' }
      if (sub.result.depth + 1 > MAX_OBJECT_DEPTH) return { error: '地址对象嵌套不能超过 5 层。' }
      if (sub.result.depth + 1 > depth) depth = sub.result.depth + 1
      intervals.push(...sub.result.intervals)
    }
    visiting.delete(id)
    const merged = mergeIntervals(intervals)
    if (!merged.length) return { error: '地址对象展开后不能为空。' }
    const cidrs = intervalsToCidrs(merged)
    if (!cidrs) return { error: '展开后的地址网段数超过 256 项，请合并或减少范围。' }
    const result = { intervals: merged, cidrs, depth }
    map.set(id, result)
    return { result, error: '' }
  }
  for (const obj of objects) {
    const { error } = visit(obj.id)
    if (error) return { map, error }
  }
  return { map, error: '' }
}

export function wouldCycle(objects: AddressObject[], sourceId: string, candidateChildId: string) {
  if (sourceId === candidateChildId) return true
  const byId = new Map(objects.map(o => [o.id, o]))
  const stack = [candidateChildId]
  const seen = new Set<string>()
  while (stack.length) {
    const cur = stack.pop()!
    if (cur === sourceId) return true
    if (seen.has(cur)) continue
    seen.add(cur)
    for (const next of byId.get(cur)?.children ?? []) stack.push(next)
  }
  return false
}

export function objectReferences(id: string, firewall: Policy['firewall']) {
  const ref = objectRef(id)
  return {
    objects: (firewall.objects ?? []).filter(o => o.id !== id && (o.children ?? []).includes(id)),
    rules: firewall.rules.filter(r => r.sources.includes(ref) || r.destinations.includes(ref)),
  }
}

// Share the resolved contents for one immutable list of objects. Keep
// invalid objects out of the interval map, just as in the editor.
type Resolved = ReadonlyMap<string,ResolvedObject>
type AddressSource = AddressObject[] | Resolved

function resolvedMap(source?:AddressSource) {
  return Array.isArray(source) ? resolveObjects(source).map : source
}

export function addressIndex(objects:AddressObject[] = []) {
  return {byId:new Map(objects.map(o=>[o.id,o])),resolved:resolveObjects(objects).map}
}
export type AddressIndex=ReturnType<typeof addressIndex>

export function expandRefs(refs: string[], objects?: AddressSource): { any: boolean; intervals: Interval[] } {
  if (refs.includes('*')) return { any: true, intervals: [] }
  const resolved = resolvedMap(objects)
  const intervals: Interval[] = []
  for (const value of refs) {
    const id = objectIdOf(value)
    if (id !== null) {
      const hit = resolved?.get(id)
      if (hit) intervals.push(...hit.intervals)
    } else {
      const iv = block(value)
      if (iv) intervals.push(iv)
    }
  }
  return { any: false, intervals: mergeIntervals(intervals) }
}

export function addressListError(values: string[], objects?: AddressSource) {
  if (!values.length) return '请输入地址或选择对象，任意地址请填 *。'
  if (values.length > 128) return '最多可填写 128 个地址、网段或对象。'
  if (values.includes('*')) return values.length === 1 ? '' : '任意地址 * 必须单独使用，不能与其他地址或对象混用。'
  const resolved = resolvedMap(objects)
  const intervals: Interval[] = []
  for (const value of values) {
    const id = objectIdOf(value)
    if (id !== null) {
      const hit = resolved?.get(id)
      if (!hit) return '引用了不存在或无效的地址对象。'
      intervals.push(...hit.intervals)
      continue
    }
    const err = entryError(value)
    if (err) return err
    const iv = block(value)
    if (!iv) return '请填写 IPv4、IP 范围、CIDR 或 *。'
    intervals.push(iv)
  }
  if (!intervalsToCidrs(mergeIntervals(intervals))) {
    return '展开后的地址网段数超过 256 项，请合并或减少范围。'
  }
  return ''
}

export function portsError(value: string) {
  if (!value) return ''
  if (value.length > 512) return '端口列表不能超过 512 个字符。'
  for (const part of value.split(',')) {
    const match = part.match(/^\s*(\d+)\s*(?:-\s*(\d+)\s*)?$/)
    if (!match || +match[1] < 1 || +(match[2] ?? match[1]) > 65535 || +match[1] > +(match[2] ?? match[1]))
      return '端口须为 1 至 65535，范围起点不能大于终点。'
  }
  return ''
}

export function sortProtocols(values: Protocol[]): Protocol[] {
  const uniq = [...new Set(values)]
  return uniq.sort((a, b) => PROTOCOL_ORDER.indexOf(a) - PROTOCOL_ORDER.indexOf(b))
}

export function ruleProtocols(rule: { protocols: Protocol[] }): Protocol[] {
  return sortProtocols(rule.protocols)
}

export function protocolsError(values: Protocol[]) {
  if (!values.length) return '请至少选择一个协议。'
  const set = new Set<string>()
  for (const p of values) {
    if (!PROTOCOL_ORDER.includes(p)) return '防火墙协议无效。'
    if (set.has(p)) return '防火墙协议不能重复。'
    set.add(p)
  }
  if (set.has('any') && values.length > 1) return '任意协议不能与其他协议同时选择。'
  return ''
}

export function allowsPorts(values: Protocol[]) {
  return values.length > 0 && values.every(p => p === 'tcp' || p === 'udp')
}

export function protocolLabel(values: Protocol[]) {
  const sorted = sortProtocols(values)
  if (!sorted.length) return '—'
  if (sorted.length === 1 && sorted[0] === 'any') return '任意'
  return sorted.map(p => PROTOCOL_LABELS[p]).join(' / ')
}

export function transport(rule: { protocols: Protocol[]; source_ports?: string; ports?: string }) {
  const protos = ruleProtocols(rule)
  if (protos.length === 1 && protos[0] === 'any') return '任意协议'
  const label = protocolLabel(protos)
  if (!allowsPorts(protos)) return label
  return label + ' · 源端口 ' + (rule.source_ports || '任意') + ' · 目标端口 ' + (rule.ports || '任意')
}

function parsePortRanges(value?: string): { lo: number; hi: number }[] {
  if (!value) return []
  return value.split(',').map(part => {
    const [a, b = a] = part.trim().split('-').map(Number)
    return { lo: a, hi: b }
  })
}

function coversPorts(prior:ReturnType<typeof parsePortRanges>,current:ReturnType<typeof parsePortRanges>) {
  if (!prior.length) return true
  if (!current.length) return false
  return current.every(({lo,hi})=>prior.some(r=>r.lo<=lo && hi<=r.hi))
}

function coversIntervals(a: { any: boolean; intervals: Interval[] }, b: { any: boolean; intervals: Interval[] }) {
  if (a.any) return true
  if (b.any || !b.intervals.length) return false
  return b.intervals.every(({ start, end }) => a.intervals.some(r => r.start <= start && end <= r.end))
}

// Resolve both ends and parse each condition once for an ordered snapshot.
// A row can be covered only by an earlier enabled rule. Preserve the first
// match (including when it has the same action as the current rule).
function conditions(rule:Rule,resolved?:Resolved) {
  return {
    rule,protocols:ruleProtocols(rule),
    sourcePorts:parsePortRanges(rule.source_ports),ports:parsePortRanges(rule.ports),
    sources:expandRefs(rule.sources,resolved),destinations:expandRefs(rule.destinations,resolved),
  }
}

function firstCover(entries:ReturnType<typeof conditions>[],index:number) {
  const item=entries[index]
  for(let i=0;i<index;i++){
    const prior=entries[i]
    if(!prior.rule.enabled)continue
    if(!prior.protocols.includes('any') && !item.protocols.every(p=>prior.protocols.includes(p)))continue
    if(!coversPorts(prior.sourcePorts,item.sourcePorts) || !coversPorts(prior.ports,item.ports))continue
    if(coversIntervals(prior.sources,item.sources) && coversIntervals(prior.destinations,item.destinations))
      return prior.rule
  }
}

export function ruleCoverage(rules:Rule[],addresses:AddressIndex) {
  const entries=rules.map(rule=>conditions(rule,addresses.resolved))
  return entries.map((_,i)=>firstCover(entries,i))
}

export function hiddenBy(rules:Rule[],index:number,objects?:AddressSource) {
  const resolved=resolvedMap(objects)
  return firstCover(rules.slice(0,index+1).map(rule=>conditions(rule,resolved)),index)
}

// Candidate selection only. The server decides the first match for a source.
function matchesDestination(
  rule: Rule,
  protocol: Service['protocol'],
  address: string,
  port: number,
  objects?: Resolved,
) {
  const ip = addressNumber(address)
  const protos = ruleProtocols(rule)
  if (ip === undefined || !rule.enabled || !(protos.includes('any') || protos.includes(protocol))) return false
  const dst = expandRefs(rule.destinations, objects)
  const ipMatch = dst.any || dst.intervals.some(r => r.start <= ip && ip <= r.end)
  if (!ipMatch) return false
  return !rule.ports || rule.ports.split(',').some(part => {
    const [start, end = start] = part.split('-').map(Number)
    return start <= port && port <= end
  })
}

// Mirror the control plane's flow decision. A wildcard socket has an ET
// ingress only on the listener's own virtual IP and only with a TUN.
export function virtualEntrance(policy:Policy,service:Service,virtualIp?:string) {
  if (!virtualIp || !service.bind_port || ![virtualIp,'0.0.0.0'].includes(service.bind_ip.trim()) ||
      effectiveSettings(policy,service.node_id).advanced?.no_tun) return
  return {destination:virtualIp,protocol:service.protocol,port:service.bind_port}
}

export function entranceRules(rules: Rule[], service: Service, virtualIp: string, objects?: AddressSource) {
  if (!service.bind_port || ![virtualIp, '0.0.0.0'].includes(service.bind_ip.trim())) return []
  const resolved=resolvedMap(objects)
  return rules.filter(rule => matchesDestination(rule, service.protocol, virtualIp, service.bind_port, resolved))
}

export function uncoveredEntrances(rule: Rule, services: Service[], network: Network, objects?: AddressSource) {
  if (rule.action !== 'deny' || !rule.enabled) return []
  const resolved=resolvedMap(objects)
  return services.filter(s => {
    if (!s.enabled || !matchesDestination(rule, s.protocol, s.target_ip, s.target_port, resolved)) return false
    const node = network.nodes.find(n => n.id === s.node_id)
    return !node || !entranceRules([rule], s, node.ip, resolved).length
  })
}

// Hints describe the current network only. The policy keeps the exact addresses.
export type AddressLookup=ReturnType<typeof addressLookup>

export function addressLookup(network: Network, policy: Policy) {
  const names = new Map(network.nodes.map(n => [n.id, n.name]))
  const hosts = new Map<number, string>()
  for (const node of network.nodes) {
    const ip = addressNumber(node.ip)
    if (ip !== undefined) hosts.set(ip, node.name)
  }
  // A pool can have multiple gateways. Only its assigned devices have a
  // specific gateway, so keep their host labels separate from the pool CIDR.
  const devices = new Map<number, string>()
  for (const binding of vpnBindings(policy)) {
    const { client, portal, network: pool } = binding
    const ip = addressNumber(client.ip)
    if (ip === undefined) continue
    const status = activeBinding(binding) ? '' : '（已停用）'
    devices.set(ip, pool.name + ' · ' + client.name + ' · 经 ' + names.get(portal.node_id) + status)
  }
  const pools = (policy.vpn_networks ?? []).map(pool => ({
    range: block(pool.cidr), label: 'VPN 网络 · ' + pool.name + (!pool.enabled ? '（已停用）' : ''),
  }))
  const routes = policy.routes.map(route => ({
    range: block(route.mapped_cidr ?? route.cidr),
    label: route.name + ' · 经 ' + names.get(route.node_id) + (!route.enabled ? '（已停用）' : ''),
  }))
  const byObj = new Map((policy.firewall?.objects ?? []).map(o => [o.id, o]))
  return (value: string) => {
    if (value === '*' || value === '0.0.0.0/0') return ''
    const objId = objectIdOf(value)
    if (objId !== null) return byObj.get(objId)?.name ?? '未知对象'
    const target = block(value)
    if (!target) return ''
    const { start, end } = target
    const matches: string[] = []
    const device = start === end && devices.get(start)
    if (device) return device
    if (start === end) {
      const name = hosts.get(start)
      if (name) matches.push(name)
    } else {
      for (const [ip, name] of hosts) if (start <= ip && ip <= end) matches.push(name)
    }
    for (const { range, label } of pools)
      if (range && range.start <= end && start <= range.end) matches.push(label)
    for (const { range, label } of routes)
      if (range && range.start <= end && start <= range.end) matches.push(label)
    return matches.length > 2 ? matches.slice(0, 2).join('、') + ' 等 ' + matches.length + ' 项' : matches.join('、')
  }
}

export function quickFillChoices(network: Network, policy: Policy) {
  const names = new Map(network.nodes.map(n => [n.id, n.name]))
  const items: { key: string; value: string; label: string; group: string }[] = []
  for (const node of network.nodes) {
    const ip = node.ip
    if (ip && addressNumber(ip) !== undefined) {
      items.push({ key: 'node-' + node.id, value: ip, label: node.name + ' · ' + ip, group: '节点' })
    }
  }
  for (const route of policy.routes) {
    const cidr = route.mapped_cidr ?? route.cidr
    items.push({
      key: 'route-' + route.id,
      value: cidr,
      label: route.name + ' · ' + cidr + '（经 ' + (names.get(route.node_id) ?? '未知') + '）',
      group: '代理子网',
    })
  }
  for (const pool of policy.vpn_networks ?? []) {
    items.push({ key: 'vpn-net-' + pool.id, value: pool.cidr, label: pool.name + ' · ' + pool.cidr, group: 'VPN 子网' })
  }
  for (const { client, network: pool } of vpnBindings(policy)) {
    items.push({
      key: 'vpn-client-' + client.id,
      value: client.ip,
      label: pool.name + ' · ' + client.name + ' · ' + client.ip,
      group: 'VPN 终端',
    })
  }
  return items
}
