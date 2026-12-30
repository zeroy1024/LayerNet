import {useState} from 'react'
import type {NetworkNode} from '@/api'
import {setAdvanced} from '@/policy'
import {AssignmentFields} from './route-assignment'
import {exitAssignment, type ExitAssignment} from '@/lib/route-assignment'
import {exitOrder} from '@/lib/route-selection'
import {Select, SelectContent, SelectItem, SelectTrigger, SelectValue, ScrollArea} from '@/components/ui'
import type {Scope} from '@/components/policy-scope'
import {Publish} from '@/components/publish'
import {ChooseNode, nodeLabel} from '@/components/resource-fields'
import {summary} from './exit-order'
import {providerImpact, CleanupChoice} from './exit-impact'

type Props = {scope:Scope}
export type ProviderChange = {kind:'stop'|'inherit';node:NetworkNode}

export function GatewayEditor({scope,gateway,candidates,onClose}:Props & {
  gateway?:NetworkNode;candidates:NetworkNode[];onClose:()=>void
}) {
  const {policy,network}=scope
  const [id,setId]=useState(gateway?.id??'')
  const [edit,setEdit]=useState<ExitAssignment>({})
  const node=network.nodes.find(n=>n.id===id)
  const base=!node || gateway ? policy : setAdvanced(policy,node.id,{
    enable_exit_node:policy.defaults.advanced?.enable_exit_node ? undefined : true,
  })
  const allocation=node ? exitAssignment(base,node,network.nodes,edit) : undefined
  const draft=allocation?.draft??base
  const names=new Map(network.nodes.map(n=>[n.ip,n]))
  const backup=allocation?.priority.filter(row=>row.position>0).length??0
  const unchanged=gateway && !allocation?.changes.length && exitOrder(policy).includes(gateway.ip)===exitOrder(draft).includes(gateway.ip)
  const review=allocation && <>
    <p>首选使用 {allocation.selected.length-backup} 台 · 备用使用 {backup} 台</p>
    {exitOrder(policy).join()!==exitOrder(draft).join() && <p className="notice">网络默认出口顺序将变为 {summary(exitOrder(draft),names)}</p>}
    {allocation.changes.map(({node:n,previous,next})=><p key={n.id} className="hint">
      <strong>{n.name}</strong> · {summary(previous,names)} 改为 {summary(next,names)}
    </p>)}
  </>
  return <Publish scope={scope} title={gateway?'编辑出口':'添加出口'} subject={node?.name}
    description={gateway?'调整使用此出口的节点及优先级。':'允许此节点转发其他节点的流量。'}
    draft={draft} disabled={!node || !!unchanged || !!allocation?.error} onClose={onClose} reviewDetails={review}>
    {gateway ? <div className="split-line"><strong>{gateway.name}</strong><span className="mono sub">{gateway.ip}</span></div> :
      <ChooseNode network={{...network,nodes:candidates}} label="出口节点" value={id} change={key=>{setId(key);setEdit({})}}/>}
    {allocation && <>
      <AssignmentFields kind="exit" {...allocation} change={selection=>setEdit({...edit,selection})}/>
      {!!allocation.priority.length && <section>
        <h3>出口优先级</h3>
        <ScrollArea className="route-selection"><ul>
          {allocation.priority.map(({node:n,order,position})=>{
            const options=order.map((_,i)=>({value:String(i),label:i?'备用 '+i:'首选'}))
            return <li key={n.id} className="route-exit-row">
              <div className="min-w-0 wrap-anywhere"><strong>{n.name}</strong>
                <small className="micro">{summary(order,names)}</small></div>
              <Select items={options} value={String(position)} onValueChange={value=>{
                if (value!==null) setEdit({...edit,positions:{...edit.positions,[n.id]:Number(value)}})
              }}>
                <SelectTrigger aria-label={n.name+' 的出口优先级'}><SelectValue/></SelectTrigger>
                <SelectContent>{options.map(o=><SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>)}</SelectContent>
              </Select>
            </li>
          })}
        </ul></ScrollArea>
      </section>}
    </>}
  </Publish>
}

export function ProviderEditor({scope,editor,onClose}:Props & {
  editor:ProviderChange;onClose:()=>void
}) {
  const [cleanup,setCleanup]=useState(false)
  const inherit=editor.kind==='inherit' || !scope.policy.defaults.advanced?.enable_exit_node
  const proposal=setAdvanced(scope.policy,editor.node.id,{enable_exit_node:inherit?undefined:false})
  const {draft,detail}=providerImpact(scope,proposal,cleanup)
  const stop=editor.kind==='stop'
  return <Publish title={stop?'停用出口':'恢复出口继承'} scope={scope} subject={nodeLabel(editor.node)}
    description={stop?'将不再转发其他节点的出口流量。':'将恢复继承网络默认值，继续提供出口。'}
    reviewDetails={detail && <>{detail}<CleanupChoice checked={cleanup} change={setCleanup}/></>}
    draft={draft} stop={stop} onClose={onClose}/>
}
