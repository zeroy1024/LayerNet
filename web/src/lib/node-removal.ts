import type { Network, NetworkNode } from '../api'
import type { Policy } from '../policy'

export type RemovalTarget =
  | {view:'routes'|'services'; focus:string}
  | {view:'routes'; section:'consumers'; focus:string}
  | {view:'vpn'; section:'gateways'; focus:string}
  | {view:'network'; section:'mesh'; focus:string}
  | {view:'network'; section:'security'}
  | {view:'nodes'; detail:string}

export type NodeDependency = {
  name:string
  description:string
  target:RemovalTarget
}

// Mirror lifecycle(Remove) and validate() on the remaining network. The node's own
// overrides disappear with it. Address matches in ACLs and service targets survive.
export function nodeDependencies(network:Network, node:NetworkNode, policy:Policy):NodeDependency[] {
  const result:NodeDependency[] = []
  const {id,name} = node
  const ip = node.reserved_ip ?? node.ip
  const status = (enabled:boolean)=>enabled ? '' : ' · 已停用'
  for (const r of policy.routes) {
    if (r.node_id===id) result.push({
      name:r.name, description:'子网路由 · '+r.cidr+(r.mapped_cidr?' → '+r.mapped_cidr:'')+status(r.enabled),
      target:{view:'routes',focus:r.id},
    })
  }
  for (const s of policy.services) {
    if (s.node_id===id) result.push({
      name:s.name, description:'端口转发 · '+s.protocol.toUpperCase()+' '+s.bind_ip+':'+s.bind_port+status(s.enabled),
      target:{view:'services',focus:s.id},
    })
  }
  for (const p of policy.vpn) {
    if (p.node_id===id) result.push({
      name:p.name, description:'VPN 接入网关 · UDP '+p.listen_port+status(p.enabled),
      target:{view:'vpn',section:'gateways',focus:p.id},
    })
  }
  policy.peers.forEach((url,index)=>{
    if (policy.peer_owners?.[url]===id) result.push({
      name:url, description:'手动对端（Peers） · 更改关联节点或移除对端',
      target:{view:'network',section:'mesh',focus:'peer-'+index},
    })
  })
  if (policy.defaults.advanced?.exit_nodes?.includes(ip)) result.push({
    name:'默认出口顺序', description:'使用出口 · 从网络默认值中移除 '+ip,
    target:{view:'routes',section:'consumers',focus:'defaults'},
  })
  for (const other of network.nodes) {
    if (other.id!==id && policy.overrides[other.id]?.advanced?.exit_nodes?.includes(ip)) result.push({
      name:other.name, description:'使用出口 · 从节点出口列表中移除 '+ip,
      target:{view:'routes',section:'consumers',focus:other.id},
    })
  }
  const grants = policy.network_options?.credentials ?? {}
  if (grants[id]) result.push({
    name, description:'节点身份 · 检查并解除限时凭证',
    target:{view:'nodes',detail:id},
  })
  else if (network.nodes.length>1 && network.nodes.every(n=>n.id===id || grants[n.id])) result.push({
    name:'接入安全', description:'删除后将没有正式节点，请先将其他节点改为正式节点',
    target:{view:'network',section:'security'},
  })
  return result
}
