import {ChevronRight, Hexagon, Pencil, X} from 'lucide-react'
import {Button, Tooltip, TooltipContent, TooltipTrigger} from '@/components/ui'
import type {NetworkNode} from '@/api'
import {routeLabel} from '@/lib/link-format'
import type {Line} from '@/components/topology/map-elements'

export function FocusLinks({node,inspect,edit}:{
  node:NetworkNode; inspect:(id:string)=>void; edit:(id:string)=>void
}) {
  return <>
    <Button variant="link" onClick={()=>inspect(node.id)}><Hexagon/>详情</Button>
    <Button variant="link" onClick={()=>edit(node.id)}><Pencil/>配置</Button>
  </>
}

export function ClearFocus({onClick}:{onClick:()=>void}) {
  return <Tooltip>
    <TooltipTrigger render={<Button variant="ghost" size="icon"/>} aria-label="取消聚焦" onClick={onClick}><X/></TooltipTrigger>
    <TooltipContent>显示全部链路</TooltipContent>
  </Tooltip>
}

function linkType(line:Line) {
  if (!line.link.direct) return '中继'
  const outbound=line.link.reports.find(r=>r.to===line.peer.id)
  if (outbound?.route && (outbound.route.via_derp || outbound.route.next_hop!==outbound.route.peer_id))
    return '直连通道 · 选路'+routeLabel(outbound.route,outbound.channels.length)
  return '直连通道'
}

export function PeerLinks({peers,nodes}:{peers:Map<string,Line>;nodes:NetworkNode[]}) {
  return <div className="ln-peers">
    <h3>对端链路 <small>{peers.size}</small></h3>
    {nodes.map(n=>peers.get(n.id)).map(line=>line && <Button key={line.link.id} variant="ghost" onClick={line.open}>
      <span>{line.peer.name}</span><small>{linkType(line)}</small>
      <strong>{line.delay}</strong><ChevronRight/>
    </Button>)}
    {!peers.size && <p className="hint">暂无已确认的链路</p>}
  </div>
}
