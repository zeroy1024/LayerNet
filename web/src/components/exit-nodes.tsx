import {TableAction} from '@/components/table-action'
import {useId, useState, type ReactNode} from 'react'
import {ArrowDown, ArrowUp, ChevronRight, LogOut, Plus, X} from 'lucide-react'
import type {NetworkNode} from '../api'
import {setAdvanced, type Policy} from '../policy'
import {AssignmentFields,PolicyTarget,type PolicyEditorProps} from './route-assignment'
import {exitAssignment,type ExitAssignment} from '@/lib/route-assignment'
import {exitOrder, providesExit, removeExitReferences} from '@/lib/route-selection'
import {
  Button, Checkbox, Collapsible, CollapsibleContent, CollapsibleTrigger, Combobox, ComboboxContent,
  ComboboxEmpty, ComboboxInput, ComboboxItem, ComboboxList, ComboboxTrigger, ComboboxValue,
  Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle, Field, FieldDescription, FieldError,
  FieldLabel, HelpLabel, Label, Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
  ScrollArea, Switch,
} from '@/components/ui'
import {ChooseNode, Header, nodeChoices, nodeLabel, Publish, type Scope} from './publish'
import {State} from './status'
import './route-options.css'

type Props = {scope:Scope}
type ProviderChange = {kind:'stop'|'inherit';node:NetworkNode}
type Editor = ProviderChange | {kind:'add'} | {kind:'edit';node:NetworkNode}

function available(policy:Policy,node:NetworkNode) {
  return !node.revoked && !node.observing && providesExit(policy,node)
}

function summary(order:string[],names:Map<string,NetworkNode>) {
  return order.map(ip=>names.get(ip)?.name ?? ip).join(' → ') || '不使用'
}

function UsageCount({title,users}:{title:string;users:NetworkNode[]}) {
  return users.length ? <Collapsible className="policy-details">
    <CollapsibleTrigger render={<Button variant="link"/>} aria-label={title}>
      {users.length} 台<ChevronRight/>
    </CollapsibleTrigger>
    <CollapsibleContent>{users.map(n=><div key={n.id} className="policy-object">{n.name}
      <small className="micro mono">{n.ip}</small>
    </div>)}</CollapsibleContent>
  </Collapsible> : <>0 台</>
}

