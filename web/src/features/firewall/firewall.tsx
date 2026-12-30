import {ReviewChanges, type ReviewFact} from '@/components/review'
import {Actions, TableAction} from '@/components/table-action'
import {DraftGuard} from '@/components/draft-guard'
import {useId, useRef, useState, type FormEvent} from 'react'
import {addressNumber} from '@/lib/network-fields'
import {
  addressListError, addressLookup, allowsPorts, hiddenBy, objectIdOf, objectRef,
  parseAddresses, portsError, PROTOCOL_LABELS, protocolLabel, protocolsError, resolveObjects,
  ruleProtocols, sortProtocols, transport, uncoveredEntrances,
} from '@/lib/firewall'
import {preventRepeat} from '@/hooks/use-review-step'
import {DndContext, closestCenter, KeyboardSensor, PointerSensor, useDndContext, useSensor, useSensors} from '@dnd-kit/core'
import {SortableContext, arrayMove, useSortable, sortableKeyboardCoordinates, verticalListSortingStrategy} from '@dnd-kit/sortable'
import {CSS} from '@dnd-kit/utilities'
import {
  Circle, CircleAlert, ChevronRight, ListChecks, Plus, RotateCcw, Search, ShieldCheck, X,
} from 'lucide-react'
import {message} from '@/api'
import {policyApi, type Action, type AddressObject, type Decision, type Protocol, type Rule, type TestFlow} from '@/policy'
import type {Scope} from '@/components/policy-scope'
import {upsert} from '@/lib/policy/resources'
import {Header} from '@/components/feature-header'
import {Publish, type Change} from '@/components/publish'
import {PortField} from '@/components/resource-fields'
import {FirewallObjects} from './firewall-objects'
import {
  Alert, AlertDescription, Badge, Button, Checkbox, Switch, Empty, EmptyHeader, EmptyTitle, EmptyMedia,
  Field, FieldLabel, FieldDescription, FieldError, HelpLabel, FieldSet, Input, Label,
  Select, SelectTrigger, SelectValue, SelectContent, SelectItem,
  Combobox, ComboboxInput, ComboboxContent, ComboboxEmpty, ComboboxList, ComboboxItem, ComboboxTrigger, ComboboxValue,
  Collapsible, CollapsibleContent, CollapsibleTrigger,
  Table, TableHeader, TableHead, TableBody, TableRow, TableCell,
  Tooltip, HintTrigger, TooltipContent, TooltipTrigger,
} from '@/components/ui'
import '@/resources.css'

type Lookup = ReturnType<typeof addressLookup>
type RuleEditor = Omit<Rule, 'sources' | 'destinations'> & {
  sourceObjects: string[]
  sourceText: string
  destObjects: string[]
  destText: string
}

function splitRefs(refs: string[]) {
  const objectIds: string[] = []
  const literals: string[] = []
  for (const value of refs) {
    const id = objectIdOf(value)
    if (id !== null) objectIds.push(id)
    else literals.push(value)
  }
  return {objectIds, text: literals.join(', ')}
}

function editRule(rule: Rule): RuleEditor {
  const src = splitRefs(rule.sources)
  const dst = splitRefs(rule.destinations)
  return {
    ...rule,
    protocols: ruleProtocols(rule),
    sourceObjects: src.objectIds,
    sourceText: src.text,
    destObjects: dst.objectIds,
    destText: dst.text,
  }
}

function AddressList({refs, lookup, objects}: {refs: string[]; lookup: Lookup; objects: AddressObject[]}) {
  const byId = new Map(objects.map(o => [o.id, o]))
  const resolved = resolveObjects(objects).map
  function description(value: string, index: number) {
    const id = objectIdOf(value)
    if (id !== null) {
      const obj = byId.get(id)
      const cidrs = resolved.get(id)?.cidrs ?? []
      return <span key={index} className="acl-address">
        <Tooltip>
          <TooltipTrigger render={<Badge variant="secondary"/>}>{obj?.name ?? '未知对象'}</TooltipTrigger>
          <TooltipContent>
            {obj ? (cidrs.length <= 4 ? cidrs.join('、') : cidrs.slice(0, 4).join('、') + ' 等 ' + cidrs.length + ' 个 CIDR') : '对象不存在'}
          </TooltipContent>
        </Tooltip>
      </span>
    }
    const name = lookup(value)
    return <span key={index} className="acl-address">
      {value === '*' ? '任意' : <span className="mono">{value}</span>}
      {name && <small className="micro">{name}</small>}
    </span>
  }
  return <>
    {description(refs[0], 0)}
    {refs.length > 1 && <Collapsible className="policy-details">
      <CollapsibleTrigger render={<Button variant="link"/>}>另 {refs.length - 1} 项<ChevronRight/></CollapsibleTrigger>
      <CollapsibleContent>{refs.slice(1).map(description)}</CollapsibleContent>
    </Collapsible>}
  </>
}

function describe(action: Action) {
  return action === 'allow' ? '允许' : '拒绝'
}

const flowProtocols = {tcp: 'TCP', udp: 'UDP', icmp: 'ICMP'}
const actions = {allow: '允许', deny: '拒绝'}

