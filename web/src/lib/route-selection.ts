import type {NetworkNode} from '../api'
import type {Advanced,Policy,Route} from '../policy'
import {effectiveSettings, setAdvanced} from './advanced.ts'
import {forwardingPatch, forwardingValues} from './forwarding.ts'

export const receiveLabels = {inherit:'继承网络默认',all:'全部接收',except:'全部接收，排除指定路由',selected:'指定接收',none:'不接收'}
export type ReceiveMode = keyof typeof receiveLabels

export function receiveMode(settings?:Advanced):Exclude<ReceiveMode,'inherit'> {
  if (!settings?.enable_manual_routes) return settings?.excluded_route_ids?.length?'except':'all'
  return settings.route_ids?.length || settings.routes?.length ? 'selected' : 'none'
}

export function receivePatch(mode:ReceiveMode,ids:string[],extra:string[]):Advanced {
  if (mode==='inherit') return {...forwardingPatch('manual',undefined,undefined,0),excluded_route_ids:undefined}
  const selected=mode==='selected'
  return {...forwardingPatch('manual',selected || mode==='none',selected?extra:[],0,selected?ids:[]),
    excluded_route_ids:mode==='except'?ids:mode==='all'?[]:undefined}
}

// A literal CIDR (including one from an older snapshot) remains literal after
// the corresponding advertised range changes. Only an ID follows the route.
export function receives(policy:Policy,node:NetworkNode,route:Route) {
  if (!route.enabled || node.id===route.node_id) return false
  const own = policy.overrides[node.id]?.advanced, defaults = policy.defaults.advanced
  if (own?.no_tun ?? defaults?.no_tun) return false
  if (!(own?.enable_manual_routes ?? defaults?.enable_manual_routes))
    return !(own?.excluded_route_ids ?? defaults?.excluded_route_ids)?.includes(route.id)
  // Check one prefix in the table without resolving the entire route list per cell.
  const selection = own?.routes!==undefined || own?.route_ids!==undefined ? own : defaults
  return !!selection?.route_ids?.includes(route.id) ||
    !!selection?.routes?.includes(route.mapped_cidr ?? route.cidr)
}

export function providesExit(policy:Policy,node:NetworkNode) {
  return effectiveSettings(policy,node.id).advanced?.enable_exit_node===true
}

export function exitOrder(policy:Policy,node?:NetworkNode) {
  const settings = node ? effectiveSettings(policy,node.id).advanced : policy.defaults.advanced
  return forwardingValues('exit',settings,node?.ip).addresses ?? []
}

// Removing a provider is separate from disabling it. Only an explicit cleanup
// drops references. Don't replace inherited lists with snapshots of defaults.
export function removeExitReferences(policy:Policy,ips:Set<string>):Policy {
  const keep = (list:string[])=>list.filter(ip=>!ips.has(ip))
  let next = policy
  const defaults = policy.defaults.advanced?.exit_nodes
  if (defaults?.some(ip=>ips.has(ip))) next=setAdvanced(next,undefined,{exit_nodes:keep(defaults)})
  for (const [id,values] of Object.entries(policy.overrides)) {
    const list = values.advanced?.exit_nodes
    if (list?.some(ip=>ips.has(ip))) next=setAdvanced(next,id,{exit_nodes:keep(list)})
  }
  return next
}
