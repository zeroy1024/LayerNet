import {TableAction} from '@/components/table-action'
import {useId, useState} from 'react'
import {ChevronRight, Plus, Search, Settings2} from 'lucide-react'
import type {NetworkNode} from '../api'
import {effectiveSettings, setAdvanced, type Advanced, type Policy} from '../policy'
import {forwardingSource} from '@/lib/forwarding'
import {routeCidrError} from '@/lib/network-fields'
import {receiveLabels, receiveMode, receivePatch, receives, type ReceiveMode} from '@/lib/route-selection'
import {
  Button, Checkbox, Collapsible, CollapsibleContent, CollapsibleTrigger, Empty, EmptyHeader,
  EmptyTitle, Field, FieldDescription, FieldError, HelpLabel, FieldLegend, FieldSet,
  InputGroup, InputGroupAddon, InputGroupInput, Label,
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow, Textarea,
  ScrollArea,
} from '@/components/ui'
import {Header, Publish, type Scope} from './publish'
import {State} from './status'
import './route-options.css'

function summary(policy:Policy, settings?:Advanced) {
  const mode = receiveMode(settings)
  if (mode!=='selected') return receiveLabels[mode]
  const ids = new Set(settings?.route_ids)
  const labels = policy.routes.filter(r=>ids.has(r.id)).map(r=>r.name + (r.enabled?'':'（已停用）'))
  if (ids.size>labels.length) labels.push((ids.size-labels.length)+' 条路由已失效')
  return receiveLabels[mode]+' · '+[...labels,...(settings?.routes ?? [])].join('、')
}

function SubnetRanges({routes,extra=[],label}:{routes:Policy['routes'];extra?:string[];label:string}) {
  if(!routes.length && !extra.length) return <>0 条</>
  return <Collapsible className="policy-details">
    <CollapsibleTrigger render={<Button variant="link"/>} aria-label={label}>
      {routes.length+extra.length} 条<ChevronRight/>
    </CollapsibleTrigger>
    <CollapsibleContent>
      {routes.map(r=><div key={r.id} className="policy-object">{r.name}
        <small className="micro mono">{r.mapped_cidr ?? r.cidr}</small></div>)}
      {extra.map(c=><div key={c} className="policy-object">额外网段<small className="micro mono">{c}</small></div>)}
    </CollapsibleContent>
  </Collapsible>
}