function formatRefList(values: string[], objects: AddressObject[]) {
  const byId = new Map(objects.map(o => [o.id, o.name]))
  return values.map(value => {
    const id = objectIdOf(value)
    if (id !== null) return '对象「' + (byId.get(id) ?? id) + '」'
    return value === '*' ? '任意' : value
  }).join('、')
}

function ruleFacts(rule: Rule, objects: AddressObject[], position:number, previous?:Rule):ReviewFact[] {
  return [
    ['匹配顺序','第 '+position+' 条'],
    ['状态',rule.enabled?'启用':'停用',previous && (previous.enabled?'启用':'停用')],
    ['动作',describe(rule.action),previous && describe(previous.action)],
    ['来源',formatRefList(rule.sources,objects),previous && formatRefList(previous.sources,objects)],
    ['目标',formatRefList(rule.destinations,objects),previous && formatRefList(previous.destinations,objects)],
    ['协议 / 端口',transport(rule),previous && transport(previous)],
  ]
}

function RuleChanges({before,after}:{before:Rule[];after:Rule[]}) {
  const original=new Map(before.map((rule,index)=>[rule.id,{index,enabled:rule.enabled}]))
  const changes=after.flatMap((rule,index)=>{
    const old=original.get(rule.id)
    if (!old) return []
    const updates=[]
    if (old.index!==index) updates.push('第 '+(old.index+1)+' 条 → 第 '+(index+1)+' 条')
    if (old.enabled!==rule.enabled) updates.push(rule.enabled?'停用 → 启用':'启用 → 停用')
    return updates.length ? [rule.name+' · '+updates.join(' · ')] : []
  })
  return <ReviewChanges changes={changes}/>
}

function HostAddressField({label, example, text, change, lookup}: {
  label: string; example: string; text: string; change: (value: string) => void; lookup: Lookup
}) {
  const id = useId()
  const value = text.trim()
  const error = !text ? '' : (addressNumber(value) === undefined ? '检查需要一个具体的 IPv4 地址。' : '')
  const hint = error || !text ? '' : lookup(value)
  return <Field data-invalid={!!error}>
    <FieldLabel htmlFor={id}>{label}</FieldLabel>
    <Input id={id} required autoCapitalize="none" spellCheck={false}
      placeholder={'例如 '+example}
      value={text} onChange={e => change(e.target.value)} aria-invalid={!!error}
      aria-describedby={(error || hint) ? id + '-note' : undefined}/>
    {error ? <FieldError id={id + '-note'}>{error}</FieldError> :
      hint && <FieldDescription id={id + '-note'} className="wrap-anywhere">{hint}</FieldDescription>}
  </Field>
}

function RuleEndpointField({label, objectIds, text, objects, lookup, changeObjects, changeText}: {
  label: string
  objectIds: string[]
  text: string
  objects: AddressObject[]
  lookup: Lookup
  changeObjects: (next: string[]) => void
  changeText: (next: string) => void
}) {
  const id = useId()
  const byId = new Map(objects.map(o => [o.id, o]))
  const literals = parseAddresses(text)
  const combined = [...new Set([...objectIds.map(objectRef), ...literals])]
  const hasAnyInput = objectIds.length > 0 || text.trim().length > 0
  const error = !hasAnyInput ? '' : addressListError(combined, objects)
  const hints = error || !literals.length ? [] : literals.flatMap(value => {
    const name = lookup(value)
    return name ? [literals.length > 1 ? value + ' · ' + name : name] : []
  })
  const availableObjects = objects.filter(o => !objectIds.includes(o.id))
  const isWildcard = literals.includes('*')
  return <Field data-invalid={!!error}>
    <HelpLabel htmlFor={id} label={label} descriptionId={id + '-help'}
      help="可选择地址对象，也可手输 IPv4、IP 范围（如 172.28.61.10-172.28.61.20）或 CIDR（逗号分隔）并混用；单独填写 * 匹配任意地址。"/>
    {objectIds.length > 0 && <div className="acl-chips">
      {objectIds.map(oid => <Badge key={oid} variant="secondary" className="acl-chip">
        <span>{byId.get(oid)?.name ?? '未知对象'}</span>
        <Button type="button" variant="destructive" size="icon-xs" aria-label={'移除对象 ' + (byId.get(oid)?.name ?? oid)}
          onClick={() => changeObjects(objectIds.filter(x => x !== oid))}>
          <X/>
        </Button>
      </Badge>)}
    </div>}
    <Input id={id} required={!objectIds.length} autoCapitalize="none" spellCheck={false}
      placeholder={objectIds.length ? '可补充 IP 或网段' : 'IP、范围、CIDR 或 *'}
      value={text} onChange={e => changeText(e.target.value)} aria-invalid={!!error}
      aria-describedby={[id + '-help', (error || hints.length > 0) && id + '-note'].filter(Boolean).join(' ')}/>
    {availableObjects.length > 0 && !isWildcard && <div className="acl-quick-row">
      <Combobox<AddressObject> items={availableObjects} value={null} autoHighlight
        itemToStringValue={o => o.id} itemToStringLabel={o => o.name}
        onValueChange={item => { if (item) changeObjects([...objectIds, item.id]) }}>
        <ComboboxTrigger render={<Button variant="outline" size="sm"/>}><Plus/>引用地址对象</ComboboxTrigger>
        <ComboboxContent>
          <ComboboxInput showTrigger={false} aria-label={'搜索' + label + '对象'} placeholder="搜索对象名称"/>
          <ComboboxEmpty>没有匹配的地址对象</ComboboxEmpty>
          <ComboboxList>{(item: AddressObject) => <ComboboxItem key={item.id} value={item}>
            <span className="min-w-0 wrap-anywhere">{item.name}
              <small className="block">{[...(item.entries ?? []).slice(0, 2), ...((item.children ?? []).length ? [(item.children ?? []).length + ' 个子对象'] : [])].join('、')}</small>
            </span>
          </ComboboxItem>}</ComboboxList>
        </ComboboxContent>
      </Combobox>
    </div>}
    {error ? <FieldError id={id + '-note'}>{error}</FieldError> :
      !!hints.length && <FieldDescription id={id + '-note'} className="wrap-anywhere">
        {hints.join('；')}
      </FieldDescription>}
  </Field>
}