export function ExitNodes({scope,settings}:Props & {settings:ReactNode}) {
  const {network,policy} = scope
  const [editor,setEditor] = useState<Editor>()
  const providers = network.nodes.filter(n=>providesExit(policy,n))
  const candidates = network.nodes.filter(n=>!providesExit(policy,n) && !n.revoked && !n.observing)
  const users = new Map<string,{first:NetworkNode[];backup:NetworkNode[]}>()
  for (const node of network.nodes) {
    if (node.revoked || node.observing) continue
    exitOrder(policy,node).forEach((ip,index)=>{
      const items = users.get(ip) ?? {first:[],backup:[]}
      if (index===0) items.first.push(node)
      else items.backup.push(node)
      users.set(ip,items)
    })
  }
  const defaultOn = !!policy.defaults.advanced?.enable_exit_node
  return <>
    <Header title="出口网关" count={providers.length}
      help="首选和备用按使用节点各自的出口顺序统计。仅转发进入 EasyTier 且未匹配路由的流量。"
      note={'网络默认 · '+(defaultOn?'允许提供出口':'不提供出口')}>
      {settings}
      {network.nodes.length>0 && <Button disabled={!candidates.length} onClick={()=>setEditor({kind:'add'})}><Plus/>添加出口</Button>}
    </Header>
    {providers.length ? <div className="table-wrap features-table">
      <Table className="policy-list" aria-label="出口网关">
        <TableHeader><TableRow>{['出口节点','虚拟 IP','首选使用','备用使用','配置来源','节点同步','操作'].map(t=>
          <TableHead key={t}>{t}</TableHead>)}</TableRow></TableHeader>
        <TableBody>{providers.map(node=>{
          const consumers = users.get(node.ip)
          const custom = policy.overrides[node.id]?.advanced?.enable_exit_node!==undefined
          return <TableRow key={node.id} data-result={scope.focus===node.id || undefined}>
            <TableCell data-label="出口节点" data-kind="title"><strong className="resource-name">{node.name}</strong></TableCell>
            <TableCell data-label="虚拟 IP" className="mono">{node.ip}</TableCell>
            <TableCell data-label="首选使用"><UsageCount title={'查看首选 '+node.name+' 的节点'} users={consumers?.first??[]}/></TableCell>
            <TableCell data-label="备用使用"><UsageCount title={'查看备用 '+node.name+' 的节点'} users={consumers?.backup??[]}/></TableCell>
            <TableCell data-label="配置来源" className={custom?'blue':'sub'}>{custom?'单独设置':'继承'}</TableCell>
            <TableCell data-label="节点同步"><State node={node}/></TableCell>
            <TableCell data-label="操作" data-kind="actions"><div className="entity-actions">
              <TableAction action="edit" target={node.name+' 出口'} disabled={network.client_dhcp || !available(policy,node)}
                onClick={()=>setEditor({kind:'edit',node})}/>
              {custom && defaultOn && <TableAction action="inherit" aria-label={'恢复 '+node.name+' 的出口继承'}
                onClick={()=>setEditor({kind:'inherit',node})}/>}
              <TableAction action="disable" aria-label={'停用 '+node.name+' 出口'} onClick={()=>setEditor({kind:'stop',node})}/>
            </div></TableCell>
          </TableRow>
        })}</TableBody>
      </Table>
    </div> : <Empty>
      <EmptyHeader><EmptyMedia variant="icon"><LogOut/></EmptyMedia>
        <EmptyTitle>尚未提供出口</EmptyTitle>
        <EmptyDescription>{!network.nodes.length?'请先接入节点。':'选择能够转发流量的节点，并指定使用该出口的节点。'}</EmptyDescription>
      </EmptyHeader>
      {!network.nodes.length && <Button variant="secondary" onClick={scope.enroll}><Plus/>接入节点</Button>}
    </Empty>}
    {!!network.nodes.length && !candidates.length && <p className="hint interaction-hint">没有其他可添加的托管节点。</p>}
    {network.client_dhcp && <p className="notice interaction-hint">使用出口依赖固定虚拟 IP，请在「常规与地址」中切回控制面分配。</p>}
    {editor && (editor.kind==='add' || editor.kind==='edit' ?
      <GatewayEditor scope={scope} gateway={editor.kind==='edit'?editor.node:undefined} candidates={candidates} onClose={()=>setEditor(undefined)}/> :
      <ProviderEditor scope={scope} editor={editor} onClose={()=>setEditor(undefined)}/>)}
  </>
}

