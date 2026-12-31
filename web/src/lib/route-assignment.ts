import type {NetworkNode} from '../api'
import type {Advanced,Policy,Route} from '../policy'
import {effectiveSettings,setAdvanced,withAdvanced} from './engine/inheritance.ts'
import {exitOrder,receives} from './route-selection.ts'

export type Assignment = {mode:'all'|'selected'|'none'; ids:string[]}
export type AssignmentState = Assignment | {mode:'mixed'; ids:string[]}
export type ExitAssignment = {selection?:Assignment; positions?:Record<string,number>}

// A subset with an inclusive default still applies to future members.
// Explicitly selecting the same subset must turn that default off.
function initial(nodes:NetworkNode[],ids:string[],included:boolean):AssignmentState {
  if (included) return {mode:ids.length===nodes.length?'all':'mixed',ids}
  return {mode:ids.length?'selected':'none',ids}
}

function chosen(selection:AssignmentState,nodes:NetworkNode[]) {
  const ids=new Set(selection.ids)
  return nodes.filter(n=>selection.mode==='all' || (selection.mode!=='none' && ids.has(n.id)))
}

function sameSelection(before:AssignmentState,selection:Assignment,selected:NetworkNode[]) {
  return before.mode===selection.mode && before.ids.length===selected.length &&
    selected.every((node,i)=>node.id===before.ids[i])
}

function change(list:string[],key:string,include:boolean) {
  if (list.includes(key)===include) return list
  return include ? [...list,key] : list.filter(id=>id!==key)
}

// Only change this route. Fixed prefixes are independent of a publication,
// including when the advertised prefix happens to be identical.
function receiveChange(settings:Advanced|undefined,route:Route,include:boolean):Advanced | string | undefined {
  if (!settings?.enable_manual_routes) {
    const exclusions=settings?.excluded_route_ids ?? []
    const next=change(exclusions,route.id,!include)
    if (next.length>128) return '自动接收最多排除 128 条路由。'
    if (next!==exclusions) return {excluded_route_ids:next}
  } else {
    const ids=settings.route_ids ?? []
    const extra=settings.routes ?? []
    if (extra.includes(route.mapped_cidr ?? route.cidr)) {
      if (!include) return '已手动填写相同网段，请先在接收策略中移除该额外网段。'
      return
    }
    const next=change(ids,route.id,include)
    if (next.length+extra.length>128) return '子网路由和额外网段合计最多 128 项。'
    if (next!==ids) return {route_ids:next,routes:extra}
  }
}

export function defaultReceives(policy:Policy,route:Route) {
  const defaults=policy.defaults.advanced
  return defaults?.enable_manual_routes ?
    !!(defaults.route_ids?.includes(route.id) || defaults.routes?.includes(route.mapped_cidr ?? route.cidr)) :
    !defaults?.excluded_route_ids?.includes(route.id)
}

// The input already contains the edited route and any gateway cleanup.
// A paused route retains its assignments, independently of its live count.
export function routeAssignment(policy:Policy,route:Route,nodes:NetworkNode[],choice?:Assignment) {
  const candidates=nodes.filter(n=>n.id!==route.node_id && !n.revoked && !n.observing &&
    !(policy.overrides[n.id]?.advanced?.no_tun ?? policy.defaults.advanced?.no_tun))
  const active={...route,enabled:true}
  const defaults=policy.defaults.advanced
  const included=defaultReceives(policy,route)
  const before=initial(candidates,candidates.filter(n=>receives(policy,n,active)).map(n=>n.id),included)
  const selection=choice ?? before
  const selected=chosen(selection,candidates)
  let draft=policy
  let error=''
  if (choice && !sameSelection(before,choice,selected)) {
    const members=new Set(selected.map(n=>n.id))
    if (selection.mode==='selected' && !members.size) error='请选择接收节点，或改为「不接收」。'
    const patch=receiveChange(defaults,route,selection.mode==='all')
    if (typeof patch==='string') error='网络默认 · '+patch
    else if (patch) draft=setAdvanced(draft,undefined,patch)
    const overrides={...draft.overrides}
    for (const n of candidates) {
      if (error) break
      const include=members.has(n.id)
      if (receives(draft,n,active)===include) continue
      const change=receiveChange(effectiveSettings(draft,n.id).advanced,route,include)
      if (typeof change==='string') error=n.name+' · '+change
      else if (change) overrides[n.id]=withAdvanced(overrides[n.id]??{},change)
    }
    draft=error ? policy : {...draft,overrides}
  }
  return {candidates,selection,selected,mixed:before.mode==='mixed',draft,error}
}

// Preserve the relative order of every other exit. Adding a provider is
// append-only unless the operator chooses another position for this node.
function place(list:string[],ip:string,include:boolean,position?:number) {
  const next=change(list,ip,include)
  if (!include || position===undefined) return next
  const rest=next.filter(v=>v!==ip)
  rest.splice(position,0,ip)
  return rest
}

export function exitAssignment(policy:Policy,provider:NetworkNode,nodes:NetworkNode[],edit:ExitAssignment) {
  const candidates=nodes.filter(n=>n.id!==provider.id && !n.revoked && !n.observing)
  const {ip}=provider
  const defaults=exitOrder(policy)
  const orders=new Map(candidates.map(n=>[n.id,exitOrder(policy,n)]))
  const before=initial(candidates,candidates.filter(n=>orders.get(n.id)!.includes(ip)).map(n=>n.id),defaults.includes(ip))
  const selection=edit.selection ?? before
  const selected=chosen(selection,candidates)
  const members=new Set(selected.map(n=>n.id))
  let draft=policy
  let error=''
  if (edit.selection && !sameSelection(before,edit.selection,selected)) {
    if (selection.mode==='selected' && !members.size) error='请选择使用节点，或改为「暂不分配」。'
    const next=change(defaults,ip,selection.mode==='all')
    if (next.length>128) error='网络默认最多指定 128 个出口。'
    if (next!==defaults) draft=setAdvanced(draft,undefined,{exit_nodes:next})
  }
  const overrides={...draft.overrides}
  const priority=[]
  const changes=[]
  for (const n of candidates) {
    const previous=orders.get(n.id)!
    const next=place(previous,ip,members.has(n.id),edit.positions?.[n.id])
    const position=next.indexOf(ip)
    if (position>=0 && next.length>1) priority.push({node:n,order:next,position})
    if (next.length>128) error=n.name+' 最多指定 128 个出口。'
    const current=exitOrder(draft,n)
    if (next.length!==current.length || next.some((v,i)=>current[i]!==v))
      overrides[n.id]=withAdvanced(overrides[n.id]??{},{exit_nodes:next})
    if (previous.indexOf(ip)!==position) changes.push({node:n,previous,next})
  }
  return {candidates,selection,selected,mixed:before.mode==='mixed',draft:error?policy:{...draft,overrides},error,priority,changes}
}
