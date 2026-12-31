import {useId,useRef,useState} from 'react'
import {forwardingSource} from '@/lib/forwarding'
import {DiscardPrompt} from '@/components/draft-guard'
import type {Scope} from '@/components/policy-scope'
import {nodeLabel} from '@/components/resource-fields'
import {X} from 'lucide-react'
import type {NetworkNode} from '@/api'
import type {Assignment,AssignmentState} from '@/lib/route-assignment'
import {
  Badge, Button, Combobox, ComboboxContent, ComboboxEmpty, ComboboxInput, ComboboxItem, ComboboxList,
  ComboboxTrigger, Field, FieldError, FieldLabel, HelpLabel, Select, SelectContent, SelectItem,
  SelectTrigger, SelectValue,
} from '@/components/ui'
import './route-options.css'

export type PolicyEditorProps={
  scope:Scope
  node?:NetworkNode
  onTarget:(id:string)=>void
  onClose:()=>void
}

export function PolicyTarget({scope,node,exit=false,dirty,change}:{
  scope:Scope;node?:NetworkNode;exit?:boolean;dirty:boolean;change:(next?:NetworkNode)=>void
}) {
  const id=useId()
  const [pending,setPending]=useState<{node?:NetworkNode}>()
  const {network,policy}=scope
  if (!network.nodes.length) return null
  const byId=new Map(network.nodes.map(n=>[n.id,n]))
  const label=(key:string)=>key==='defaults'?'网络默认':nodeLabel(byId.get(key)!)
  const value=node?.id??'defaults'
  return <Field>
    <HelpLabel htmlFor={id} label="配置对象" descriptionId={id+'-help'}
      help="网络默认适用于新节点和继承默认策略的节点。选中单个节点后，只修改该节点的策略。"/>
    <Combobox items={['defaults',...byId.keys()]} value={value} itemToStringLabel={label}
      filter={(key,query)=>label(key).toLowerCase().includes(query.trim().toLowerCase())}
      onValueChange={key=>{
        if (!key || key===value) return
        const next=byId.get(key)
        if (dirty) setPending({node:next})
        else change(next)
      }}>
      <ComboboxTrigger id={id} render={<Button type="button" variant="outline"/>}
        aria-label="配置对象" aria-describedby={id+'-help'}>
        <span className="truncate">{label(value)}</span>
      </ComboboxTrigger>
      <ComboboxContent className="policy-target-options">
        <ComboboxInput aria-label="搜索配置对象" placeholder="搜索节点名称或虚拟 IP" showTrigger={false}/>
        <ComboboxEmpty>没有匹配的节点</ComboboxEmpty>
        <ComboboxList>{(key:string)=>{
          const item=byId.get(key)
          if (!item) return <ComboboxItem key={key} value={key}>网络默认</ComboboxItem>
          const own=policy.overrides[key]?.advanced
          const source=exit ? (own?.exit_nodes===undefined?'继承':'单独设置') : forwardingSource('manual',own)
          return <ComboboxItem key={key} value={key} aria-label={item.name}>
            <span className="min-w-0 truncate">{item.name}<small className="micro mono">{item.ip}</small></span>
            <small className="ml-auto shrink-0">{source}</small>
          </ComboboxItem>
        }}</ComboboxList>
      </ComboboxContent>
    </Combobox>
    {pending && <DiscardPrompt cancel={()=>setPending(undefined)}
      description={'切换到「'+(pending.node?.name??'网络默认')+'」将丢弃「'+(node?.name??'网络默认')+'」未保存的修改。'}
      discard={()=>{setPending(undefined);change(pending.node)}}/>}
  </Field>
}

type Props={
  kind:'route'|'exit'
  candidates:NetworkNode[]
  selected:NetworkNode[]
  selection:AssignmentState
  mixed:boolean
  error:string
  change:(value:Assignment|undefined)=>void
}

