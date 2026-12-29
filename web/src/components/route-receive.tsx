import {useId, useState} from 'react'
import {ChevronRight, Search} from 'lucide-react'
import type {NetworkNode} from '../api'
import {effectiveSettings, setAdvanced, type Advanced, type Policy} from '../policy'
import {forwardingSource} from '@/lib/forwarding'
import {routeCidrError} from '@/lib/network-fields'
import {receiveLabels, receiveMode, receivePatch, type ReceiveMode} from '@/lib/route-selection'
import {
  Checkbox, Collapsible, CollapsibleContent, CollapsibleTrigger, Field, FieldDescription, FieldError, HelpLabel, FieldLegend, FieldSet,
  InputGroup, InputGroupAddon, InputGroupInput, Label,
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
  Textarea, ScrollArea,
} from '@/components/ui'
import {Publish,nodeLabel} from './publish'
import {PolicyTarget,type PolicyEditorProps} from './route-assignment'
import './route-options.css'

function summary(policy:Policy, settings?:Advanced) {
  const mode = receiveMode(settings)
  if (mode!=='selected' && mode!=='except') return receiveLabels[mode]
  const ids = new Set(mode==='except'?settings?.excluded_route_ids:settings?.route_ids)
  const labels = policy.routes.filter(r=>ids.has(r.id)).map(r=>r.name + (r.enabled?'':'（已停用）'))
  if (ids.size>labels.length) labels.push((ids.size-labels.length)+' 条路由已失效')
  return receiveLabels[mode]+' · '+[...labels,...(mode==='except'?[]:settings?.routes ?? [])].join('、')
}

function reception(policy:Policy,node?:NetworkNode) {
  const own=node ? policy.overrides[node.id]?.advanced : policy.defaults.advanced
  const current=node ? effectiveSettings(policy,node.id).advanced : own
  const source=forwardingSource('manual',own)
  const initialMode:ReceiveMode=node && source==='继承' ? 'inherit' : receiveMode(current)
  return {own,current,source,initialMode}
}

