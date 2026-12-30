import {Actions, TableAction} from '@/components/table-action'
import {
  allowsPorts, objectIdOf, protocolLabel, ruleProtocols, type AddressIndex,
  type AddressLookup as Lookup,
} from '@/lib/firewall'
import {useDndContext} from '@dnd-kit/core'
import {useSortable} from '@dnd-kit/sortable'
import {CSS} from '@dnd-kit/utilities'
import {ChevronRight} from 'lucide-react'
import type {PublishedRule} from './use-rule-order'
import type {Rule} from '@/policy'
import type {Scope} from '@/components/policy-scope'
import {
  Badge, Button, Switch, Label, Collapsible, CollapsibleContent, CollapsibleTrigger, TableRow,
  TableCell, Tooltip, HintTrigger, TooltipContent, TooltipTrigger,
} from '@/components/ui'
import {describe} from './rule-presentation'

function AddressList({refs,lookup,addresses}:{refs:string[];lookup:Lookup;addresses:AddressIndex}) {
  const {byId,resolved}=addresses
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

export function RuleRow({scope, rules, published, addresses, shadow, index, lookup, disabled, editingDisabled, edit, move, toggle, remove}: {
  scope: Scope; rules: Rule[]; published?:PublishedRule; addresses: AddressIndex; shadow?:Rule; index: number
  edit: () => void; move: (to: number) => void; toggle: () => void; remove: () => void
  disabled: boolean
  editingDisabled: boolean
  lookup: Lookup
}) {
  const rule = rules[index]
  const protos = ruleProtocols(rule)
  const {attributes, listeners, transform, transition, isDragging, setNodeRef, setActivatorNodeRef} =
    useSortable({id: rule.id, disabled})
  const {containerNodeRect: body, droppableRects} = useDndContext()
  const row = isDragging && droppableRects.get(rule.id)
  const offset = transform && row && body ? {
    ...transform, x: 0,
    y: Math.max(Math.ceil(body.top - row.top), Math.min(transform.y, Math.floor(body.bottom - row.bottom))),
  } : transform
  // Only the last published version can produce packet counters.
  const live=published?.enabled??rule.enabled
  const toggled=live!==rule.enabled
  const moved=published && published.index!==index
  const change=toggled ? (rule.enabled?'将启用':'将停用') : ''
  const state=live?'已启用':'已停用'
  const counter = live ? scope.stats?.summary?.firewall[rule.id] : undefined
  return <TableRow ref={setNodeRef} data-result={scope.focus === rule.id || undefined}
    data-associated={scope.matches?.includes(rule.id) || undefined} style={{transform: CSS.Translate.toString(offset), transition}}
    data-dragging={isDragging || undefined} className={live||toggled ? '' : 'muted-row'}>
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
      {moved && <span className="micro policy-object blue">已发布第 {published.index+1} 条 → 第 {index+1} 条</span>}
      {shadow && <span className="micro policy-object policy-warning">{published?'调整后':''}被第 {rules.indexOf(shadow) + 1} 条「{shadow.name}」覆盖</span>}
    </TableCell>
    <TableCell data-label="来源"><AddressList refs={rule.sources} lookup={lookup} addresses={addresses}/></TableCell>
    <TableCell data-label="目标"><AddressList refs={rule.destinations} lookup={lookup} addresses={addresses}/></TableCell>
    <TableCell data-label="协议 / 端口">
      {protocolLabel(protos)}
      {allowsPorts(protos) && <small className="micro acl-address">
        源 {rule.source_ports || '任意'} → 目标 {rule.ports || '任意'}
      </small>}
    </TableCell>
    <TableCell data-label="动作"><span className={'pill ' + (rule.action === 'allow' ? 'green' : 'red')}>{describe(rule.action)}</span></TableCell>
    <TableCell data-label={published?'当前命中包':'命中包'}>
      {counter ? <Tooltip>
        <HintTrigger>{counter.packets.toLocaleString()}</HintTrigger>
        <TooltipContent>仅统计在线且已同步的节点。配置重载后计数可能清零。</TooltipContent>
      </Tooltip> : <span className="muted">{live && !scope.statsPending ? '未上报' : '—'}</span>}
      {counter && <small className="micro">{counter.reporting} 个节点上报</small>}
    </TableCell>
    <TableCell data-label="启用规则">
      <Label className="status">
        <Switch aria-label={rule.name} aria-description={toggled?'当前'+state+'，发布后'+change:undefined} disabled={disabled} checked={rule.enabled} onCheckedChange={toggle}/>
        {toggled ? <span className="blue">{change}</span> : state}
      </Label>
      {toggled && <small className="micro">当前{state}</small>}
    </TableCell>
    <TableCell data-label="操作" data-kind="actions"><Actions name={rule.name} disabled={editingDisabled} edit={edit} remove={remove}/></TableCell>
  </TableRow>
}