export function AssignmentFields({kind,candidates,selection,selected,mixed,error,change}:Props) {
  const id=useId()
  const trigger=useRef<HTMLButtonElement>(null)
  const route=kind==='route'
  const label=route?'接收节点':'使用节点'
  const scope=route?'接收范围':'使用范围'
  const modes:{value:AssignmentState['mode'];label:string}[]=[
    {value:'all',label:'全部节点'},
    {value:'selected',label:'指定节点'},
    {value:'none',label:route?'不接收':'暂不分配'},
  ]
  if (mixed) modes.unshift({value:'mixed',label:'保留现有策略'})
  const byId=new Map(candidates.map(n=>[n.id,n]))
  const ids=selected.map(n=>n.id)
  const update=(ids:string[])=>change({mode:'selected',ids})
  const allSelected=ids.length===candidates.length
  const help=route?'排除网关自身、仅观察、已撤权和未启用 TUN 的节点。排除路由时仅自动接收本控制面管理的通告。手填网段和 VPN 回程路由单独保留。':
    '自动排除出口自身、仅观察和已撤权节点。已有其他出口时，新出口默认排在最后。'
  return <>
    <Field>
      <HelpLabel htmlFor={id} label={scope} descriptionId={id+'-help'}
        help={help+'「全部节点」包括后续继承网络默认的新节点。「指定节点」仅分配给选中的节点。'}/>
      <Select<AssignmentState['mode']> items={modes} value={selection.mode} onValueChange={mode=>{
        if (!mode || mode===selection.mode) return
        change(mode==='mixed'?undefined:{mode,ids:mode==='selected' && selection.mode==='mixed'?ids:[]})
      }}>
        <SelectTrigger id={id} aria-label={scope} aria-describedby={id+'-help'+(selection.mode==='mixed'?' '+id+'-mixed':'')+(error?' '+id+'-error':'')}><SelectValue/></SelectTrigger>
        <SelectContent>{modes.map(m=><SelectItem key={m.value} value={m.value}>{m.label}</SelectItem>)}</SelectContent>
      </Select>
      {selection.mode==='mixed' && <p className="hint" id={id+'-mixed'}>
        当前{label} {ids.length} 台。继承网络默认策略的新节点也会{route?'接收此路由':'使用此出口'}。
      </p>}
    </Field>
    {selection.mode==='selected' && <Field data-invalid={!!error}>
      <div className="split-line assignment-heading">
        <FieldLabel htmlFor={id+'-nodes'}>{label}</FieldLabel>
        <div className="flex items-center gap-2">
          <small>已选 {ids.length} / {candidates.length}</small>
          {!!candidates.length && <Button type="button" variant="link" size="sm" onClick={()=>
            update(allSelected?[]:candidates.map(n=>n.id))}>{allSelected?'清空':'全选'}</Button>}
        </div>
      </div>
      <Combobox<string,true> multiple items={candidates.map(n=>n.id)} value={ids} onValueChange={update}
        itemToStringLabel={key=>byId.get(key)?.name??key}
        filter={(key,q)=>{
          const n=byId.get(key)
          return !!n && (n.name+' '+n.ip).toLowerCase().includes(q.trim().toLowerCase())
        }}>
        <div className="tag-select assignment-select">
          <ComboboxTrigger id={id+'-nodes'} ref={trigger} render={<Button type="button" variant="outline"/>}
            aria-label={label} aria-invalid={!!error} aria-describedby={error?id+'-error':undefined}>
            <span className="sr-only">{selected.map(n=>n.name).join('、') || '未选择节点'}</span>
          </ComboboxTrigger>
          <div className="tag-select-values">
            {!ids.length && <span className="muted">选择{label}</span>}
            {selected.slice(0,2).map(n=><Badge key={n.id} variant="outline">
              <span className="truncate">{n.name}</span>
              <Button type="button" variant="ghost" size="icon-xs" aria-label={'移除 '+n.name}
                onClick={()=>{update(ids.filter(key=>key!==n.id));trigger.current?.focus({preventScroll:true})}}><X/></Button>
            </Badge>)}
            {ids.length>2 && <Badge variant="outline">+{ids.length-2}</Badge>}
          </div>
        </div>
        <ComboboxContent>
          <ComboboxInput aria-label={'搜索'+label} placeholder="搜索节点名称或虚拟 IP" showTrigger={false}/>
          <ComboboxEmpty>没有匹配的节点</ComboboxEmpty>
          <ComboboxList>{(key:string)=>{
            const node=byId.get(key)!
            return <ComboboxItem key={key} value={key} aria-label={node.name}>
              <span className="truncate">{node.name}</span><small className="mono">{node.ip}</small>
            </ComboboxItem>
          }}</ComboboxList>
        </ComboboxContent>
      </Combobox>
    </Field>}
    {error && <FieldError id={id+'-error'}>{error}</FieldError>}
  </>
}
