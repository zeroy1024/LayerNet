import type {Network} from '../../api/networks.ts'

export function lookup(network: Network, id: string) {
  return network.nodes.find(n => n.id === id)?.name ?? '已移除的节点'
}

export function upsert<T extends {id: string}>(list:T[], item:T) {
  return list.some(x => x.id === item.id) ? list.map(x => x.id === item.id ? item : x) : [...list, item]
}
