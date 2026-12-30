import type {Network} from '../api/networks.ts'
import type {Telemetry} from '../api/telemetry.ts'

// A cached snapshot may outlive an individual report, even while a request
// hangs. Keep valid members, but discard aggregates computed over a different set.
export function freshSnapshot(network:Network, data:Telemetry, now:number) {
  const members = new Map(network.nodes.map(n=>[n.id,n]))
  let changed = data.nodes.length !== members.size
  let expires = Infinity
  const nodes = data.nodes.map(row=>{
    const node = members.get(row.id)
    if (!node || row.online !== node.online || row.revision !== node.revision ||
      (row.stats && (!row.online || node.revoked || !row.updated_at || Math.abs(now-row.updated_at)>=30))) {
      changed = true
      return {...row,stats:null,updated_at:0,quality:undefined}
    }
    if (row.stats) expires = Math.min(expires,row.updated_at+30)
    return row
  })
  const fresh=changed?new Set(nodes.filter(n=>n.stats).map(n=>n.id)):null
  const snapshot = fresh ? {...data,summary:undefined,
    nodes:nodes.map(n=>({...n,direct:undefined,rank:undefined,
      quality:n.quality && Object.fromEntries(Object.entries(n.quality).filter(([id])=>fresh.has(id)))}))} : data
  return {snapshot,expires}
}