function RulePorts({label, value, change, error}: {
  label: string; value: string; change: (value: string) => void; error: string
}) {
  const id = useId()
  return <Field data-invalid={!!error}>
    <HelpLabel htmlFor={id} label={label} descriptionId={id + '-help'}
      help="多个端口用逗号分隔，支持范围（如 8000-8100）。留空匹配任意端口。"/>
    <Input id={id} placeholder="留空不限" value={value} aria-invalid={!!error}
      aria-describedby={id + '-help' + (error ? ' ' + id + '-error' : '')} onChange={e => change(e.target.value)}/>
    {error && <FieldError id={id + '-error'}>{error}</FieldError>}
  </Field>
}

const emptyFlow: TestFlow = {source: '', destination: '', protocol: 'tcp', source_port: 0, port: 443}

function FlowTester({scope, lookup, objects, create}: {
  scope: Scope; lookup: Lookup; objects: AddressObject[]; create: (flow: TestFlow, before: string | null, action?: Action) => void
}) {
  const [flow, setFlow] = useState<TestFlow>(emptyFlow)
  const [result, setResult] = useState<Decision>()
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const invalid = [flow.source, flow.destination].some(value => !!value && addressNumber(value.trim()) === undefined)
  const match = scope.policy.firewall.rules.find(r => r.id === result?.rule_id)
  const current = result?.revision === scope.network.revision && !scope.unavailable && (!result.rule_id || !!match)
  const update = (patch: Partial<TestFlow>) => {
    setResult(undefined)
    setError('')
    setFlow({...flow, ...patch})
  }
  async function run(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (invalid || pending || scope.unavailable) return
    setResult(undefined)
    setError('')
    setPending(true)
    try {
      const decision = await policyApi.check(scope.network, {...flow, source: flow.source.trim(), destination: flow.destination.trim()})
      setResult(decision)
    } catch (e) { setError(message(e)) } finally { setPending(false) }
  }
  return <section className="flow-test">
    <Header title="访问检查" note={'模拟检查 · v' + scope.network.revision + ' · 默认' + describe(scope.policy.firewall.default_action)}
      helpId="flow-help" help={'按已发布规则的顺序推演新连接，不向目标发包。' + (flow.protocol === 'icmp' ? '' : '源端口填写发起连接时使用的端口。')}/>
    <form autoComplete="off" onSubmit={run} onKeyDown={preventRepeat} aria-busy={pending}
      aria-describedby={error && !scope.unavailable ? 'flow-error' : undefined}>
      <div className="flow-fields">
        <FieldSet className="note-stack" disabled={pending || !!scope.unavailable} aria-describedby="flow-help">
          <Field><FieldLabel htmlFor="flow-protocol">协议</FieldLabel>
            <Select items={flowProtocols} value={flow.protocol} disabled={pending || !!scope.unavailable}
              onValueChange={protocol => {
                if (protocol) update({protocol, source_port: protocol === 'icmp' ? 0 : flow.source_port, port: protocol === 'icmp' ? 0 : flow.port || 443})
              }}>
              <SelectTrigger id="flow-protocol"><SelectValue/></SelectTrigger>
              <SelectContent>{Object.entries(flowProtocols).map(([id, name]) =>
                <SelectItem value={id} key={id}>{name}</SelectItem>)}</SelectContent>
            </Select>
          </Field>
          <div className="acl-endpoint">
            <HostAddressField label="源 IP" example="10.42.0.2" text={flow.source} change={source => update({source})} lookup={lookup}/>
            {flow.protocol !== 'icmp' && <PortField label="源端口" value={flow.source_port}
              change={source_port => update({source_port})}/>}
          </div>
          <div className="acl-endpoint">
            <HostAddressField label="目标 IP" example="10.42.0.3" text={flow.destination} change={destination => update({destination})} lookup={lookup}/>
            {flow.protocol !== 'icmp' && <PortField label="目标端口" value={flow.port} change={port => update({port})}/>}
          </div>
        </FieldSet>
        <div className="split-line">
          <Button type="submit" disabled={invalid || pending || !!scope.unavailable}><ListChecks/>{pending ? '正在检查…' : '检查匹配'}</Button>
          <Button variant="ghost" type="button" disabled={pending} onClick={() => update(emptyFlow)}>重置</Button>
        </div>
        {scope.unavailable ? (scope.retryPolicy ? <Alert variant="destructive"><CircleAlert/><AlertDescription>{scope.unavailable}
          <Button variant="link" disabled={pending} onClick={scope.retryPolicy}>重试</Button>
        </AlertDescription></Alert> : <p className="muted" role="status">{scope.unavailable}</p>) :
          error ? <Alert id="flow-error" variant="destructive"><CircleAlert/><AlertDescription>{error}</AlertDescription></Alert> :
          result && !current && <p className="notice" role="status">网络配置已更新，请重新检查。</p>}
        {result && current && !pending && <div role="status" className="notice-row">
          <div className="split-line">
            <strong className={result.action === 'allow' ? 'green' : 'red'}>{result.forwarding && '所填地址的 ET 规则 · '}{describe(result.action)}</strong>
            <span>{match ? '命中第 ' + (scope.policy.firewall.rules.indexOf(match) + 1) + ' 条 · ' + match.name : result.reason}</span>
          </div>
          {match && <p className="hint wrap-anywhere">{formatRefList(match.sources, objects)} → {formatRefList(match.destinations, objects)} · {transport(match)}</p>}
          {result.forwarding?.map(({service_id, matched, entry}) => {
            const service = scope.policy.services.find(s => s.id === service_id)
            if (!service) return null
            const rule = scope.policy.firewall.rules.find(r => r.id === entry?.rule_id)
            return <div key={service_id} className="notice-row wrap-anywhere">
              <strong>{service.name} · {service.bind_ip}:{service.bind_port} → {service.target_ip}:{service.target_port}</strong>
              {matched === 'target' && <p>目标规则不会自动限制转发入口。</p>}
              {entry ? <>
                <p>虚拟网入口 {entry.ip}:{service.bind_port} · <strong>{describe(entry.action)}</strong> · {rule?.name ?? '默认策略'}</p>
                {entry.action === 'allow' && <Button variant="link" type="button"
                  onClick={() => create({...flow, destination: entry.ip, port: service.bind_port, source_port: 0}, entry.rule_id, 'deny')}>
                  为该源 IP 添加入口拒绝规则
                </Button>}
              </> : service.bind_ip === '0.0.0.0' && <p>无法确定固定虚拟网入口，未推演入口规则。</p>}
              {(!entry || service.bind_ip === '0.0.0.0') && <p>宿主机接口不受 ET 入站规则保护，请在宿主机限制来源。</p>}
              <p className="hint">转发节点到后端的连接需单独核对，宿主机直连流量不经过 ET 防火墙。</p>
            </div>
          })}
          <Button variant="link" type="button" onClick={() => create(flow, result.rule_id)}>从检查结果添加规则</Button>
        </div>}
      </div>
    </form>
  </section>
}

