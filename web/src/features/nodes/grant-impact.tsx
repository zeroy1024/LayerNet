import {useQuery} from '@tanstack/react-query'
import type {Network, NetworkNode} from '@/api'
import {policyOptions} from '@/queries/policy'

// The member list already subscribes to this revision. A policy read error
// must never prevent an administrator from revoking a node.
export function GrantImpact({network,node}:{network:Network;node:NetworkNode}) {
  const {data}=useQuery({...policyOptions(network),enabled:false})
  if (data && !data.network_options?.credentials?.[node.id]) return null
  return <p className="notice">{data?'此节点使用限时凭证，':'若此节点使用限时凭证，'}其他正式节点也将同步凭证变更，可能短暂断网。</p>
}
