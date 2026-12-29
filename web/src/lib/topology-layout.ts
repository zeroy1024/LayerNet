import type {NetworkNode} from '../api'
import type {Policy} from '../policy'
import type {Node, XYPosition} from '@xyflow/react'
import type {Link} from './connectivity'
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

// Reserve the delay row even before focus so neither nodes nor edges jump.
export function previewLayout(count:number,width:number,height:number) {
  const dense=count>=6
  const pointSize={width:dense && width ? Math.min(80,Math.floor(width/4)-4) : 80,height:56}
  const cx=(width-pointSize.width)/2
  const cy=(height-pointSize.height-20)/2
  const radius=cy-8
  const point=(x:number,y:number)=>({x:cx+x,y:cy+y})
  if (!dense) {
    // A diamond leaves the bottom corners clear for playback and attribution.
    const start=count===2 ? 0 : -Math.PI/2-(count===4 ? 0 : Math.PI/count)
    const positions=Array.from({length:count},(_,i)=>{
      if (count===1) return point(0,0)
      const angle=start+2*Math.PI*i/count
      return point(Math.cos(angle)*cx,Math.sin(angle)*radius)
    })
    return {dense,pointSize,positions}
  }

  // An ellipse crowds the sides on short canvases. Stagger the outer pairs
  // by half a radius, with four distinct columns for narrow previews.
  const outer=width*3/8
  const inner=Math.min(outer*Math.tan(Math.PI/8),outer-pointSize.width-4)
  const side=radius/2
  const positions=[
    point(-inner,-radius),point(inner,-radius),
    ...(count===6 ? [point(outer,0)] : [point(outer,-side),point(outer,side)]),
    ...(count===7 ? [point(0,radius)] : [point(inner,radius),point(-inner,radius)]),
    ...(count===6 ? [point(-outer,0)] : [point(-outer,side),point(-outer,-side)]),
  ]
  return {dense,pointSize,positions}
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
      if (count<3 || count>12) return {x:i%columns*240,y:Math.floor(i/columns)*130}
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
      const x=-Math.cos(angle)*Math.min(340,n*68)
      const y=n<3?0:(1-Math.sin(angle))*Math.max(168,n*48)
      boxes.push(box(id,x,y,144,92))
    }
  })
  // Leave a label-width gap between gateways. A shallow arc keeps links
  // between outer gateways from passing through the middle gateway.
  const y=n ? Math.max(...boxes.map(b=>b.position.y))+172 : 0
  const step=gateways.length<=2?424:240
  gateways.forEach(({id},i)=>{
    const arc=gateways.length>2 ? 64*Math.sin(Math.PI*i/(gateways.length-1)) : 0
    boxes.push(box(id,(i-(gateways.length-1)/2)*step,y+arc,144,92))
  })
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

// NetworkFirst's quadratic bend, capped for very long spans. Hit testing,
// motion in both directions and label placement all use this same curve.
export function linkCurve({source,target}:Pick<Link,'source'|'target'>,a:XYPosition,b:XYPosition) {
  const dx=b.x-a.x, dy=b.y-a.y
  const sign=(source.charCodeAt(0)+target.charCodeAt(0))%2 ? 1 : -1
  const bend=sign*Math.min(3/49,40/Math.hypot(dx,dy))
  const x=(a.x+b.x)/2-dy*bend, y=(a.y+b.y)/2+dx*bend
  return {
    path:`M${a.x} ${a.y} Q${x} ${y} ${b.x} ${b.y}`,
    point:(t:number)=>({
      x:a.x+dx*t-2*t*(1-t)*dy*bend,
      y:a.y+dy*t+2*t*(1-t)*dx*bend,
    }),
  }
}

export type LabelBox=Pick<Node,'id'|'position'|'width'|'height'>

// Start at the midpoint and try both sides before moving farther out.
const labelStops=[.5,...Array.from({length:16},(_,i)=>(i+1)/40).flatMap(d=>[.5-d,.5+d])]
const delayWidth=84, delayHeight=32

export function labelPositions(links:Pick<Link,'id'|'source'|'target'>[],layout:LabelBox[],focus:string) {
  const boxes=layout.map(n=>({x:n.position.x+n.width!/2,y:n.position.y+n.height!/2,w:n.width!,h:n.height!}))
  // The handle is centred on the 48px symbol, above the name and address.
  const centers=new Map(layout.map((n,i)=>[n.id,{
    x:boxes[i].x,y:n.position.y+24,below:n.position.y+n.height!+delayHeight/2,
  }]))
  const occupied=new Map<string,XYPosition>()
  const spans=links.map(link=>{
    const a=centers.get(link.source)!, b=centers.get(link.target)!
    const {point}=linkCurve(link,a,b)
    const candidates=labelStops.map(t=>({t,...point(t)})).filter(({x,y})=>
      !boxes.some(b=>Math.abs(x-b.x)<(b.w+delayWidth)/2 && Math.abs(y-b.y)<(b.h+delayHeight)/2))
    // Keep a slot below each peer's IP until its label fits on the edge.
    const peer=link.source===focus ? b : a
    occupied.set(link.id,{x:peer.x,y:peer.below})
    return {id:link.id,candidates}
  })
  const positions=new Map<string,number>()
  spans.sort((a,b)=>a.candidates.length-b.candidates.length || a.id.localeCompare(b.id))
  for (const {id,candidates} of spans) {
    const slot=candidates.find(({x,y})=>{
      for (const [other,p] of occupied) {
        if (id!==other && Math.abs(x-p.x)<delayWidth && Math.abs(y-p.y)<delayHeight) return false
      }
      return true
    })
    if (slot) {
      occupied.set(id,slot)
      positions.set(id,slot.t)
    }
  }
  return positions
}
