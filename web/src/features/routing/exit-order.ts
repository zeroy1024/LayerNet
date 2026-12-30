import type {Policy} from '../../api/policy.ts'
import type {Network,NetworkNode} from '../../api/networks.ts'
import {exitOrder,providesExit} from '../../lib/route-selection.ts'

export function available(policy:Policy,node:NetworkNode) {
  return !node.revoked && !node.observing && providesExit(policy,node)
}

export function summary(order:string[],names:Map<string,NetworkNode>) {
  return order.map(ip=>names.get(ip)?.name ?? ip).join(' → ') || '不使用'
}

export function exitUsage(network:Network,policy:Policy){
  const providers = network.nodes.filter(n=>providesExit(policy,n))
  const candidates = network.nodes.filter(n=>!providesExit(policy,n) && !n.revoked && !n.observing)
  const users = new Map<string,{first:NetworkNode[];backup:NetworkNode[]}>()
  for (const node of network.nodes) {
    if (node.revoked || node.observing) continue
    exitOrder(policy,node).forEach((ip,index)=>{
      const items = users.get(ip) ?? {first:[],backup:[]}
      if (index===0) items.first.push(node)
      else items.backup.push(node)
      users.set(ip,items)
    })
  }
  return {providers,candidates,users}
}
