import type {NetworkNode} from '../api/networks.ts'
import type {NodeInfo} from './node-info.ts'

export function needsAttention(node: NetworkNode) {
  return !node.revoked && (node.state==='error' || node.state==='offline')
}

export const statuses = {
  all:'全部状态', attention:'需要关注', online:'在线', offline:'离线', waiting:'待接入', revoked:'已撤销授权',
  applied:'已同步', pending:'同步中', error:'同步失败', observing:'待接管', custom:'有独立配置',
}
export type Status = keyof typeof statuses
function matchesStatus(n:NetworkNode, status:Status, info?:Pick<NodeInfo,'custom'>) {
  if (status==='all') return true
  if (status==='revoked') return !!n.revoked
  if (n.revoked) return false
  if (status==='attention') return needsAttention(n)
  if (status==='online') return n.online
  if (status==='observing') return n.observing
  if (status==='custom') return !!info?.custom.length
  if (status==='applied') return !n.observing && n.state==='applied' && n.applied_revision===n.revision
  return n.state===status
}

export function nodeResults(members:NetworkNode[],search:string,status:Status,
  summaries?:ReadonlyMap<string,Pick<NodeInfo,'role'|'custom'>>){
  const query = search.toLowerCase().trim()
  const results = members.filter(n=>!query || n.name.toLowerCase().includes(query) || n.ip.includes(query) ||
    summaries?.get(n.id)?.role.toLowerCase().includes(query))
  const matching = (id:Status)=>results.filter(n=>matchesStatus(n,id,summaries?.get(n.id)))
  const nodes = matching(status)
  return {query,nodes,matching}
}

// Keep hidden selections through filters. Only nodes still present in this
// network are eligible for the current batch or the next selection change.
export function nodeSelection(members:NetworkNode[],nodes:NetworkNode[],selectedIds:string[]){
  const liveIds = new Set(members.map(n=>n.id))
  const picked = selectedIds.filter(id=>liveIds.has(id))
  const pickedSet = new Set(picked)
  const pickedNodes = members.filter(n=>pickedSet.has(n.id))
  const visibleSelectedCount = nodes.filter(n=>pickedSet.has(n.id)).length
  const allVisibleSelected = nodes.length > 0 && visibleSelectedCount === nodes.length
  const someVisibleSelected = visibleSelectedCount > 0 && !allVisibleSelected

  return {pickedSet,pickedNodes,allVisibleSelected,someVisibleSelected,visibleSelectedCount,
    hiddenCount:pickedNodes.length-visibleSelectedCount}
}

export function changeSelection(members:NetworkNode[],previous:string[],ids:string[],checked:boolean){
  const liveIds=new Set(members.map(n=>n.id))
  const next=new Set(previous.filter(id=>liveIds.has(id)))
  for(const id of ids){
    if(checked)next.add(id)
    else next.delete(id)
  }
  return [...next]
}

export function neighbors(members:NetworkNode[],nodes:NetworkNode[],detail?:string) {
  const pool=nodes.some(n=>n.id===detail)?nodes:members
  const index=pool.findIndex(n=>n.id===detail)
  return {
    prevNode:index>0?pool[index-1]:undefined,
    nextNode:index>=0 && index<pool.length-1?pool[index+1]:undefined,
  }
}
