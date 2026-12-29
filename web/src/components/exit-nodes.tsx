import {TableAction} from '@/components/table-action'
import {useId, useState} from 'react'
import {ArrowDown, ArrowUp, ChevronRight, LogOut, Plus, Settings2, X} from 'lucide-react'
import type {NetworkNode} from '../api'
import {setAdvanced, type Policy} from '../policy'
import {exitOrder, providesExit, removeExitReferences} from '@/lib/route-selection'
import {
  Button, Checkbox, Collapsible, CollapsibleContent, CollapsibleTrigger, Combobox, ComboboxContent,
  ComboboxEmpty, ComboboxInput, ComboboxItem, ComboboxList, ComboboxTrigger, ComboboxValue,
  Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle, Field, FieldDescription, FieldError,
  FieldLabel, HelpLabel, Label, Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
  ScrollArea,
} from '@/components/ui'
import {ChooseNode, Header, nodeChoices, nodeLabel, Publish, type Scope} from './publish'
import {State} from './status'
import './route-options.css'

type Props = {scope:Scope}
type Editor = {kind:'defaults'|'add'} | {kind:'stop'|'inherit';node:NetworkNode}

function available(policy:Policy,node:NetworkNode) {
  return !node.revoked && !node.observing && providesExit(policy,node)
}

function summary(order:string[],names:Map<string,NetworkNode>) {
  return order.map(ip=>names.get(ip)?.name ?? ip).join(' → ') || '不使用'
}

export function ExitNodes({scope,consumers,openProviders}:Props & {consumers:boolean; openProviders?:()=>void}) {
  return consumers ? <ExitConsumers scope={scope} openProviders={openProviders}/> : <ExitProviders scope={scope}/>
}

