import type { Network } from '../api'
import type { Policy } from '../policy'

const integerField = (min:number,max:number) =>
  ({type:'number', min, max, step:1, required:true, placeholder:min+'–'+max} as const)

export const mtuLimits = integerField(576,9000)
export const portLimits = integerField(1,65535)
export const networkHints = {
  name:'例如 LocalLab',
  node:'例如 local-01',
  cidr:'例如 10.42.0.0/24',
  address:(cidr:string)=>cidr+' 内的空闲 IP',
}
export const mtuError = 'MTU 须为 576 至 9000 之间的整数。'

export function nameError(value: string, network?: Network, excluding?: string) {
  const name = value.trim()
  if (!network) return name && [...name].length<=48 && !/\p{Cc}/u.test(name) ? '' : '网络名须为 1 至 48 个字符，不能只含空白或包含控制字符。'
  if (!/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,30}[A-Za-z0-9])?$/.test(name))
    return '节点名须为 1 至 32 位英文字母、数字或短横线，首尾须为字母或数字。'
  return network.nodes.some(n => n.id !== excluding && n.name.toLowerCase() === name.toLowerCase())
    ? '此网络中已有同名节点。' : ''
}

export function addressNumber(value: string) {
  const octets = value.split('.')
  if (octets.length !== 4 || octets.some(n => !/^(0|[1-9]\d{0,2})$/.test(n) || Number(n) > 255)) return undefined
  return octets.reduce((result, n) => result * 256 + Number(n), 0)
}

export function cidrError(value: string) {
  const [ip, prefix, ...extra] = value.trim().split('/')
  const start = addressNumber(ip)
  if (extra.length || start === undefined || !/^(1[6-9]|2\d|30)$/.test(prefix ?? ''))
    return '请填写私有 IPv4 网络地址和 /16 至 /30 的前缀，例如 10.42.0.0/24。'
  if (!privateAddress(start)) return '仅支持私有 IPv4 网段。'
  return start % 2 ** (32 - Number(prefix)) ? 'CIDR 必须从网段的网络地址开始。' : ''
}

// Count usable hosts in the whole IPv4 subnet. The automatic allocation pool
// can be narrower and does not restrict manually assigned addresses.
export function addressCapacity(cidr:string) {
  return 2**(32-Number(cidr.trim().split('/')[1]))-2
}

export function occupiedAddresses(network:Network, policy:Policy) {
  // Client DHCP addresses are runtime observations, not allocator reservations.
  const used = new Set(network.nodes.map(n=>n.reserved_ip??n.ip))
  for (const portal of policy.vpn) {
    for (const device of portal.clients) used.add(device.ip)
  }
  return used
}

const ip = (value:number)=>[24,16,8,0].map(bits=>value>>>bits&255).join('.')
export function networkPool(network:Pick<Network,'cidr'>) {
  const base = addressNumber(network.cidr.split('/')[0])!
  return {automatic:true,start:ip(base+1),end:ip(base+addressCapacity(network.cidr))}
}

// The allocator reserves both VPN and node addresses, even when disconnected.
export function addressUsage(pool:NonNullable<Policy['ipv4_pool']>, occupied:ReadonlySet<string>) {
  const start = addressNumber(pool.start)!
  const end = addressNumber(pool.end)!
  const total = end-start+1
  const used = [...occupied].map(addressNumber).filter(n=>n!=null && n>=start && n<=end).length
  let next = start
  while (next<=end && occupied.has(ip(next))) next++
  return {total,used,remaining:total-used,next:next<=end ? ip(next) : undefined}
}

export function addressError(value: string, network: Network, policy?: Policy, excluding?: string) {
  const ip = value.trim()
  const address = addressNumber(ip)
  if (address === undefined) return '请填写完整的 IPv4 地址。'
  const [base, prefix] = network.cidr.split('/')
  const start = addressNumber(base)
  if (start === undefined || address <= start || address >= start + 2 ** (32 - Number(prefix)) - 1)
    return '请使用网段内的可用地址，不能使用网络地址或广播地址。'
  if (network.nodes.some(n => n.id !== excluding && (n.reserved_ip??n.ip) === ip) ||
      policy?.vpn.some(v => v.clients.some(c => c.ip === ip))) return '此地址已被网络节点或 VPN 设备占用。'
  return ''
}

export function privateAddress(ip:number) {
  const first=ip>>>24, second=(ip>>>16)&255
  return first===10 || (first===172 && second>=16 && second<=31) || (first===192 && second===168)
}

// A manual route may be public or a host route. A published subnet and its
// optional translation must both stay within private IPv4 ranges.
export function routeCidrError(cidr:string, published=false) {
  const [host,bits] = cidr.split('/')
  const start = addressNumber(host)
  if (start===undefined || !/^[\d.]+\/(0|[1-9]|[12]\d|3[0-2])$/.test(cidr))
    return '请填写完整的 IPv4 网段，例如 172.28.64.0/24。'
  const size = 2 ** (32 - Number(bits))
  if (start%size!==0) return '请使用网段的网络地址。'
  if (published && (!privateAddress(start) || !privateAddress(start+size-1))) return '网段必须位于私有 IPv4 地址范围。'
  return ''
}

export function routeMappingError(cidr:string, mapped?:string) {
  if (!mapped) return ''
  const error = routeCidrError(mapped,true)
  if (error || !cidr || routeCidrError(cidr,true)) return error
  if (mapped===cidr) return '无需映射时请留空。'
  return mapped.split('/')[1]===cidr.split('/')[1] ? '' : '映射网段和目标网段的前缀长度必须相同。'
}