export function RouteReceive({scope}:{scope:Scope}) {
  const {network,policy} = scope
  const [editor,setEditor] = useState<{node?:NetworkNode}>()
  const [query,setQuery] = useState('')
  const terms = query.toLowerCase().trim().split(/\s+/)
  const nodes = network.nodes.filter(n=>terms.every(term=>[n.name,n.ip].some(s=>s.toLowerCase().includes(term))))
  const vpn = policy.vpn_networks?.filter(n=>n.enabled) ?? []
  const defaults = policy.defaults.advanced
  return <>
    <Header title="路由接收" count={network.nodes.length}
      help={'预计接收包含已启用的子网路由和额外网段，排除节点自身发布的路由。访问权限由防火墙控制。'+
        (vpn.length?'VPN 回程路由由系统单独下发，不计入预计接收。启用独立 VPN 后，只自动接收此控制面管理的子网。':'')}
      note={'网络默认 · '+receiveLabels[receiveMode(defaults)]}>
      {network.nodes.length>0 && <InputGroup className="resource-search">
        <InputGroupAddon align="inline-start"><Search/></InputGroupAddon>
        <InputGroupInput aria-label="搜索接收节点" placeholder="搜索节点、虚拟 IP" type="search"
          value={query} onChange={e=>setQuery(e.target.value)}/>
      </InputGroup>}
      <Button variant="secondary" onClick={()=>setEditor({})}><Settings2/>编辑网络默认</Button>
    </Header>
    {!nodes.length ? <Empty>
      <EmptyHeader><EmptyTitle>{network.nodes.length?'没有匹配的节点':'尚无节点'}</EmptyTitle></EmptyHeader>
      {network.nodes.length ? <Button variant="secondary" onClick={()=>setQuery('')}>清除搜索</Button> :
        <Button variant="secondary" onClick={scope.enroll}><Plus/>接入节点</Button>}
    </Empty> : <div className="table-wrap features-table">
      <Table className="policy-list" aria-label="路由接收">
        <TableHeader><TableRow>{['节点','发布路由','接收策略','预计接收','配置来源','节点同步','操作'].map(label=>
          <TableHead key={label}>{label}</TableHead>)}</TableRow></TableHeader>
        <TableBody>{nodes.map(node=>{
          const settings = effectiveSettings(policy,node.id).advanced
          const source = forwardingSource('manual',policy.overrides[node.id]?.advanced)
          const published = policy.routes.filter(r=>r.enabled && r.node_id===node.id)
          const selected = policy.routes.filter(r=>receives(policy,node,r))
          const ranges = new Set(selected.map(r=>r.mapped_cidr ?? r.cidr))
          const extra = settings?.enable_manual_routes ? settings.routes?.filter(c=>!ranges.has(c)) ?? [] : []
          const unavailable = node.revoked || node.observing
          return <TableRow key={node.id} data-result={scope.focus===node.id || undefined}>
            <TableCell data-kind="title" data-label="节点"><strong className="resource-name">{node.name}</strong>
              <small className="micro mono">{node.ip}</small></TableCell>
            <TableCell data-label="发布路由">
              <SubnetRanges routes={published} label={'查看 '+node.name+' 的发布路由'}/>
            </TableCell>
            <TableCell data-label="接收策略">{receiveLabels[receiveMode(settings)]}</TableCell>
            <TableCell data-label="预计接收">
              {unavailable ? '暂停下发' : settings?.no_tun ? '无 TUN' :
                <SubnetRanges routes={selected} extra={extra} label={'查看 '+node.name+' 的预计接收网段'}/>}
            </TableCell>
            <TableCell data-label="配置来源" className={source==='继承'?'sub':'blue'}>{source}</TableCell>
            <TableCell data-label="节点同步"><State node={node}/></TableCell>
            <TableCell data-kind="actions" data-label="操作">
              <TableAction action="edit" target={node.name+' 路由接收'} onClick={()=>setEditor({node})}/>
            </TableCell>
          </TableRow>
        })}</TableBody>
      </Table>
    </div>}
    {!!vpn.length && <Collapsible className="mt-3">
      <CollapsibleTrigger type="button">系统维护 · VPN 回程路由 {vpn.length} 条<ChevronRight/></CollapsibleTrigger>
      <CollapsibleContent>
        {vpn.map(n=><p key={n.id} className="hint">{n.name} · {n.cidr}</p>)}
      </CollapsibleContent>
    </Collapsible>}
    {editor && <ReceiveEditor node={editor.node} scope={scope} onClose={()=>setEditor(undefined)}/>}
  </>
}

