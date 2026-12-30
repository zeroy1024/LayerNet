import {ResourceCount,ResourceValue} from '@/components/resource-count'
import {TableAction} from '@/components/table-action'
import {memo, useEffect, useRef, type MouseEvent} from 'react'
import {Ban, Circle, GitBranch, Hexagon, KeyRound, Route, Settings2, ShieldCheck, Trash2, Waypoints} from 'lucide-react'
import type {NetworkNode} from '@/api'
import type {NodeInfo} from '@/lib/node-info'
import {
  Button, Checkbox, DropdownMenu, DropdownMenuContent, DropdownMenuItem, TableRow, TableCell,
  HintTrigger, Tooltip, TooltipContent,
} from '@/components/ui'
import {State} from '@/components/status'
import type {NodesProps} from './node-types'

const symbols = {
  '普通节点':Hexagon, '子网网关':Route, 'VPN 网关':ShieldCheck, '子网及 VPN 网关':Waypoints,
}

type MenuProps = Pick<NodesProps,'rotate'|'revoke'|'remove'> & {node:NetworkNode}

export function MemberMenu({node,rotate,revoke,remove}:MenuProps) {
  const action = useRef<'remove'|'rotate'|'revoke'|null>(null)
  const rotateLabel = node.revoked ? '重新授权' : '轮换管理凭据'
  return <DropdownMenu onOpenChangeComplete={expanded=>{
    if (expanded || !action.current) return
    const next = action.current
    action.current = null
    if (next==='revoke') { if (!node.revoked) revoke?.(node) }
    else if (!node.online) (next==='rotate' ? rotate : remove)(node)
  }}>
    <TableAction action="more" aria-label={'节点操作 '+node.name}/>
    <DropdownMenuContent align="end" className="resource-actions">
      <DropdownMenuItem variant={node.revoked?'default':'destructive'} disabled={node.online} aria-label={rotateLabel+' '+node.name}
        aria-describedby={node.online?'offline-'+node.id:undefined}
        onClick={()=>{action.current='rotate'}}><KeyRound/>{rotateLabel}</DropdownMenuItem>
      {revoke && !node.revoked && <DropdownMenuItem variant="destructive" aria-label={'撤销授权 '+node.name}
        onClick={()=>{action.current='revoke'}}><Ban/>撤销授权</DropdownMenuItem>}
      <DropdownMenuItem variant="destructive" disabled={node.online} aria-label={'删除节点 '+node.name}
        aria-describedby={node.online?'offline-'+node.id:undefined}
        onClick={()=>{action.current='remove'}}><Trash2/>删除节点</DropdownMenuItem>
      {node.online && <p id={'offline-'+node.id}>节点断开后才能轮换凭据或删除。</p>}
    </DropdownMenuContent>
  </DropdownMenu>
}

// Selection and per-node counters change independently on large networks.
export const MemberRow=memo(function MemberRow({network, node, info, direct, open, openResource, rotate, revoke, remove, waitingView, focus, selected, showDetail,
  checked, onToggleSelect, restoring, compact, expanded, expandNode}: {
  restoring:boolean; compact:boolean; expanded:boolean; expandNode:(id:string)=>void
  node:NetworkNode; info?:Pick<NodeInfo,'role'|'custom'> & Partial<NodeInfo>; direct?:number; waitingView:boolean; selected:boolean
  checked:boolean; onToggleSelect:(id:string,checked:boolean)=>void
} & Pick<NodesProps,'network'|'open'|'openResource'|'rotate'|'revoke'|'remove'|'focus'|'showDetail'>) {
  const row = useRef<HTMLTableRowElement>(null)
  const highlighted = focus===node.id
  useEffect(()=>{
    if (!restoring && (highlighted || selected)) row.current?.scrollIntoView({block:'nearest'})
  },[highlighted,selected,restoring])
  function onRowClick(e: MouseEvent<HTMLTableRowElement>) {
    if (!(e.target instanceof Element) || !e.currentTarget.contains(e.target) ||
      e.target.closest('button,a,input,label,[role=checkbox],[data-kind=resource],[data-kind=actions],.node-origin')) return
    showDetail(node.id)
  }
  const Icon = info ? symbols[info.role] : Hexagon
  const count = info?.custom.length
  const resources = [
    {view:'routes',label:'路由',count:info?.routes},
    {view:'services',label:'服务',count:info?.services},
    {view:'firewall',label:'防火墙',count:info?.firewall},
    {view:'connections',label:'直连',count:direct},
  ] as const
  const panelId='node-links-'+node.id
  const Value=compact?ResourceValue:ResourceCount
  const counts=!waitingView && (!compact || expanded) && resources.map(({view,label,count})=>
    <Value key={view} name={node.name} label={label} count={count} visit={()=>openResource(view,network.id,node.id)}/>
  )
  return <TableRow ref={row} className="node-row" data-result={highlighted || undefined} data-selected={selected || undefined} onClick={onRowClick}>
    <TableCell data-label="节点名称" data-kind="title">
      <div className="node-select-row">
        <Checkbox aria-label={'选择节点 '+node.name} checked={checked} onCheckedChange={checked=>onToggleSelect(node.id,checked)}/>
        <Button variant="ghost" className="row-label" aria-label={node.name} aria-describedby={'role-'+node.id}
          aria-description="查看节点详情" onClick={()=>showDetail(node.id)}>
          <span className="avatar" data-role={info?.role}><Icon/></span>
          <span className="node-identity">
            <strong>{node.name}</strong>
            <small id={'role-'+node.id}>{info?.role ?? '—'}</small>
          </span>
        </Button>
      </div>
    </TableCell>
    <TableCell data-label="状态" data-kind="presence">
      <div className="node-presence">
        {!node.revoked && (node.online || node.observing) && <span className={'status '+(node.online?'green':'muted')}>
          <Circle className="dot"/>{node.online ? '在线' : '未连接'}
        </span>}
        <State node={node}/>
      </div>
    </TableCell>
    <TableCell data-label={waitingView?'预留 IPv4':'虚拟 IPv4'} className={waitingView?'mono':'mono node-address'}>{node.ip}</TableCell>
    <TableCell data-label="配置来源" className="node-inheritance">
      {!info ? '—' : <Tooltip>
        <HintTrigger className="node-origin">
          {count ? <><Settings2/>覆盖 {count} 项</> : <><GitBranch/>全部继承</>}
        </HintTrigger>
        <TooltipContent>{count ? '节点独立配置 · '+info.custom.join('、') : '节点配置随网络默认值更新'}</TooltipContent>
      </Tooltip>}
    </TableCell>
    {!compact && counts}
    <TableCell data-label="操作" data-kind="actions">
      <div className="entity-actions">
        {compact && !waitingView && <TableAction action="resources" target={node.name} className="node-links-toggle"
          aria-controls={panelId} aria-expanded={expanded} onClick={()=>expandNode(node.id)}/>}
        <TableAction action="settings" label="节点配置" aria-label="配置" onClick={()=>open(node)}/>
        {waitingView && <TableAction action="rotate" target={node.name} disabled={node.online}
          hint={node.online?'请先断开节点连接':undefined} onClick={()=>rotate(node)}/>}
        <MemberMenu node={node} rotate={rotate} revoke={revoke} remove={remove}/>
      </div>
      {compact && !waitingView && <div id={panelId} className="node-links" role="group"
        aria-label={node.name+' 关联资源'} hidden={!expanded}>{counts}</div>}
    </TableCell>
  </TableRow>
})
