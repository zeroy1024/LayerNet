import {useRestoringList} from '@/hooks/use-list-history'
import {useEffect,useRef} from 'react'
import {TableAction} from '@/components/table-action'
import type {Network, NetworkNode, NetworkEvent} from '@/api'
import type {Revision} from '@/api/history'
import {stamp as time} from '@/lib/time'
import {Badge, Button, Table, TableHeader, TableHead, TableBody, TableRow, TableCell} from '@/components/ui'
import {State} from '@/components/status'
import {labels} from './filter'

export function VersionTable({network,revisions,compare,target}:{
  network:Network; revisions:Revision[]; compare:(revision:number)=>void; target?:number
}){
  const restoring=useRestoringList()
  const row=useRef<HTMLTableRowElement>(null)
  const visible=revisions.some(v=>v.revision===target)
  useEffect(()=>{if(visible && !restoring)row.current?.scrollIntoView({block:'center'})},[target,visible,restoring])
  return <div className="table-wrap"><Table aria-label="配置版本">
    <TableHeader><TableRow><TableHead>版本</TableHead><TableHead>提交时间</TableHead><TableHead>变更</TableHead><TableHead>操作</TableHead></TableRow></TableHeader>
    <TableBody>{revisions.map(v=><TableRow key={v.revision}
      data-result={v.revision===target || undefined} ref={v.revision===target?row:undefined}>
      <TableCell data-label="版本" data-kind="title"><strong className="mono">v{v.revision}</strong> {v.revision===network.revision&&<Badge variant="secondary" className="tag">当前</Badge>}</TableCell>
      <TableCell data-label="提交时间" className="sub">{time(v.at)}</TableCell><TableCell data-label="变更" className="ln-wrap">{v.summary}</TableCell>
      <TableCell data-label="操作" data-kind="actions">
        <TableAction action={v.revision===network.revision?'details':'compare'}
          label={v.revision===network.revision?'查看配置':undefined} onClick={()=>compare(v.revision)}/>
      </TableCell>
    </TableRow>)}</TableBody></Table></div>
}

export function EventTable({network,rows,alerts,byId,showDetail}:{
  network:Network; rows:NetworkEvent[]; alerts:boolean
  byId:Map<string,NetworkNode>; showDetail?:(id:string)=>void
}){
  return <div className="table-wrap"><Table className="event-log" aria-label="事件记录">
    <TableHeader><TableRow><TableHead>对象</TableHead><TableHead>类型</TableHead><TableHead>详情</TableHead>
      {alerts&&<TableHead>当前节点状态</TableHead>}<TableHead>发生时间</TableHead></TableRow></TableHeader>
    <TableBody>{rows.map(e=>{
      const node=e.node_id?byId.get(e.node_id):undefined
      return <TableRow key={e.id}>
        <TableCell data-label="对象" data-kind="title" className="ln-event-target">
          {node && showDetail ? <Button variant="link" className="h-auto p-0 font-semibold" onClick={()=>showDetail(node.id)}>{node.name}</Button> :
            <strong>{node?.name??(e.node_id?'已移除节点':network.name)}</strong>}
          {node&&<small className="micro mono">{node.ip}</small>}
        </TableCell>
        <TableCell data-label="类型" className="ln-event-kind"><span className={'pill '+(e.kind==='error'||e.kind==='loss'?'red':e.kind==='offline'?'orange':e.kind==='applied'||e.kind==='online'||e.kind==='recovered'?'green':'blue')}>{labels[e.kind]||e.kind}</span></TableCell>
        <TableCell data-label="详情" className="ln-wrap ln-event-message">{e.message}</TableCell>
        {alerts&&<TableCell data-label="当前节点状态">{node?<State node={node}/>:'—'}</TableCell>}
        <TableCell data-label="发生时间" className="sub">{time(e.at)}</TableCell>
      </TableRow>
    })}</TableBody></Table></div>
}