// Only the page scrolls vertically. The table viewport is for wide columns.
const ruleScroll = {canScroll: (el: Element) => el === el.ownerDocument.scrollingElement}

function Row({scope, rules, objects, index, lookup, disabled, editingDisabled, edit, move, toggle, remove}: {
  scope: Scope; rules: Rule[]; objects: AddressObject[]; index: number
  edit: () => void; move: (to: number) => void; toggle: () => void; remove: () => void
  disabled: boolean
  editingDisabled: boolean
  lookup: Lookup
}) {
  const rule = rules[index]
  const protos = ruleProtocols(rule)
  const shadow = rule.enabled && hiddenBy(rules, index, objects)
  const {attributes, listeners, transform, transition, isDragging, setNodeRef, setActivatorNodeRef} =
    useSortable({id: rule.id, disabled})
  const {containerNodeRect: body, droppableRects} = useDndContext()
  const row = isDragging && droppableRects.get(rule.id)
  const offset = transform && row && body ? {
    ...transform, x: 0,
    y: Math.max(Math.ceil(body.top - row.top), Math.min(transform.y, Math.floor(body.bottom - row.bottom))),
  } : transform
  const counter = rule.enabled ? scope.stats?.summary?.firewall[rule.id] : undefined
  return <TableRow ref={setNodeRef} data-result={scope.focus === rule.id || undefined}
    data-associated={scope.matches?.includes(rule.id) || undefined} style={{transform: CSS.Translate.toString(offset), transition}}
    data-dragging={isDragging || undefined} className={rule.enabled ? '' : 'muted-row'}>
    <TableCell data-label="顺序"><div className="order">
      <TableAction action="drag" ref={setActivatorNodeRef} data-order="" {...attributes} {...listeners} disabled={disabled}
        aria-label={'调整顺序 ' + rule.name} className="touch-none"/>
      {index + 1}
      <div className="inline-flex">
        <TableAction action="up" target={rule.name} disabled={disabled || !index} onClick={() => move(index - 1)}/>
        <TableAction action="down" target={rule.name} disabled={disabled || index === rules.length - 1} onClick={() => move(index + 1)}/>
      </div>
    </div></TableCell>
    <TableCell data-label="规则名称" data-kind="title">
      <Button variant="ghost" className="row-label" id={'rule-' + rule.id} disabled={editingDisabled} onClick={edit}><strong className="resource-name">{rule.name}</strong></Button>
      {shadow && <span className="micro policy-object policy-warning">被第 {rules.indexOf(shadow) + 1} 条「{shadow.name}」覆盖</span>}
    </TableCell>
    <TableCell data-label="来源"><AddressList refs={rule.sources} lookup={lookup} objects={objects}/></TableCell>
    <TableCell data-label="目标"><AddressList refs={rule.destinations} lookup={lookup} objects={objects}/></TableCell>
    <TableCell data-label="协议 / 端口">
      {protocolLabel(protos)}
      {allowsPorts(protos) && <small className="micro acl-address">
        源 {rule.source_ports || '任意'} → 目标 {rule.ports || '任意'}
      </small>}
    </TableCell>
    <TableCell data-label="动作"><span className={'pill ' + (rule.action === 'allow' ? 'green' : 'red')}>{describe(rule.action)}</span></TableCell>
    <TableCell data-label="命中包">
      {counter ? <Tooltip>
        <HintTrigger>{counter.packets.toLocaleString()}</HintTrigger>
        <TooltipContent>仅统计在线且已同步的节点。配置重载后计数可能清零。</TooltipContent>
      </Tooltip> : <span className="muted">{rule.enabled && !scope.statsPending ? '未上报' : '—'}</span>}
      {counter && <small className="micro">{counter.reporting} 个节点上报</small>}
    </TableCell>
    <TableCell data-label="启用规则">
      <Label className="status">
        <Switch aria-label={rule.name} disabled={disabled} checked={rule.enabled} onCheckedChange={toggle}/>
        {rule.enabled ? '已启用' : '已停用'}
      </Label>
    </TableCell>
    <TableCell data-label="操作" data-kind="actions"><Actions name={rule.name} disabled={editingDisabled} edit={edit} remove={remove}/></TableCell>
  </TableRow>
}

