import {useId, useState} from 'react'
import {ChevronRight, Plus, X} from 'lucide-react'
import {parseAddresses, quickFillChoices, resolveObjects} from '@/lib/firewall'
import type {AddressObject} from '@/policy'
import type {Scope} from '@/components/policy-scope'
import {Publish} from '@/components/publish'
import {
  Badge, Button, Collapsible, CollapsibleContent, CollapsibleTrigger, Combobox, ComboboxContent,
  ComboboxEmpty, ComboboxInput, ComboboxItem, ComboboxList, ComboboxTrigger, Field,
  FieldDescription, FieldError, FieldLabel, HelpLabel, Input, Textarea,
} from '@/components/ui'
import {objectDraft, saveObjects, type ObjectInput} from './object-draft'

export function ObjectEditor({scope,initial,onClose}:{scope:Scope;initial:ObjectInput;onClose:()=>void}){
  const [editor,setEditor]=useState(initial)
  const {policy} = scope
  const objects = policy.firewall.objects ?? []
  const byId = new Map(objects.map(o => [o.id, o]))
  const resolved = resolveObjects(objects).map
  const quickChoices = quickFillChoices(scope.network, policy)
  const entriesId = useId()
  const childrenId = useId()
  const locked = !!scope.unavailable

  const {
    candidate,nextObjects,firstEntryErr,nameDuplicate,draftError,refs,referenced,
    candidateResolved,invalid,eligibleChildren,skippedCycleCount,
  }=objectDraft(policy,editor)

  function appendEntry(value: string) {
    const current = parseAddresses(editor.entriesText)
    if (current.includes(value)) return
    const nextText = editor.entriesText.trim() ? editor.entriesText.trimEnd() + '\n' + value : value
    setEditor({...editor, entriesText: nextText})
  }

  return <Publish scope={scope} direct={!referenced}
    reviewDetails={referenced && refs && <p className="notice">直接引用此对象的规则有 {refs.rules.length} 条，其他地址对象有 {refs.objects.length} 个。请核对访问范围。</p>}
    title={objects.some(o => o.id === editor.id) ? '编辑地址对象' : '新建地址对象'}
    subject={candidate.name} description=""
    facts={[
      ['展开网段',candidateResolved?.cidrs.join('、')],
      ['引用规则',refs?.rules.map(rule=>rule.name).join('、') || undefined],
      ['引用对象',refs?.objects.map(obj=>obj.name).join('、') || undefined],
    ]}
    disabled={locked || invalid}
    onClose={onClose}
    draft={saveObjects(policy,nextObjects)}>
    <Field data-invalid={nameDuplicate}>
      <FieldLabel><span>对象名称</span>
        <Input value={editor.name} required pattern=".*\S.*" maxLength={48}
          placeholder="例如 办公室内网"
          aria-invalid={nameDuplicate}
          onChange={e => setEditor({...editor, name: e.target.value})}/>
      </FieldLabel>
      {nameDuplicate && <FieldError>已有同名的地址对象。</FieldError>}
    </Field>

    <Field data-invalid={!!firstEntryErr}>
      <HelpLabel htmlFor={entriesId} label="地址条目" descriptionId={entriesId + '-help'}
        help="支持单 IP（10.22.1.102）、IP 范围（172.28.61.10-172.28.61.20）和 CIDR（10.22.1.0/24），用换行或逗号分隔，不可填写 *。"/>
      <Textarea id={entriesId} autoCapitalize="none" spellCheck={false}
        placeholder={'10.22.1.0/24\n172.28.61.10-172.28.61.20'}
        value={editor.entriesText} aria-invalid={!!firstEntryErr}
        aria-describedby={entriesId + '-help' + (firstEntryErr ? ' ' + entriesId + '-err' : '')}
        onChange={e => setEditor({...editor, entriesText: e.target.value})}/>
      {firstEntryErr && <FieldError id={entriesId + '-err'}>{firstEntryErr}</FieldError>}
      {quickChoices.length > 0 && <div className="acl-quick-row">
        <Combobox<typeof quickChoices[number]> items={quickChoices} value={null} autoHighlight
          itemToStringValue={item => item.key} itemToStringLabel={item => item.label}
          onValueChange={item => { if (item) appendEntry(item.value) }}>
          <ComboboxTrigger render={<Button variant="outline" size="sm"/>}><Plus/>从现有节点/子网复制地址</ComboboxTrigger>
          <ComboboxContent>
            <ComboboxInput showTrigger={false} aria-label="查找已有地址" placeholder="搜索节点、子网或 VPN 地址"/>
            <ComboboxEmpty>没有匹配的地址</ComboboxEmpty>
            <ComboboxList>{(item: typeof quickChoices[number]) => <ComboboxItem key={item.key} value={item}>
              <span className="min-w-0 wrap-anywhere">{item.label}<small className="block">{item.group} · 仅静态复制地址</small></span>
            </ComboboxItem>}</ComboboxList>
          </ComboboxContent>
        </Combobox>
      </div>}
    </Field>

    {objects.some(o => o.id !== editor.id) && <Field>
      <HelpLabel htmlFor={childrenId} label="嵌套子对象" descriptionId={childrenId + '-help'}
        help="可组合其他地址对象，最多嵌套 5 层。会导致循环嵌套的对象已自动排除。"/>
      {editor.children.length > 0 && <div className="acl-chips">
        {editor.children.map(id => <Badge key={id} variant="secondary" className="acl-chip">
          <span>{byId.get(id)?.name ?? '未知对象'}</span>
          <Button type="button" variant="destructive" size="icon-xs" aria-label={'移除子对象 ' + (byId.get(id)?.name ?? id)}
            onClick={() => setEditor({...editor, children: editor.children.filter(c => c !== id)})}>
            <X/>
          </Button>
        </Badge>)}
      </div>}
      {eligibleChildren.length > 0 ? <Combobox<AddressObject> items={eligibleChildren} value={null} autoHighlight
        itemToStringValue={o => o.id} itemToStringLabel={o => o.name}
        onValueChange={item => { if (item) setEditor({...editor, children: [...editor.children, item.id]}) }}>
        <ComboboxTrigger id={childrenId} render={<Button variant="outline"/>}><Plus/>添加嵌套子对象</ComboboxTrigger>
        <ComboboxContent>
          <ComboboxInput showTrigger={false} aria-label="查找可嵌套的对象" placeholder="搜索对象名称"/>
          <ComboboxEmpty>没有可嵌套的对象</ComboboxEmpty>
          <ComboboxList>{(item: AddressObject) => <ComboboxItem key={item.id} value={item}>
            <span className="min-w-0 wrap-anywhere">{item.name}
              <small className="block">{resolved.get(item.id)?.cidrs.length ?? 0} 个 CIDR</small>
            </span>
          </ComboboxItem>}</ComboboxList>
        </ComboboxContent>
      </Combobox> : <FieldDescription id={childrenId + '-empty'}>
        {skippedCycleCount > 0 ? '其余对象因会形成循环嵌套已自动排除。' : '已添加全部可用子对象。'}
      </FieldDescription>}
    </Field>}

    {draftError && !firstEntryErr && !nameDuplicate && <FieldError>{draftError}</FieldError>}
    {candidateResolved && <div className="notice-row">
      <Collapsible className="policy-details">
        <CollapsibleTrigger render={<Button variant="link"/>}>
          合并展开为 {candidateResolved.cidrs.length} 个 CIDR（嵌套深度 {candidateResolved.depth}）<ChevronRight/>
        </CollapsibleTrigger>
        <CollapsibleContent>
          <div className="acl-cidr-preview mono">{candidateResolved.cidrs.join(', ')}</div>
        </CollapsibleContent>
      </Collapsible>
    </div>}
  </Publish>
}
