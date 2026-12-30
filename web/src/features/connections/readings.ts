import type {Network, NetworkNode} from '@/api'
import type {Stats, Telemetry} from '@/policy'
import {indexTargets} from '../../lib/connectivity.ts'

type Peer = Stats['peers'][number]
type Observation = Telemetry['nodes'][number]

export type Reading = Map<string,Observation>
export const metrics = ['质量','延迟','丢包','协议','FEC'] as const
export type Metric = (typeof metrics)[number]
export const missing = '—'

export function peerName(network: Network, readings: Reading, peerId:number) {
  return network.nodes.find(n=>readings.get(n.id)?.stats?.peer_id === peerId)?.name ?? 'Peer ' + peerId
}

export function channelCounts(peers:Peer[]) {
  const punched = peers.filter(p=>p.hole_punched===true).length
  const normal = peers.filter(p=>p.hole_punched===false).length
  const unknown = peers.length - punched - normal
  return [punched && '打洞 '+punched, normal && '普通 '+normal, unknown && '方式未知 '+unknown].filter(Boolean).join(' · ')
}

export function pair(from: NetworkNode, to: NetworkNode, readings: Reading) {
  return indexTargets(readings.get(from.id)?.stats)(to.ip,readings.get(to.id)?.stats?.peer_id)
}
