import type {Network} from '../../api/networks.ts'

export function newResourceId() {
  if (typeof crypto.randomUUID==='function') return crypto.randomUUID()
  // Browsers also expose getRandomValues on non-loopback HTTP origins.
  const bytes=crypto.getRandomValues(new Uint8Array(16))
  bytes[6]=(bytes[6]&0x0f)|0x40
  bytes[8]=(bytes[8]&0x3f)|0x80
  const hex=Array.from(bytes,n=>n.toString(16).padStart(2,'0')).join('')
  return [hex.slice(0,8),hex.slice(8,12),hex.slice(12,16),hex.slice(16,20),hex.slice(20)].join('-')
}

export function lookup(network: Network, id: string) {
  return network.nodes.find(n => n.id === id)?.name ?? '已移除的节点'
}

export function upsert<T extends {id: string}>(list:T[], item:T) {
  return list.some(x => x.id === item.id) ? list.map(x => x.id === item.id ? item : x) : [...list, item]
}