function sameOrderAndToggle(a: Rule[], b: Rule[]) {
  return a.length === b.length && a.every((item, i) => item.id === b[i].id && item.enabled === b[i].enabled)
}

function describeDraftChanges(base: Rule[], next: Rule[]) {
  const before = new Map(base.map((r, i) => [r.id, {enabled: r.enabled, index: i}]))
  const toggledOn: string[] = []
  const toggledOff: string[] = []
  let reordered = false
  next.forEach((r, i) => {
    const prev = before.get(r.id)
    if (!prev) return
    if (prev.index !== i) reordered = true
    if (prev.enabled !== r.enabled) (r.enabled ? toggledOn : toggledOff).push(r.name)
  })
  const parts: string[] = []
  if (reordered) parts.push('调整规则顺序')
  if (toggledOn.length) parts.push('启用 ' + toggledOn.length + ' 条（' + toggledOn.slice(0, 3).join('、') + (toggledOn.length > 3 ? ' 等' : '') + '）')
  if (toggledOff.length) parts.push('停用 ' + toggledOff.length + ' 条（' + toggledOff.slice(0, 3).join('、') + (toggledOff.length > 3 ? ' 等' : '') + '）')
  return parts.join('；')
}

export function Firewall({scope, section, openSection}: {scope: Scope; section: string; openSection: (section: string) => void}) {
  const {policy} = scope
  const {rules, default_action} = policy.firewall
  const objects = policy.firewall.objects ?? []
  const lookup = addressLookup(scope.network, policy)
  const [draft, setDraft] = useState<{baseRevision: number; rules: Rule[]} | null>(null)
  const [action, setAction] = useState<Change>()
  const [editor, setEditor] = useState<RuleEditor>()
  const [before, setBefore] = useState<string | null>(null)
  const destination = useRef<HTMLElement | null>(null)
  const protocolTrigger = useRef<HTMLButtonElement>(null)
  const protocolHelpId = useId()
  const sensors = useSensors(useSensor(PointerSensor, {activationConstraint: {distance: 6}}),
    useSensor(KeyboardSensor, {coordinateGetter: sortableKeyboardCoordinates}))
  const staleDraft = !!draft && draft.baseRevision !== scope.network.revision
  const activeRules = draft && !staleDraft ? draft.rules : rules
  const locked = staleDraft || !!scope.unavailable
  const editingDisabled = locked || !!draft
  const draftSummary = draft ? describeDraftChanges(rules, draft.rules) : ''

  if (section === 'objects') {
    return <FirewallObjects scope={scope} openSection={openSection}/>
  }

  function updateDraft(next: Rule[]) {
    if (sameOrderAndToggle(next, rules)) setDraft(null)
    else setDraft({baseRevision: draft?.baseRevision ?? scope.network.revision, rules: next})
  }
  function newRule(flow?: TestFlow, before: string | null = null, action: Action = 'allow') {
    if (editingDisabled) return
    setBefore(before)
    setEditor({
      id: crypto.randomUUID(), enabled: true, name: '', action,
      sourceObjects: [], sourceText: flow?.source.trim() ?? '',
      destObjects: [], destText: flow?.destination.trim() ?? '',
      protocols: [flow?.protocol ?? 'tcp'],
      source_ports: flow?.source_port ? String(flow.source_port) : '',
      ports: flow?.port ? String(flow.port) : '',
    })
  }
  function save(updated: Rule[]) {
    return {...policy, firewall: {...policy.firewall, default_action, rules: updated}}
  }
  function reorder(from: number, to: number) {
    if (from === to || !activeRules[to] || !activeRules[from] || locked) return
    updateDraft(arrayMove(activeRules, from, to))
  }
  function toggleRule(rule: Rule) {
    if (locked) return
    updateDraft(upsert(activeRules, {...rule, enabled: !rule.enabled}))
  }
  function removeRule(r: Rule) {
    if (editingDisabled) return
    setAction({
      title: '删除规则',
      subject:r.name, facts:ruleFacts(r,objects,activeRules.indexOf(r)+1),
      description:'删除后此规则将不再参与匹配。',
      danger: true,
      draft: save(rules.filter(x => x.id !== r.id)),
    })
  }
  function publishDraft() {
    if (!draft || locked) return
    setAction({
      batch: true,
      title: '发布规则调整',
      description:'新连接按顺序匹配，首条命中即生效。',
      draft: save(draft.rules),
    })
  }
  function updateProtocols(next: Protocol[]) {
    if (!editor || !next.length) return
    const addedAny = next.includes('any') && !editor.protocols.includes('any')
    const protocols: Protocol[] = addedAny ? ['any'] : next.filter(p => p !== 'any')
    setEditor({
      ...editor,
      protocols,
      ...(allowsPorts(protocols) ? {} : {source_ports: '', ports: ''}),
    })
  }
  const candidate: Rule | undefined = editor && {
    id: editor.id,
    name: editor.name.trim(),
    enabled: editor.enabled,
    action: editor.action,
    protocols: sortProtocols(editor.protocols),
    sources: [...new Set([...editor.sourceObjects.map(objectRef), ...parseAddresses(editor.sourceText)])],
    destinations: [...new Set([...editor.destObjects.map(objectRef), ...parseAddresses(editor.destText)])],
    source_ports: allowsPorts(editor.protocols) ? (editor.source_ports?.trim().replaceAll('，', ',') || undefined) : undefined,
    ports: allowsPorts(editor.protocols) ? editor.ports.trim().replaceAll('，', ',') : '',
  }
  const showPorts = !!editor && allowsPorts(editor.protocols)
  const protoError = candidate ? protocolsError(candidate.protocols) : ''
  const sourcePortError = showPorts ? portsError(candidate?.source_ports ?? '') : ''
  const portError = showPorts ? portsError(candidate?.ports ?? '') : ''
  const invalid = !candidate || !!protoError || !!addressListError(candidate.sources, objects)
    || !!addressListError(candidate.destinations, objects) || !!sourcePortError || !!portError
  const others = editor ? activeRules.filter(r => r.id !== editor.id) : []
  const positions = new Map(others.map((r, i) => [r.id, '第 ' + (i + 1) + ' 条 · 在「' + r.name + '」之前']))
  positions.set('last', '第 ' + (others.length + 1) + ' 条 · 放在末尾')
  const original = rules.find(r=>r.id===editor?.id)
  const proposed = [...others]
  const proposedIndex = before ? others.findIndex(r => r.id === before) : others.length
  if (candidate && proposedIndex >= 0) proposed.splice(proposedIndex, 0, candidate)
  const renameOnly = !!(editor && original && editor.name!==original.name && rules.indexOf(original)===proposedIndex &&
    JSON.stringify({...editor,name:original.name})===JSON.stringify(editRule(original)))
  const shadow = editor?.enabled && proposedIndex >= 0 && !invalid && hiddenBy(proposed, proposedIndex, objects)
  const uncovered = candidate && !invalid ? uncoveredEntrances(candidate, policy.services, scope.network, objects) : []

  return <>
    {section === 'check' ? <FlowTester scope={scope} lookup={lookup} objects={objects} create={newRule}/> : <>
      <Header title="访问规则" count={activeRules.length}
        note={'已启用 ' + activeRules.filter(r => r.enabled).length}
        help="新连接按顺序匹配，首条命中即生效。未命中时使用默认策略。启停与排序先暂存，预览并发布后生效。">
        {activeRules.length > 6 && <Combobox<Rule> items={activeRules} value={null} autoHighlight
          itemToStringLabel={r => r.name} itemToStringValue={r => r.id}
          filter={(r, q) => [r.name, describe(r.action), transport(r),
            formatRefList(r.sources, objects), formatRefList(r.destinations, objects),
            ...[...r.sources, ...r.destinations].map(value => value === '*' ? '任意' : value + ' ' + lookup(value)),
          ].join(' ').toLowerCase().includes(q.trim().toLowerCase())}
          onOpenChange={open => { if (open) destination.current = null }}
          onValueChange={r => { if (r) destination.current = document.getElementById('rule-' + r.id) }}>
          <ComboboxTrigger render={<Button variant="outline" className="rule-locate"/>}><Search/>定位规则</ComboboxTrigger>
          <ComboboxContent className="rule-options" finalFocus={() => {
            const button = destination.current
            if (!button?.isConnected) return true
            button.scrollIntoView({block: 'center'})
            return button
          }}>
            <ComboboxInput showTrigger={false} aria-label="搜索规则" placeholder="搜索规则、地址、协议或端口"/>
            <ComboboxEmpty>未找到匹配规则</ComboboxEmpty>
            <ComboboxList>{(r: Rule) => <ComboboxItem key={r.id} value={r}>
              <span className="min-w-0 wrap-anywhere">{activeRules.indexOf(r) + 1}. {r.name}
                <small className="micro">{r.enabled ? describe(r.action) : '停用'} · {transport(r)}</small></span>
            </ComboboxItem>}</ComboboxList>
          </ComboboxContent>
        </Combobox>}
        <div className="flex items-center gap-2">
          <Label className="shrink-0" htmlFor="default-action">默认策略</Label>
          <Select<Action> items={actions} value={default_action} disabled={editingDisabled} onValueChange={next => {
            if (!editingDisabled && next && next !== default_action) setAction({
              title: '修改默认策略',
              description:'影响未匹配规则的节点入站与子网转发流量，请检查管理所需的访问规则。',
              facts:[['默认策略',describe(next),describe(default_action)]],
              draft: {...policy, firewall: {...policy.firewall, rules, default_action: next}},
            })
          }}>
            <SelectTrigger id="default-action"><SelectValue/></SelectTrigger>
            <SelectContent>{Object.entries(actions).map(([id, name]) =>
              <SelectItem key={id} value={id}>{name}</SelectItem>)}</SelectContent>
          </Select>
        </div>
        <Button variant="default" disabled={editingDisabled} onClick={() => newRule()}><Plus/>添加规则</Button>
      </Header>
      {activeRules.length > 0 ?
        <DndContext sensors={sensors} collisionDetection={closestCenter} autoScroll={ruleScroll}
          onDragEnd={({active, over}) => { if (over) reorder(activeRules.findIndex(r => r.id === active.id), activeRules.findIndex(r => r.id === over.id)) }}>
          <div className="table-wrap features-table">
            <Table aria-label="网络规则" data-layout="ordered" className="policy-list">
              <TableHeader><TableRow><TableHead>顺序</TableHead><TableHead>规则名称</TableHead><TableHead>来源</TableHead><TableHead>目标</TableHead><TableHead>协议 / 端口</TableHead><TableHead>动作</TableHead><TableHead>命中包</TableHead><TableHead>启用规则</TableHead><TableHead>操作</TableHead></TableRow></TableHeader>
              <TableBody>
                <SortableContext items={activeRules} strategy={verticalListSortingStrategy}>
                  {activeRules.map((rule, i) => <Row key={rule.id} scope={scope} rules={activeRules} objects={objects} index={i} lookup={lookup} disabled={locked} editingDisabled={editingDisabled}
                    edit={() => { setBefore(activeRules[i + 1]?.id ?? null); setEditor(editRule(rule)) }}
                    move={to => reorder(i, to)} toggle={() => toggleRule(rule)} remove={() => removeRule(rule)}/>)}
                </SortableContext>
              </TableBody>
            </Table>
          </div>
        </DndContext> :
        <Empty><EmptyHeader><EmptyMedia variant="icon"><ShieldCheck/></EmptyMedia><EmptyTitle>尚未配置规则</EmptyTitle></EmptyHeader><p>当前所有新连接均按默认策略处理。</p></Empty>}
      {draft && !staleDraft && <DraftGuard reset={()=>setDraft(null)}/>}
      {draft && <div className="draft-bar floating-bar" role="status">
        <span className="floating-bar-status">
          <Circle aria-hidden className={'dot ' + (staleDraft ? 'red' : 'blue')}/>
          <span className="min-w-0">
            {staleDraft
              ? '规则已在其他处更新至 v' + scope.network.revision + '，请撤销本地调整后重新排序或启停。'
              : <>待发布 · <strong>{draftSummary}</strong>。发布或撤销后可编辑规则和默认策略。</>}
          </span>
        </span>
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <Button type="button" variant="ghost" onClick={() => setDraft(null)}><RotateCcw/>撤销调整</Button>
          <Button type="button" disabled={locked} onClick={publishDraft}>预览并发布</Button>
        </div>
      </div>}
    </>}
    {action && <Publish scope={scope} {...action} disabled={locked}
      reviewDetails={action.batch && <RuleChanges before={rules} after={action.draft.firewall.rules}/>}
      onPublished={() => setDraft(null)} onClose={() => setAction(undefined)}/>}
    {editor && candidate && <Publish scope={scope}
      direct={renameOnly || (!candidate.enabled && !original?.enabled)}
      title={original ? '编辑规则' : '添加规则'}
      description="" subject={candidate.name} facts={ruleFacts(candidate,objects,proposedIndex+1,original)}
      disabled={editingDisabled || proposedIndex < 0 || invalid}
      onClose={() => setEditor(undefined)} draft={save(proposed)}>
      <Field><FieldLabel><span>规则名称</span>
        <Input value={editor.name} required pattern=".*\S.*" maxLength={48} placeholder="例如 允许访问内网服务"
          onChange={e => setEditor({...editor, name: e.target.value})}/></FieldLabel></Field>
      {!!others.length && <Field>
        <FieldLabel htmlFor="rule-position">匹配顺序</FieldLabel>
        <Combobox<string> items={[...positions.keys()]} value={before ?? 'last'} autoHighlight
          itemToStringLabel={id => positions.get(id) ?? '位置已变更'}
          onValueChange={id => { if (id) setBefore(id === 'last' ? null : id) }}>
          <ComboboxTrigger id="rule-position" render={<Button variant="outline"/>}>
            <span className="min-w-0 truncate"><ComboboxValue/></span>
          </ComboboxTrigger>
          <ComboboxContent>
            <ComboboxInput showTrigger={false} aria-label="查找匹配位置" placeholder="搜索序号或规则名"/>
            <ComboboxEmpty>未找到匹配位置</ComboboxEmpty>
            <ComboboxList>{(id: string) => <ComboboxItem key={id} value={id}>
              {positions.get(id)}
            </ComboboxItem>}</ComboboxList>
          </ComboboxContent>
        </Combobox>
      </Field>}
      <div className="acl-endpoint">
        <Field data-invalid={!!protoError}>
          <HelpLabel htmlFor="rule-protocol" label="协议" descriptionId={protocolHelpId}
            help="可多选，匹配其中任一协议即可。「任意」与其他协议互斥。选中「任意」或 ICMP 会清空源端口和目标端口。"/>
          <Select<Protocol, true> multiple items={PROTOCOL_LABELS} value={editor.protocols} onValueChange={updateProtocols}>
            <div className="tag-select acl-protocols">
              <SelectTrigger ref={protocolTrigger} id="rule-protocol" aria-invalid={!!protoError}
                aria-describedby={protoError ? protocolHelpId + ' rule-protocol-error' : protocolHelpId}>
                <SelectValue className="sr-only">{protocolLabel(editor.protocols)}</SelectValue>
              </SelectTrigger>
              <div className="tag-select-values acl-protocol-tags">
                {candidate.protocols.map(protocol => <Badge key={protocol} variant="outline">
                  <span aria-hidden>{PROTOCOL_LABELS[protocol]}</span>
                  {candidate.protocols.length > 1 && <Button type="button" variant="ghost" size="icon-xs"
                    aria-label={'移除协议 ' + PROTOCOL_LABELS[protocol]} onClick={() => {
                      updateProtocols(editor.protocols.filter(p => p !== protocol))
                      protocolTrigger.current?.focus({preventScroll: true})
                    }}><X/></Button>}
                </Badge>)}
              </div>
            </div>
            <SelectContent>
              {Object.entries(PROTOCOL_LABELS).map(([value, label]) =>
                <SelectItem key={value} value={value}>{label}</SelectItem>)}
            </SelectContent>
          </Select>
          {protoError && <FieldError id="rule-protocol-error">{protoError}</FieldError>}
        </Field>
        <Field><FieldLabel htmlFor="rule-action">动作</FieldLabel>
          <Select<Action> items={actions} value={editor.action} onValueChange={action => { if (action) setEditor({...editor, action}) }}>
            <SelectTrigger id="rule-action"><SelectValue/></SelectTrigger>
            <SelectContent>{Object.entries(actions).map(([id, name]) =>
              <SelectItem value={id} key={id}>{name}</SelectItem>)}</SelectContent>
          </Select>
        </Field>
      </div>
      <div className="acl-endpoint">
        <RuleEndpointField label="源地址" objectIds={editor.sourceObjects} text={editor.sourceText}
          objects={objects} lookup={lookup}
          changeObjects={sourceObjects => setEditor({...editor, sourceObjects})}
          changeText={sourceText => setEditor({...editor, sourceText})}/>
        {showPorts && <RulePorts label="源端口" value={editor.source_ports ?? ''} error={sourcePortError}
          change={source_ports => setEditor({...editor, source_ports})}/>}
      </div>
      <div className="acl-endpoint">
        <RuleEndpointField label="目标地址" objectIds={editor.destObjects} text={editor.destText}
          objects={objects} lookup={lookup}
          changeObjects={destObjects => setEditor({...editor, destObjects})}
          changeText={destText => setEditor({...editor, destText})}/>
        {showPorts && <RulePorts label="目标端口" value={editor.ports} error={portError}
          change={ports => setEditor({...editor, ports})}/>}
      </div>
      <Label><Checkbox checked={editor.enabled} onCheckedChange={enabled => setEditor({...editor, enabled})}/>启用</Label>
      {uncovered.length > 0 && <p className="notice wrap-anywhere" role="status">
        这条拒绝规则匹配了 {uncovered.length} 个转发目标。请另行核对入口限制
        （{uncovered.slice(0, 3).map(s => s.name + ' · ' + s.bind_ip + ':' + s.bind_port).join('、')}{uncovered.length > 3 ? ' 等' : ''}）。
      </p>}
      {shadow ? <p className="notice">第 {proposed.indexOf(shadow) + 1} 条规则「{shadow.name}」会优先匹配此范围。</p> : null}
    </Publish>}
  </>
}
