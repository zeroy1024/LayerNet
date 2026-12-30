import {revealTableControl} from '@/components/table-action'
import {useMemo} from 'react'
import {addressIndex,ruleCoverage,type AddressLookup as Lookup} from '@/lib/firewall'
import {DndContext, closestCenter, KeyboardSensor, PointerSensor, useSensor, useSensors} from '@dnd-kit/core'
import {SortableContext, sortableKeyboardCoordinates, verticalListSortingStrategy} from '@dnd-kit/sortable'
import {ShieldCheck} from 'lucide-react'
import type {Rule} from '@/policy'
import type {Scope} from '@/components/policy-scope'
import {Empty, EmptyHeader, EmptyTitle, EmptyMedia, Table, TableHeader, TableHead, TableBody, TableRow} from '@/components/ui'
import type {useRuleOrder} from './use-rule-order'
import {RuleRow} from './rule-row'

// Only the page scrolls vertically. The table viewport is for wide columns.
const ruleScroll = {canScroll: (el: Element) => el === el.ownerDocument.scrollingElement}

export function RuleTable({scope,lookup,order,startEdit,removeRule}:{
  scope:Scope; lookup:Lookup
  order:ReturnType<typeof useRuleOrder>
  startEdit:(rule:Rule,before:string|null)=>void; removeRule:(rule:Rule)=>void
}){
  const {activeRules,published,locked,editingDisabled,reorder,toggleRule}=order
  const objects=scope.policy.firewall.objects
  const addresses=useMemo(()=>addressIndex(objects),[objects])
  const shadows=useMemo(()=>ruleCoverage(activeRules,addresses),[activeRules,addresses])
  const sensors = useSensors(useSensor(PointerSensor, {activationConstraint: {distance: 6}}),
    useSensor(KeyboardSensor, {coordinateGetter: sortableKeyboardCoordinates}))
  return activeRules.length > 0 ?
    <DndContext sensors={sensors} collisionDetection={closestCenter} autoScroll={ruleScroll}
      onDragEnd={({active, over}) => { if (over) reorder(activeRules.findIndex(r => r.id === active.id), activeRules.findIndex(r => r.id === over.id)) }}>
      <div className="table-wrap features-table" onClickCapture={revealTableControl} onFocusCapture={revealTableControl}>
        <Table aria-label="网络规则" data-layout="ordered" className="policy-list">
          <TableHeader><TableRow><TableHead>顺序</TableHead><TableHead>规则名称</TableHead><TableHead>来源</TableHead><TableHead>目标</TableHead><TableHead>协议 / 端口</TableHead><TableHead>动作</TableHead><TableHead>{published?'当前命中包':'命中包'}</TableHead><TableHead>启用规则</TableHead><TableHead>操作</TableHead></TableRow></TableHeader>
          <TableBody>
            <SortableContext items={activeRules} strategy={verticalListSortingStrategy}>
              {activeRules.map((rule, i) => <RuleRow key={rule.id} scope={scope} rules={activeRules} published={published?.get(rule.id)} addresses={addresses}
                shadow={rule.enabled?shadows[i]:undefined} index={i} lookup={lookup} disabled={locked} editingDisabled={editingDisabled}
                edit={() => startEdit(rule,activeRules[i+1]?.id??null)}
                move={to => reorder(i, to)} toggle={() => toggleRule(rule)} remove={() => removeRule(rule)}/>)}
            </SortableContext>
          </TableBody>
        </Table>
      </div>
    </DndContext> :
    <Empty><EmptyHeader><EmptyMedia variant="icon"><ShieldCheck/></EmptyMedia><EmptyTitle>尚未配置规则</EmptyTitle></EmptyHeader><p>当前所有新连接均按默认策略处理。</p></Empty>
}