function GatewayEditor({scope,gateway,candidates,onClose}:Props & {
  gateway?:NetworkNode;candidates:NetworkNode[];onClose:()=>void
}) {
  const {policy,network}=scope
  const [id,setId]=useState(gateway?.id??'')
  const [edit,setEdit]=useState<ExitAssignment>({})
  const node=network.nodes.find(n=>n.id===id)
  const base=!node || gateway ? policy : setAdvanced(policy,node.id,{
    enable_exit_node:policy.defaults.advanced?.enable_exit_node ? undefined : true,
  })
  const allocation=node && !network.client_dhcp ? exitAssignment(base,node,network.nodes,edit) : undefined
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
    {network.client_dhcp && <p className="notice">指定出口需要固定虚拟 IP，请先切回控制面分配。</p>}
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

// Stopping a provider and removing it from ordered lists are independent.
// Use the same impact calculation for one gateway and the network default.
function providerImpact(scope:Scope,proposal:Policy,cleanup:boolean) {
  const {network,policy}=scope
  const stopped=new Set(network.nodes.filter(n=>providesExit(policy,n) && !providesExit(proposal,n)).map(n=>n.ip))
  const referenced=(ip:string)=>stopped.has(ip)
  const impacted=network.nodes.filter(n=>exitOrder(proposal,n).some(referenced))
  const inDefaults=exitOrder(proposal).some(referenced)
  const hasReferences=impacted.length>0 || inDefaults
  const draft=cleanup && hasReferences ? removeExitReferences(proposal,stopped) : proposal
  const detail=hasReferences && <p className="notice">
    影响 {impacted.length} 台使用节点{impacted.length?' · '+impacted.map(n=>n.name).join('、'):''}{inDefaults?'，含网络默认出口列表':''}。
    {cleanup?'将同时移除这些出口的引用。':'保留原有出口顺序，使用这些出口的流量可能中断。'}
  </p>
  return {draft,detail}
}

function CleanupChoice({checked,change}:{checked:boolean;change:(checked:boolean)=>void}) {
  return <Label className="route-choice">
    <Checkbox checked={checked} onCheckedChange={change}/>同时清理出口列表中的引用
  </Label>
}

function ProviderEditor({scope,editor,onClose}:Props & {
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

const consumerLabels = {inherit:'继承网络默认',selected:'指定出口',none:'不使用'}
type ConsumerMode = keyof typeof consumerLabels

function exitPreferences(policy:Policy,node?:NetworkNode) {
  const current=exitOrder(policy,node)
  const inherit=node && policy.overrides[node.id]?.advanced?.exit_nodes===undefined
  const initialMode:ConsumerMode=inherit?'inherit':current.length?'selected':'none'
  return {current,initialMode}
}

export function ExitPolicyEditor({scope,node,onTarget,onClose}:PolicyEditorProps) {
  const {policy,network} = scope
  const id = useId()
  const defaults = exitOrder(policy)
  const {current,initialMode}=exitPreferences(policy,node)
  const [mode,setMode] = useState<ConsumerMode>(initialMode)
  const [order,setOrder] = useState(current)
  const choices = (Object.keys(consumerLabels) as ConsumerMode[]).filter(k=>node || k!=='inherit')
    .map(value=>({value,label:consumerLabels[value]}))
  const names = new Map(network.nodes.map(n=>[n.ip,n]))
  const defaultOn=!!policy.defaults.advanced?.enable_exit_node
  const [provide,setProvide]=useState(defaultOn)
  const [cleanup,setCleanup]=useState(false)
  function selectTarget(target?:NetworkNode) {
    const values=exitPreferences(policy,target)
    onTarget(target?.id??'defaults')
    setMode(values.initialMode)
    setOrder(values.current)
    setProvide(defaultOn)
    setCleanup(false)
  }
  const providerChanged=!node && provide!==defaultOn
  const base=providerChanged ? setAdvanced(policy,undefined,{enable_exit_node:provide}) : policy
  const candidates = network.nodes.filter(n=>available(base,n) && n.id!==node?.id && !order.includes(n.ip))
  const choicesByIp = nodeChoices(candidates,undefined)
  const patch = mode==='inherit' ? undefined : mode==='none' ? [] : order
  const orderChanged=mode!==initialMode || (mode==='selected' && JSON.stringify(order)!==JSON.stringify(current))
  const proposal=orderChanged ? setAdvanced(base,node?.id,{exit_nodes:patch}) : base
  const {draft,detail}=providerChanged ? providerImpact(scope,proposal,cleanup) : {draft:proposal,detail:null}
  const next = exitOrder(draft,node)
  const bad = next.filter(ip=>{const target = names.get(ip); return !target || !available(draft,target)})
  const error = mode!=='selected' ? '' : !order.length ? '请选择至少一个出口，或改为「不使用」。' :
    order.some(ip=>!names.has(ip)) ? '存在已移除的出口节点，请先从列表中删除。' :
    order.length>128 ? '最多指定 128 个出口。' : ''
  function move(index:number,delta:number) {
    const reordered = [...order]
    const [entry] = reordered.splice(index,1)
    reordered.splice(index+delta,0,entry)
    setOrder(reordered)
  }
  const before = (initialMode==='inherit'?'继承 · ':'')+summary(current,names)
  const after = (mode==='inherit'?'继承 · ':'')+summary(next,names)
  const warning = bad.length>0 && <p className="notice">以下出口当前不可用，流量可能中断。{summary(bad,names)}</p>
  const changed=providerChanged || orderChanged
  const disabled=!changed || !!error || (!!node && network.client_dhcp)
  return <Publish scope={scope} title="出口网关 · 策略设置" subject={node?nodeLabel(node):'网络默认'} description=""
    facts={[
      ['默认提供出口',providerChanged?(provide?'允许':'不允许'):undefined,defaultOn?'允许':'不允许'],
      ['当前出口',before],['变更后',after],
    ]}
    draft={draft} onClose={onClose} disabled={disabled} stop={providerChanged && !provide}
    confirmLabel="确认发布" reviewDetails={<>{detail}{warning}</>}>
    <PolicyTarget scope={scope} node={node} exit dirty={changed} change={selectTarget}/>
    {!node && <Field>
      <div className="split-line">
        <HelpLabel htmlFor={id+'-provide'} label="默认允许节点提供出口" descriptionId={id+'-provide-help'}
          help="适用于新节点和继承此设置的节点。单独配置的网关保持原设置。"/>
        <Switch id={id+'-provide'} aria-label="默认允许节点提供出口" aria-describedby={id+'-provide-help'}
          checked={provide} onCheckedChange={value=>{setProvide(value);setCleanup(false)}}/>
      </div>
      {detail && <>{detail}<CleanupChoice checked={cleanup} change={setCleanup}/></>}
    </Field>}
    {network.client_dhcp ? <p className="notice">出口顺序需要固定虚拟 IP，请先在「常规与地址」切回控制面分配。</p> : <>
      <Field>
        <HelpLabel htmlFor={id} label="使用策略" descriptionId={id+'-scope'}
          help={(node?'':'新节点和继承默认值的节点按此顺序尝试出口。')+'自动排除节点自身。仅处理已进入 EasyTier 且未匹配路由的流量。接管系统流量还需配置接收网段或主机路由。'}/>
        <Select items={choices} value={mode} onValueChange={v=>{if(v) setMode(v)}}>
          <SelectTrigger id={id} aria-label="使用策略" aria-describedby={id+'-scope'+(node?' '+id+'-help':'')}><SelectValue/></SelectTrigger>
          <SelectContent>{choices.map(c=><SelectItem key={c.value} value={c.value}>{c.label}</SelectItem>)}</SelectContent>
        </Select>
        {node && <FieldDescription id={id+'-help'}>网络默认 · {summary(defaults,names)}</FieldDescription>}
      </Field>
      {mode==='selected' && <>
        <Field data-invalid={!!error}>
          <FieldLabel htmlFor={id+'-add'}>添加出口节点</FieldLabel>
          <Combobox {...choicesByIp} disabled={!candidates.length} onValueChange={n=>{
            if(n && !order.includes(n.ip)) setOrder([...order,n.ip])
          }}>
            <ComboboxTrigger id={id+'-add'} render={<Button variant="outline" type="button"/>} aria-label="添加出口节点"
              aria-describedby={error?id+'-error':undefined}>
              <ComboboxValue placeholder={candidates.length?'请选择出口节点':'没有可添加的出口'}/>
            </ComboboxTrigger>
            <ComboboxContent>
              <ComboboxInput showTrigger={false} aria-label="搜索出口节点" placeholder="搜索名称或虚拟 IP"/>
              <ComboboxEmpty>没有匹配的出口节点</ComboboxEmpty>
              <ComboboxList>{(n:NetworkNode)=><ComboboxItem key={n.id} value={n}>
                {nodeLabel(n)}{n.online?'':' · 离线'}
              </ComboboxItem>}</ComboboxList>
            </ComboboxContent>
          </Combobox>
          {error && <FieldError id={id+'-error'}>{error}</FieldError>}
        </Field>
        {!!order.length && <ScrollArea className="route-selection"><ol>
          {order.map((ip,index)=>{
            const gateway = names.get(ip)
            const label = gateway?.name ?? ip
            return <li key={ip} className="route-exit-row">
              <div className="min-w-0 wrap-anywhere"><strong>{label}</strong>
                <small className="micro mono">{index?'备用 '+index:'首选'} · {ip}</small></div>
              <div className="entity-actions">
                <Button type="button" variant="ghost" size="icon" disabled={!index}
                  aria-label={'上移 '+label} onClick={()=>move(index,-1)}><ArrowUp/></Button>
                <Button type="button" variant="ghost" size="icon" disabled={index===order.length-1}
                  aria-label={'下移 '+label} onClick={()=>move(index,1)}><ArrowDown/></Button>
                <Button type="button" variant="destructive" size="icon"
                  aria-label={'移除 '+label} onClick={()=>setOrder(order.filter(v=>v!==ip))}><X/></Button>
              </div>
            </li>
          })}
        </ol></ScrollArea>}
      </>}
      {warning}
    </>}
  </Publish>
}