function ExitProviders({scope}:Props) {
  const {network,policy} = scope
  const [editor,setEditor] = useState<Editor>()
  const providers = network.nodes.filter(n=>providesExit(policy,n))
  const candidates = network.nodes.filter(n=>!providesExit(policy,n) && !n.revoked && !n.observing)
  const users = new Map<string, NetworkNode[]>()
  for(const node of network.nodes) {
    for(const ip of exitOrder(policy,node)) {
      const items = users.get(ip) ?? []
      items.push(node)
      users.set(ip,items)
    }
  }
  const defaultOn = !!policy.defaults.advanced?.enable_exit_node
  return <>
    <Header title="出口网关" count={providers.length}
      help="启用后，其他节点可选择通过该网关转发流量。使用节点需单独指定出口顺序。"
      note={'网络默认 · '+(defaultOn?'允许提供出口':'不提供出口')}>
      <Button variant="secondary" aria-label="编辑网络默认提供出口" onClick={()=>setEditor({kind:'defaults'})}><Settings2/>默认提供策略</Button>
      {network.nodes.length>0 && <Button disabled={!candidates.length} onClick={()=>setEditor({kind:'add'})}><Plus/>添加出口</Button>}
    </Header>
    {providers.length ? <div className="table-wrap features-table">
      <Table className="policy-list" aria-label="出口网关">
        <TableHeader><TableRow>{['出口节点','虚拟 IP','使用节点','配置来源','节点同步','操作'].map(t=>
          <TableHead key={t}>{t}</TableHead>)}</TableRow></TableHeader>
        <TableBody>{providers.map(node=>{
          const consumers = users.get(node.ip) ?? []
          const custom = policy.overrides[node.id]?.advanced?.enable_exit_node!==undefined
          return <TableRow key={node.id} data-result={scope.focus===node.id || undefined}>
            <TableCell data-label="出口节点" data-kind="title"><strong className="resource-name">{node.name}</strong></TableCell>
            <TableCell data-label="虚拟 IP" className="mono">{node.ip}</TableCell>
            <TableCell data-label="使用节点">
              {consumers.length ? <Collapsible className="policy-details">
                <CollapsibleTrigger render={<Button variant="link"/>} aria-label={'查看使用 '+node.name+' 的节点'}>
                  {consumers.length} 台<ChevronRight/>
                </CollapsibleTrigger>
                <CollapsibleContent>{consumers.map(n=><div key={n.id} className="policy-object">{n.name}
                  <small className="micro mono">{n.ip}</small>
                </div>)}</CollapsibleContent>
              </Collapsible> : '0 台'}
            </TableCell>
            <TableCell data-label="配置来源" className={custom?'blue':'sub'}>{custom?'单独设置':'继承'}</TableCell>
            <TableCell data-label="节点同步"><State node={node}/></TableCell>
            <TableCell data-label="操作" data-kind="actions"><div className="entity-actions">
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
        <EmptyDescription>{!network.nodes.length?'请先接入节点。':'选择能够转发流量的节点，再为其他节点指定使用顺序。'}</EmptyDescription>
      </EmptyHeader>
      {!network.nodes.length && <Button variant="secondary" onClick={scope.enroll}><Plus/>接入节点</Button>}
    </Empty>}
    {!!network.nodes.length && !candidates.length && <p className="hint interaction-hint">没有其他可添加的托管节点。</p>}
    {network.client_dhcp && <p className="notice interaction-hint">使用出口依赖固定虚拟 IP，请在「常规与地址」中切回控制面分配。</p>}
    {editor && <ProviderEditor scope={scope} editor={editor} candidates={candidates} onClose={()=>setEditor(undefined)}/>}
  </>
}

function ProviderEditor({scope,editor,candidates,onClose}:Props & {
  editor:Editor;candidates:NetworkNode[];onClose:()=>void
}) {
  const {network,policy} = scope
  const [selected,setSelected] = useState('node' in editor ? editor.node.id : '')
  const [cleanup,setCleanup] = useState(false)
  const defaults = !!policy.defaults.advanced?.enable_exit_node
  const [enabled,setEnabled] = useState(defaults)
  const isDefault = editor.kind==='defaults'
  const add = editor.kind==='add'
  const node = network.nodes.find(n=>n.id===selected)
  const inherit = editor.kind==='inherit' || defaults===add
  const next = isDefault ? enabled : inherit ? undefined : add
  const changed = isDefault ? enabled!==defaults : !!node
  const proposal = !changed ? policy : setAdvanced(policy,node?.id,{enable_exit_node:next})
  const stopped = network.nodes.filter(n=>providesExit(policy,n) && !providesExit(proposal,n))
  const stoppedIps = new Set(stopped.map(n=>n.ip))
  const impacted = network.nodes.filter(n=>exitOrder(policy,n).some(ip=>stoppedIps.has(ip)))
  const hasReferences = impacted.length>0 || exitOrder(policy).some(ip=>stoppedIps.has(ip))
  const draft = hasReferences && cleanup ? removeExitReferences(proposal,stoppedIps) : proposal
  const title = isDefault ? '网络默认 · 提供出口' : add ? '添加出口' : editor.kind==='inherit' ? '恢复出口继承' : '停用出口'
  const description = isDefault ? '继承网络默认的节点' : node ? nodeLabel(node) : '所选节点'
  const willProvide = isDefault ? enabled : (next ?? defaults)
  const action = !isDefault && inherit ? '将恢复继承网络默认值，'+(willProvide?'允许转发其他节点的流量。':'不再提供出口。') :
    willProvide?'将允许转发其他节点的流量。':'将不再提供出口。'
  const warning = hasReferences ? (cleanup?'同时从出口列表中删除引用。':'保留已有出口顺序，使用这些出口的流量可能中断。') : ''
  const detail = hasReferences && <p className="notice">影响 {impacted.length} 台使用节点{impacted.length?' · '+impacted.map(n=>n.name).join('、'):''}
    {exitOrder(policy).some(ip=>stoppedIps.has(ip)) && '，含网络默认出口列表'}。</p>
  const cleanupChoice=<Label className="route-choice"><Checkbox checked={cleanup} onCheckedChange={setCleanup}/>同时清理出口列表中的引用</Label>
  return <Publish title={title} scope={scope} subject={description} description={action+warning}
    reviewDetails={hasReferences && <>
      {detail}
      {!isDefault && !add && cleanupChoice}
    </>} disabled={!changed} draft={draft} stop={!willProvide} onClose={onClose}>
    {(isDefault || add) && <>
      {isDefault ? <>
        <Label className="split-line">默认允许节点提供出口<Checkbox checked={enabled} onCheckedChange={setEnabled}/></Label>
        <p className="hint">影响新节点和继承此设置的节点。其他节点仍需单独选择使用哪些出口。</p>
      </> : <>
        <ChooseNode network={{...network,nodes:candidates}} label="出口节点" value={selected} change={setSelected}/>
        <p className="hint">{defaults?'将恢复继承网络默认值。':''}启用后，其他节点可以通过此节点转发流量。</p>
      </>}
      {hasReferences && <>{detail}{cleanupChoice}<p className="hint">{warning}</p></>}
    </>}
  </Publish>
}

function ExitConsumers({scope,openProviders}:Props & {openProviders?:()=>void}) {
  const {network,policy} = scope
  const [editor,setEditor] = useState<{node?:NetworkNode}>()
  const names = new Map(network.nodes.map(n=>[n.ip,n]))
  const defaults = exitOrder(policy)
  const hasAvailable = network.nodes.some(n=>available(policy,n))
  const display = (ip:string)=>{
    const node = names.get(ip)
    return node && available(policy,node) ? <span className="policy-object">{node.name}
      {!node.online && <small className="micro">离线</small>}</span> :
      <span className="policy-object notice">{node?.name ?? ip} · 不可用</span>
  }
  return <>
    <Header title="使用出口" count={network.nodes.length}
      help="进入 EasyTier 且没有匹配路由的外部 IPv4 流量，按顺序使用首个可找到的出口。系统不会修改主机默认路由或检测出口的外网连通性。"
      note={'网络默认 · '+(defaults.length?defaults.length+' 个出口':'不使用')}>
      {!network.client_dhcp && !hasAvailable && openProviders && <Button variant="secondary" onClick={openProviders}>
        前往出口网关添加<ChevronRight/>
      </Button>}
      <Button variant="secondary" data-result={scope.focus==='defaults' || undefined} aria-label="编辑网络默认使用出口" disabled={network.client_dhcp} onClick={()=>setEditor({})}><Settings2/>默认出口顺序</Button>
    </Header>
    {network.client_dhcp && <p className="notice-row mb-4">出口列表依赖固定虚拟 IP。请先在「常规与地址」中切回控制面分配。</p>}
    {!network.client_dhcp && !hasAvailable &&
      <p className="notice-row mb-4">当前还没有可用的出口网关，请先在「出口网关」中添加。</p>}
    {!network.nodes.length ? <Empty>
      <EmptyHeader><EmptyTitle>尚无节点</EmptyTitle></EmptyHeader>
      <Button variant="secondary" onClick={scope.enroll}><Plus/>接入节点</Button>
    </Empty> : <div className="table-wrap features-table">
      <Table className="policy-list" aria-label="使用出口">
        <TableHeader><TableRow>{['节点','首选出口','备用出口','配置来源','节点同步','操作'].map(t=>
          <TableHead key={t}>{t}</TableHead>)}</TableRow></TableHeader>
        <TableBody>{network.nodes.map(node=>{
          const [first,...rest] = exitOrder(policy,node)
          const custom = policy.overrides[node.id]?.advanced?.exit_nodes!==undefined
          return <TableRow key={node.id} data-result={scope.focus===node.id || undefined}>
            <TableCell data-kind="title" data-label="节点"><strong className="resource-name">{node.name}</strong>
              <small className="micro mono">{node.ip}</small></TableCell>
            <TableCell data-label="首选出口">{first ? display(first) : '不使用'}</TableCell>
            <TableCell data-label="备用出口">{rest.length>1 ? <Collapsible className="policy-details">
              <CollapsibleTrigger render={<Button variant="link"/>} aria-label={'查看 '+node.name+' 的备用出口'}>
                {rest.length} 个<ChevronRight/>
              </CollapsibleTrigger>
              <CollapsibleContent>{rest.map(ip=><div key={ip}>{display(ip)}</div>)}</CollapsibleContent>
            </Collapsible> : rest.length ? display(rest[0]) : '—'}</TableCell>
            <TableCell data-label="配置来源" className={custom?'blue':'sub'}>{custom?'单独设置':'继承'}</TableCell>
            <TableCell data-label="节点同步"><State node={node}/></TableCell>
            <TableCell data-label="操作" data-kind="actions">
              <TableAction action="edit" target={node.name+' 使用出口'} disabled={network.client_dhcp}
                onClick={()=>setEditor({node})}/>
            </TableCell>
          </TableRow>
        })}</TableBody>
      </Table>
    </div>}
    {editor && <ConsumerEditor scope={scope} node={editor.node} onClose={()=>setEditor(undefined)}/>}
  </>
}

const consumerLabels = {inherit:'继承网络默认',selected:'指定出口',none:'不使用'}
type ConsumerMode = keyof typeof consumerLabels

function ConsumerEditor({scope,node,onClose}:Props & {node?:NetworkNode;onClose:()=>void}) {
  const {policy,network} = scope
  const id = useId()
  const defaults = exitOrder(policy)
  const current = exitOrder(policy,node)
  const original = node ? policy.overrides[node.id]?.advanced?.exit_nodes : policy.defaults.advanced?.exit_nodes
  const initialMode = node && original===undefined ? 'inherit' : current.length?'selected':'none'
  const [mode,setMode] = useState<ConsumerMode>(initialMode)
  const [order,setOrder] = useState(current)
  const choices = (Object.keys(consumerLabels) as ConsumerMode[]).filter(k=>node || k!=='inherit')
    .map(value=>({value,label:consumerLabels[value]}))
  const names = new Map(network.nodes.map(n=>[n.ip,n]))
  const candidates = network.nodes.filter(n=>available(policy,n) && n.id!==node?.id && !order.includes(n.ip))
  const choicesByIp = nodeChoices(candidates,undefined)
  const patch = mode==='inherit' ? undefined : mode==='none' ? [] : order
  const draft = setAdvanced(policy,node?.id,{exit_nodes:patch})
  const next = exitOrder(draft,node)
  const bad = next.filter(ip=>{const target = names.get(ip); return !target || !available(policy,target)})
  const changed = mode!==initialMode || (mode==='selected' && JSON.stringify(order)!==JSON.stringify(current))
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
  return <Publish scope={scope} title={(node?.name ?? '网络默认')+' · 使用出口'}
    description="" facts={[['当前出口',before],['变更后',after]]}
    draft={draft} onClose={onClose} disabled={!changed || !!error} reviewDetails={warning}>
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
  </Publish>
}
