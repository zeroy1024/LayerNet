import type {NetworkNode} from '../api'
import type {Policy} from '../policy'
import {prefixOf} from './route-plan.ts'

export type ResourceKind = 'subnet' | 'vpn'
export type TopologyResource = {
  id:string
  kind:ResourceKind
  name:string
  cidr:string
  actual?:string
  gateways:string[]
}
export type Branch = {
  id:string
  kind:ResourceKind
  gateways:string[]
  items:TopologyResource[]
}

// Policy associations do not imply a live link. Never use them in connectivity().
export function topologyResources(nodes:NetworkNode[], policy:Policy):TopologyResource[] {
  const members=new Set(nodes.map(n=>n.id))
  const portals=new Map(policy.vpn.filter(p=>p.enabled && members.has(p.node_id)).map(p=>[p.id,p.node_id]))
  const resources:TopologyResource[]=[]
  for (const route of policy.routes) {
    if (!route.enabled || !members.has(route.node_id)) continue
    resources.push({id:route.id,kind:'subnet',name:route.name,cidr:prefixOf(route),
      actual:route.mapped_cidr ? route.cidr : undefined,gateways:[route.node_id]})
  }
  for (const vpn of policy.vpn_networks??[]) {
    if (!vpn.enabled) continue
    const gateways=new Set(vpn.portal_ids.flatMap(id=>portals.get(id)??[]))
    resources.push({id:vpn.id,kind:'vpn',name:vpn.name,cidr:vpn.cidr,gateways:[...gateways].sort()})
  }
  return resources
}

// Group by gateway set on desktop, by kind at the focused gateway on phones.
// The aggregate shows the union of all gateways until an item is selected.
export function branchesFor(resources:TopologyResource[], compact:boolean, focus?:string, narrow=false) {
  const groups=new Map<string,Branch>()
  const visible=compact ? resources.filter(r=>focus && r.gateways.includes(focus)) : resources
  for (const item of visible) {
    const gateways=compact && focus && visible.length>2 ? [focus] : item.gateways
    const id='group:'+item.kind+':'+gateways.join(',')
    const group=groups.get(id)??{id,kind:item.kind,gateways,items:[]}
    group.items.push(item)
    groups.set(id,group)
  }
  const limit=compact ? 2 : narrow ? 4 : 6
  return [...groups.values()].flatMap(group=>{
    if (group.items.length>1 && (visible.length>limit || group.items.length>4)) {
      return [{...group,gateways:[...new Set(group.items.flatMap(item=>item.gateways))]}]
    }
    return group.items.map(item=>({...group,id:item.kind+':'+item.id,gateways:item.gateways,items:[item]}))
  })
}

type Box={id:string;position:{x:number;y:number};width:number;height:number}
function box(id:string,x:number,y:number,width:number,height:number):Box {
  return {id,position:{x:x-width/2,y},width,height}
}

// The core only depends on membership, never on telemetry, focus or link order.
export function coreLayout(nodes:NetworkNode[], owners:Set<string>, compact:boolean) {
  const count=nodes.length
  const ring=compact && count>=3 && count<=8
  const gateways=nodes.filter(n=>owners.has(n.id))
  const others=nodes.filter(n=>!owners.has(n.id))
  const boxes:Box[]=[]
  if (!gateways.length || compact) {
    const columns=compact?2:Math.min(4,Math.ceil(Math.sqrt(count*1.6)))
    const slots=nodes.map((_,i)=>{
      const angle=(2*i-1)*Math.PI/count-Math.PI/2
      if (ring) {
        const x=Math.cos(angle)
        return {x:132*Math.sign(x)*Math.abs(x)**.68,y:184*Math.sin(angle)}
      }
      if (compact) return {x:i%2*172,y:Math.floor(i/2)*104+i%2*40}
      if (count<3 || count>12) return {x:i%columns*217,y:Math.floor(i/columns)*130}
      const radius=Math.max(248,count*48)
      return {x:radius*Math.cos(angle),y:radius*.6*Math.sin(angle)}
    })
    if (gateways.length) slots.sort((a,b)=>a.y-b.y || a.x-b.x)
    return [...others,...gateways].map(({id},i)=>box(id,slots[i].x,slots[i].y,ring?96:compact?124:144,compact?76:92))
  }
  // Leave the lower arc open for the gateways and their resource branches.
  const n=others.length
  const columns=Math.ceil(Math.sqrt(n*1.6))
  others.forEach(({id},i)=>{
    if (n>6) {
      boxes.push(box(id,(i%columns-(columns-1)/2)*196,Math.floor(i/columns)*132,144,92))
    } else {
      const angle=n===1 ? Math.PI/2 : Math.PI*i/(n-1)
      const x=-Math.cos(angle)*Math.min(340,n*66)
      const y=n<3?0:(1-Math.sin(angle))*(n===6?208:168)
      boxes.push(box(id,x,y,144,92))
    }
  })
  const y=n ? Math.max(...boxes.map(b=>b.position.y))+156 : 0
  const step=gateways.length<=2?424:220
  gateways.forEach(({id},i)=>boxes.push(box(id,(i-(gateways.length-1)/2)*step,y,144,92)))
  return boxes
}

// Sort leaves by the centre of their gateways to avoid crossing unrelated branches.
export function branchLayout(core:Box[], branches:Branch[], compact:boolean) {
  const centers=new Map(core.map(b=>[b.id,b.position.x+b.width/2]))
  const anchor=(b:Branch)=>b.gateways.length ?
    b.gateways.reduce((x,id)=>x+centers.get(id)!,0)/b.gateways.length : Infinity
  const ordered=[...branches].sort((a,b)=>anchor(a)-anchor(b))
  const y=Math.max(...core.map(b=>b.position.y+b.height))+(compact?60:84)
  const step=compact?164:156
  const middle=(ordered.length-1)/2
  return ordered.map((branch,i)=>{
    const x=ordered.length===1 && branch.gateways.length ? anchor(branch) : (i-middle)*step
    return box(branch.id,x,y,148,56)
  })
}
