import type {NetworkNode} from '../api'
import type {Stats, Policy, Telemetry} from '../policy'

const gatewayLabels = {connected:'已连接',connecting:'连接中',error:'连接异常',unknown:'未上报'}
export const gatewayLabel = (state:Stats['gateway']) => gatewayLabels[state??'unknown']

export function punchDisabled(policy:Policy,id:string) {
  const custom = policy.overrides[id]
  return !(custom?.udp_punch ?? policy.defaults.udp_punch) && !(custom?.tcp_punch ?? policy.defaults.tcp_punch)
}

export function gatewaySummary(nodes:NetworkNode[],policy:Policy,stats?:Telemetry) {
  const tally = {connected:0,connecting:0,error:0,unknown:0}
  let disabled = 0
  const reports = new Map(stats?.nodes.filter(n=>n.online).map(n=>[n.id,n.stats?.gateway]))
  for (const node of nodes) {
    if (!node.online || node.observing || node.revoked || policy.network_options?.credentials?.[node.id]) continue
    tally[reports.get(node.id)??'unknown']++
    if (punchDisabled(policy,node.id)) disabled++
  }
  const label = (Object.keys(tally) as (keyof typeof tally)[])
    .filter(state=>tally[state])
    .map(state=>tally[state]+' 台'+gatewayLabels[state])
    .join(' · ')
  return {label,disabled,failed:tally.error}
}
