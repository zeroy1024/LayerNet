import {Actions, TableAction} from '@/components/table-action'
import {
  allowsPorts, hiddenBy, objectIdOf, protocolLabel, resolveObjects, ruleProtocols,
  type AddressLookup as Lookup,
} from '@/lib/firewall'
import {useDndContext} from '@dnd-kit/core'
import {useSortable} from '@dnd-kit/sortable'
import {CSS} from '@dnd-kit/utilities'
import {ChevronRight} from 'lucide-react'
import type {AddressObject, Rule} from '@/policy'
import type {Scope} from '@/components/policy-scope'
import {
  Badge, Button, Switch, Label, Collapsible, CollapsibleContent, CollapsibleTrigger, TableRow,
  TableCell, Tooltip, HintTrigger, TooltipContent, TooltipTrigger,
} from '@/components/ui'
import {describe} from './rule-presentation'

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

export function RuleRow({scope, rules, objects, index, lookup, disabled, editingDisabled, edit, move, toggle, remove}: {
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