function ReceiveEditor({scope,node,onClose}:{scope:Scope;node?:NetworkNode;onClose:()=>void}) {
  const {policy} = scope
  const id = useId()
  const own = node ? policy.overrides[node.id]?.advanced : policy.defaults.advanced
  const current = node ? effectiveSettings(policy,node.id).advanced : own
  const source = forwardingSource('manual',own)
  const initialMode = node && source==='继承' ? 'inherit' : receiveMode(current)
  const [mode,setMode] = useState<ReceiveMode>(initialMode)
  const [ids,setIds] = useState(current?.route_ids ?? [])
  const [text,setText] = useState(current?.routes?.join('\n') ?? '')
  const [search,setSearch] = useState('')
  const extras = text.split(/[,，\s]+/).filter(Boolean)
  const [advanced,setAdvancedOpen] = useState(!!extras.length)
  const choices = (Object.keys(receiveLabels) as ReceiveMode[]).filter(k=>node || k!=='inherit')
    .map(value=>({value,label:receiveLabels[value]}))
  const routes = policy.routes.filter(r=>r.node_id!==node?.id)
  const missing = ids.filter(key=>!routes.some(r=>r.id===key))
  const visible = routes.filter(r=>[r.name,r.cidr,r.mapped_cidr ?? ''].join(' ').toLowerCase().includes(search.trim().toLowerCase()))
  const active = routes.filter(r=>r.enabled && ids.includes(r.id))
  const invalid = extras.map(c=>routeCidrError(c)).find(Boolean)
  const duplicate = active.find(r=>extras.includes(r.mapped_cidr ?? r.cidr))
  const size = ids.length + extras.length
  const error = mode!=='selected' ? '' : invalid ||
    (missing.length ? '存在已失效的路由引用，请移除后再保存。' :
     extras.length!==new Set(extras).size ? '额外网段不能重复。' :
     duplicate ? '额外网段与已选的「'+duplicate.name+'」重复，请保留其中一项。' :
     size>128 ? '子网路由和额外网段合计最多 128 项。' :
     !size ? '请选择子网或填写额外网段。如需全部排除，请选择「不接收」。':'')
  const changed = mode!==initialMode || (mode==='selected' && (
    ids.length!==(current?.route_ids?.length ?? 0) || ids.some(key=>!current?.route_ids?.includes(key)) ||
    JSON.stringify(extras)!==JSON.stringify(current?.routes ?? [])))
  const draft = setAdvanced(policy,node?.id,receivePatch(mode,ids,extras))
  const next = node ? effectiveSettings(draft,node.id).advanced : draft.defaults.advanced
  const label = node?.name ?? '网络默认'
  const before = (initialMode==='inherit' ? '继承网络默认 · ':'')+summary(policy,current)
  const after = (mode==='inherit' ? '继承网络默认 · ':'')+summary(draft,next)
  const paused = mode==='selected' && active.length+missing.length<ids.length
  const removed = mode!=='selected' && !!(own?.routes?.length || own?.route_ids?.length)
  const vpn = policy.vpn_networks?.filter(n=>n.enabled) ?? []

  return <Publish scope={scope} title={label+' · 路由接收'} draft={draft} description=""
    facts={[['当前接收',before],['变更后',after]]}
    onClose={onClose} disabled={!changed || !!error}
    reviewDetails={removed && <p className="notice">将清除先前单独设置的路由选择和额外网段。</p>}>
    <Field>
      <HelpLabel htmlFor={id} label="接收策略" descriptionId={id+'-mode'}
        help={(node?'':'适用于新节点和继承默认策略的节点。')+(mode==='inherit' ? '网络默认策略变化时，此节点会同步更新。' :
          mode==='all' ? '接收其他节点发布的子网，包括以后新增的路由。' :
          mode==='selected' ? '只接收勾选的子网和额外网段，自动排除本节点发布的路由。' :
          '不安装自动学习的子网路由，节点间的虚拟 IP 连接保留。')}/>
      <Select items={choices} value={mode} onValueChange={value=>{if(value) setMode(value)}}>
        <SelectTrigger id={id} aria-label="接收策略" aria-describedby={id+'-mode'+(node?' '+id+'-help':'')}><SelectValue/></SelectTrigger>
        <SelectContent>{choices.map(c=><SelectItem key={c.value} value={c.value}>{c.label}</SelectItem>)}</SelectContent>
      </Select>
      {node && <FieldDescription id={id+'-help'}>网络默认 · {summary(policy,policy.defaults.advanced)}</FieldDescription>}
    </Field>
    {node && source==='部分覆盖' && <p className="notice">当前接收模式和网段列表中有一项来自网络默认。修改后按所选策略统一保存，也可以恢复继承。</p>}
    {mode==='selected' ? <>
      <FieldSet className="min-w-0 gap-2" aria-describedby={error?id+'-error':undefined}>
        <FieldLegend>选择接收的子网路由 · {ids.length}</FieldLegend>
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
            <Checkbox checked={ids.includes(r.id)} aria-label={r.name} disabled={!r.enabled && !current?.route_ids?.includes(r.id)}
              onCheckedChange={checked=>setIds(prev=>checked?[...prev,r.id]:prev.filter(v=>v!==r.id))}/>
            <span className="min-w-0 wrap-anywhere">{r.name}{!r.enabled && <span className="muted"> · 已停用</span>}
              <small className="micro mono">{r.mapped_cidr ?? r.cidr}</small>
            </span>
          </Label>)}
          {!visible.length && <p className="hint">{search?'没有匹配的路由。':'当前没有其他节点发布的子网。可在高级设置中填写额外网段。'}</p>}
        </ScrollArea>
        {paused && <p className="notice">已停用的路由保留选择，重新启用时自动恢复接收。</p>}
      </FieldSet>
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
      </Collapsible>
      {error && <FieldError id={id+'-error'}>{error}</FieldError>}
    </> : null}
    {removed && changed && <p className="notice">将清除先前单独设置的路由选择和额外网段。</p>}
    {!!vpn.length && <p className="hint">系统另行维护 VPN 回程路由 · {vpn.map(n=>n.cidr).join('、')}</p>}
    {current?.no_tun && <p className="notice">此节点未启用 TUN，系统不会安装子网路由。</p>}
  </Publish>
}