export function ReceiveEditor({scope,node,onTarget,onClose}:PolicyEditorProps) {
  const {policy}=scope
  const id=useId()
  const {own,current,source,initialMode}=reception(policy,node)
  const [mode,setMode] = useState<ReceiveMode>(initialMode)
  const [included,setIncluded]=useState(current?.route_ids ?? [])
  const [excluded,setExcluded]=useState(current?.excluded_route_ids ?? [])
  const excluding=mode==='except'
  const [ids,setIds]=excluding ? [excluded,setExcluded] as const : [included,setIncluded] as const
  const [text,setText] = useState(current?.routes?.join('\n') ?? '')
  const [search,setSearch] = useState('')
  const extras = text.split(/[,，\s]+/).filter(Boolean)
  const [advanced,setAdvancedOpen] = useState(!!extras.length)
  function selectTarget(target?:NetworkNode) {
    const values=reception(policy,target)
    onTarget(target?.id??'defaults')
    setMode(values.initialMode)
    setIncluded(values.current?.route_ids??[])
    setExcluded(values.current?.excluded_route_ids??[])
    setText(values.current?.routes?.join('\n')??'')
    setAdvancedOpen(!!values.current?.routes?.length)
    setSearch('')
  }
  const choices = (Object.keys(receiveLabels) as ReceiveMode[]).filter(k=>node || k!=='inherit')
    .map(value=>({value,label:receiveLabels[value]}))
  const routes = policy.routes.filter(r=>r.node_id!==node?.id)
  const missing = ids.filter(key=>!routes.some(r=>r.id===key))
  const visible = routes.filter(r=>[r.name,r.cidr,r.mapped_cidr ?? ''].join(' ').toLowerCase().includes(search.trim().toLowerCase()))
  const active = routes.filter(r=>r.enabled && ids.includes(r.id))
  const invalid = extras.map(c=>routeCidrError(c)).find(Boolean)
  const duplicate = active.find(r=>extras.includes(r.mapped_cidr ?? r.cidr))
  const size = ids.length + extras.length
  const error = excluding ? (!ids.length?'请选择需要排除的路由。':ids.length>128?'最多排除 128 条路由。':'') :
    mode!=='selected' ? '' : invalid ||
    (missing.length ? '存在已失效的路由引用，请移除后再保存。' :
     extras.length!==new Set(extras).size ? '额外网段不能重复。' :
     duplicate ? '额外网段与已选的「'+duplicate.name+'」重复，请保留其中一项。' :
     size>128 ? '子网路由和额外网段合计最多 128 项。' :
     !size ? '请选择子网或填写额外网段。如需全部排除，请选择「不接收」。':'')
  const changed = mode!==initialMode || (excluding && (ids.length!==current?.excluded_route_ids?.length ||
    ids.some(key=>!current?.excluded_route_ids?.includes(key)))) || (mode==='selected' && (
    ids.length!==(current?.route_ids?.length ?? 0) || ids.some(key=>!current?.route_ids?.includes(key)) ||
    JSON.stringify(extras)!==JSON.stringify(current?.routes ?? [])))
  const draft = changed ? setAdvanced(policy,node?.id,receivePatch(mode,ids,extras)) : policy
  const next = node ? effectiveSettings(draft,node.id).advanced : draft.defaults.advanced
  const before = (initialMode==='inherit' ? '继承网络默认 · ':'')+summary(policy,current)
  const after = (mode==='inherit' ? '继承网络默认 · ':'')+summary(draft,next)
  const paused = mode==='selected' && active.length+missing.length<ids.length
  const removed = (mode!=='selected' && !!(own?.routes?.length || own?.route_ids?.length)) ||
    (!excluding && !!own?.excluded_route_ids?.length)
  const vpn = policy.vpn_networks?.filter(n=>n.enabled) ?? []

  return <Publish scope={scope} title="子网路由 · 策略设置" subject={node?nodeLabel(node):'网络默认'} draft={draft} description=""
    facts={[['当前接收',before],['变更后',after]]}
    onClose={onClose} disabled={!changed || !!error}
    reviewDetails={removed && <p className="notice">将清除先前单独设置的接收列表、排除项或额外网段。</p>}>
    <PolicyTarget scope={scope} node={node} dirty={changed} change={selectTarget}/>
    <Field>
      <HelpLabel htmlFor={id} label="接收策略" descriptionId={id+'-mode'}
        help={(node?'':'适用于新节点和继承默认策略的节点。')+(mode==='inherit' ? '网络默认策略变化时，此节点会同步更新。' :
          mode==='all' ? '接收其他节点发布的子网，包括以后新增的路由。' :
          excluding ? '自动接收本控制面之后新增的路由，仅跳过勾选的路由和自身发布的路由。' :
          mode==='selected' ? '只接收勾选的子网和额外网段，自动排除本节点发布的路由。' :
          '不安装自动学习的子网路由，节点间的虚拟 IP 连接保留。')}/>
      <Select items={choices} value={mode} onValueChange={value=>{if(value) setMode(value)}}>
        <SelectTrigger id={id} aria-label="接收策略" aria-describedby={id+'-mode'+(node?' '+id+'-help':'')}><SelectValue/></SelectTrigger>
        <SelectContent>{choices.map(c=><SelectItem key={c.value} value={c.value}>{c.label}</SelectItem>)}</SelectContent>
      </Select>
      {node && <FieldDescription id={id+'-help'}>网络默认 · {summary(policy,policy.defaults.advanced)}</FieldDescription>}
    </Field>
    {node && (node.revoked || node.observing) && <p className="notice">该节点已撤权或仅观察，当前暂停下发。</p>}
    {node && source==='部分覆盖' && <p className="notice">当前接收模式和网段列表中有一项来自网络默认。修改后按所选策略统一保存，也可以恢复继承。</p>}
    {mode==='selected' || excluding ? <>
      <FieldSet className="min-w-0 gap-2" aria-describedby={error?id+'-error':undefined}>
        <FieldLegend>{excluding?'选择排除的子网路由':'选择接收的子网路由'} · {ids.length}</FieldLegend>
        {routes.length>8 && <InputGroup>
          <InputGroupAddon align="inline-start"><Search/></InputGroupAddon>
          <InputGroupInput aria-label="筛选子网路由" type="search" placeholder="搜索路由名称或网段"
            value={search} onChange={e=>setSearch(e.target.value)}/>
        </InputGroup>}
        <ScrollArea className="route-selection">
          {missing.map(key=><Label key={key} className="route-choice">
            <Checkbox checked aria-label={'已失效的路由 '+key} onCheckedChange={()=>setIds(prev=>prev.filter(v=>v!==key))}/>
            <span className="notice">已失效的路由<small className="micro mono">{key}</small></span>
          </Label>)}
          {visible.map(r=><Label key={r.id} className="route-choice">
            <Checkbox checked={ids.includes(r.id)} aria-label={r.name} disabled={!excluding && !r.enabled && !current?.route_ids?.includes(r.id)}
              onCheckedChange={checked=>setIds(prev=>checked?[...prev,r.id]:prev.filter(v=>v!==r.id))}/>
            <span className="min-w-0 wrap-anywhere">{r.name}{!r.enabled && <span className="muted"> · 已停用</span>}
              <small className="micro mono">{r.mapped_cidr ?? r.cidr}</small>
            </span>
          </Label>)}
          {!visible.length && <p className="hint">{search?'没有匹配的路由。':'当前没有其他节点发布的子网。'}</p>}
        </ScrollArea>
        {paused && <p className="notice">已停用的路由保留选择，重新启用时自动恢复接收。</p>}
      </FieldSet>
      {excluding ? <p className="notice">排除项生效时只自动接收本控制面管理的通告，未纳管节点的动态通告不会自动加入。</p> :
      <Collapsible open={advanced} onOpenChange={setAdvancedOpen}>
        <CollapsibleTrigger type="button">高级设置<ChevronRight/></CollapsibleTrigger>
        <CollapsibleContent>
          <Field className="pt-3" data-invalid={!!invalid || !!duplicate || extras.length!==new Set(extras).size}>
            <HelpLabel htmlFor={id+'-extra'} label="额外网段" descriptionId={id+'-extra-note'}
              help="每行一个 IPv4 网段。手填网段不随子网映射或启停变化。"/>
            <Textarea id={id+'-extra'} value={text} onChange={e=>setText(e.target.value)} placeholder="172.28.64.0/24"
              aria-describedby={id+'-extra-note'+(error?' '+id+'-error':'')}/>
          </Field>
        </CollapsibleContent>
      </Collapsible>}
      {error && <FieldError id={id+'-error'}>{error}</FieldError>}
    </> : null}
    {removed && changed && <p className="notice">将清除先前单独设置的接收列表、排除项或额外网段。</p>}
    {!!vpn.length && <p className="hint">系统维护的 VPN 回程路由 · {vpn.map(n=>n.name+' '+n.cidr).join('、')}</p>}
    {current?.no_tun && <p className="notice">此节点未启用 TUN，系统不会安装子网路由。</p>}
  </Publish>
}
