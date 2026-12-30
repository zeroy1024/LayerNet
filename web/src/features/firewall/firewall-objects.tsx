import {useId, useState} from 'react'
import {Box, ChevronRight, Plus, X} from 'lucide-react'
import {
  entryError, objectReferences, parseAddresses, quickFillChoices, resolveObjects, wouldCycle,
} from '@/lib/firewall'
import {useOverlay} from '@/hooks/use-overlay'
import type {AddressObject} from '@/policy'
import type {Scope} from '@/components/policy-scope'
import {upsert} from '@/lib/policy/resources'
import {Header} from '@/components/feature-header'
import {Actions} from '@/components/table-action'
import {Publish, type Change} from '@/components/publish'
import {
  AlertDialog, AlertDialogAction, ScrollPanel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader,
  AlertDialogTitle, Badge, Button, Collapsible, CollapsibleContent, CollapsibleTrigger,
  Combobox, ComboboxContent, ComboboxEmpty, ComboboxInput, ComboboxItem, ComboboxList, ComboboxTrigger,
  Empty, EmptyHeader, EmptyMedia, EmptyTitle, Field, FieldDescription, FieldError, FieldLabel, HelpLabel,
  Input, Table, TableBody, TableCell, TableHead, TableHeader, TableRow, Textarea,
} from '@/components/ui'

type ObjectEditor = {
  id: string
  name: string
  entriesText: string
  children: string[]
}

function BlockedDelete({name, objects, rules, onOpenRules, onClose}: {
  name: string
  objects: AddressObject[]
  rules: {id: string; name: string}[]
  onOpenRules: () => void
  onClose: () => void
}) {
  const overlay = useOverlay(onClose)
  return <AlertDialog {...overlay.rootProps}>
    <AlertDialogContent>
      <ScrollPanel className="alert-dialog-body">
        <AlertDialogHeader>
          <AlertDialogTitle>无法删除地址对象「{name}」</AlertDialogTitle>
          <AlertDialogDescription>
            请先解除以下位置对该对象的引用，再重新删除。
          </AlertDialogDescription>
        </AlertDialogHeader>
        <div className="acl-blocked-refs">
          {objects.length > 0 && <p><strong>嵌套于对象：</strong>{objects.map(o => o.name).join('、')}</p>}
          {rules.length > 0 && <p><strong>被访问规则引用：</strong>{rules.map(r => r.name).join('、')}</p>}
        </div>
      </ScrollPanel>
      <AlertDialogFooter>
        {rules.length > 0 && <Button variant="outline" onClick={() => { overlay.close(); onOpenRules() }}>前往访问规则</Button>}
        <AlertDialogAction onClick={overlay.close}>知道了</AlertDialogAction>
      </AlertDialogFooter>
    </AlertDialogContent>
  </AlertDialog>
}

export function FirewallObjects({scope, openSection}: {scope: Scope; openSection: (section: string) => void}) {
  const {policy} = scope
  const objects = policy.firewall.objects ?? []
  const byId = new Map(objects.map(o => [o.id, o]))
  const resolved = resolveObjects(objects).map
  const quickChoices = quickFillChoices(scope.network, policy)
  const [editor, setEditor] = useState<ObjectEditor>()
  const [action, setAction] = useState<Change>()
  const [blocked, setBlocked] = useState<{name: string; objects: AddressObject[]; rules: {id: string; name: string}[]}>()
  const entriesId = useId()
  const childrenId = useId()
  const locked = !!scope.unavailable

  function saveObjects(next: AddressObject[]) {
    return {
      ...policy,
      firewall: {
        ...policy.firewall,
        ...(next.length ? {objects: next} : {objects: undefined}),
      },
    }
  }

  function startNew() {
    if (locked) return
    setEditor({id: crypto.randomUUID(), name: '', entriesText: '', children: []})
  }

  function startEdit(obj: AddressObject) {
    if (locked) return
    setEditor({
      id: obj.id,
      name: obj.name,
      entriesText: (obj.entries ?? []).join('\n'),
      children: [...(obj.children ?? [])],
    })
  }

  function requestRemove(obj: AddressObject) {
    if (locked) return
    const refs = objectReferences(obj.id, policy.firewall)
    if (refs.objects.length || refs.rules.length) {
      setBlocked({name: obj.name, objects: refs.objects, rules: refs.rules})
      return
    }
    setAction({
      title: '删除地址对象',
      subject:obj.name, description:'当前未被引用。删除后将从本网络配置中移除。',
      danger: true,
      draft: saveObjects(objects.filter(x => x.id !== obj.id)),
    })
  }

  const parsedEntries = editor ? parseAddresses(editor.entriesText) : []
  const candidate: AddressObject | undefined = editor && {
    id: editor.id,
    name: editor.name.trim(),
    ...(parsedEntries.length ? {entries: parsedEntries} : {}),
    ...(editor.children.length ? {children: editor.children} : {}),
  }
  const nextObjects = candidate ? upsert(objects, candidate) : objects
  const validation = candidate ? resolveObjects(nextObjects) : {map: resolved, error: ''}
  const firstEntryErr = parsedEntries.map(entryError).find(Boolean) ?? ''
  const nameDuplicate = !!candidate?.name && objects.some(o => o.id !== candidate.id && o.name.toLowerCase() === candidate.name.toLowerCase())
  const draftError = !candidate ? '' :
    !candidate.name ? '' :
    nameDuplicate ? '已有同名的地址对象。' :
    firstEntryErr || validation.error
  const refs = candidate && objectReferences(candidate.id,policy.firewall)
  const referenced = !!(refs?.objects.length || refs?.rules.length)
  const candidateResolved = candidate && !draftError ? validation.map.get(candidate.id) : undefined
  const invalid = !candidate || !candidate.name || !!draftError

  const eligibleChildren = editor
    ? objects.filter(o => o.id !== editor.id && !editor.children.includes(o.id) && !wouldCycle(nextObjects, editor.id, o.id))
    : []
  const skippedCycleCount = editor
    ? objects.filter(o => o.id !== editor.id && !editor.children.includes(o.id) && wouldCycle(nextObjects, editor.id, o.id)).length
    : 0

  function appendEntry(value: string) {
    if (!editor) return
    const current = parseAddresses(editor.entriesText)
    if (current.includes(value)) return
    const nextText = editor.entriesText.trim() ? editor.entriesText.trimEnd() + '\n' + value : value
    setEditor({...editor, entriesText: nextText})
  }

  return <>
    <Header title="地址对象" count={objects.length}
      help="将常用 IPv4、IP 范围、CIDR 或其他地址对象分组命名，供访问规则复用。支持嵌套其他对象，禁止循环嵌套。">
      <Button variant="default" disabled={locked} onClick={startNew}><Plus/>新建对象</Button>
    </Header>
    {objects.length > 0 ? <div className="table-wrap features-table">
      <Table aria-label="地址对象列表" className="policy-list">
        <TableHeader>
          <TableRow>
            <TableHead>对象名称</TableHead>
            <TableHead>地址条目</TableHead>
            <TableHead>嵌套子对象</TableHead>
            <TableHead>展开网段</TableHead>
            <TableHead>引用位置</TableHead>
            <TableHead>操作</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {objects.map(obj => {
            const entries = obj.entries ?? []
            const children = obj.children ?? []
            const info = resolved.get(obj.id)
            const refs = objectReferences(obj.id, policy.firewall)
            const refParts = [
              refs.rules.length ? refs.rules.length + ' 条规则' : '',
              refs.objects.length ? refs.objects.length + ' 个对象' : '',
            ].filter(Boolean)
            return <TableRow key={obj.id} data-result={scope.focus === obj.id || undefined}>
              <TableCell data-label="对象名称" data-kind="title">
                <Button variant="ghost" className="row-label" disabled={locked} onClick={() => startEdit(obj)}>
                  <strong className="resource-name">{obj.name}</strong>
                </Button>
              </TableCell>
              <TableCell data-label="地址条目">
                {entries.length ? <>
                  <span className="mono">{entries[0]}</span>
                  {entries.length > 1 && <Collapsible className="policy-details">
                    <CollapsibleTrigger render={<Button variant="link"/>}>另 {entries.length - 1} 项<ChevronRight/></CollapsibleTrigger>
                    <CollapsibleContent>
                      {entries.slice(1).map((item, idx) => <div key={idx} className="mono">{item}</div>)}
                    </CollapsibleContent>
                  </Collapsible>}
                </> : <span className="muted">—</span>}
              </TableCell>
              <TableCell data-label="嵌套子对象">
                {children.length ? <div className="acl-chips">
                  {children.map(id => <Badge key={id} variant="outline">{byId.get(id)?.name ?? '未知对象'}</Badge>)}
                </div> : <span className="muted">—</span>}
              </TableCell>
              <TableCell data-label="展开网段">
                {info ? <Collapsible className="policy-details">
                  <CollapsibleTrigger render={<Button variant="link"/>}>{info.cidrs.length} 个 CIDR<ChevronRight/></CollapsibleTrigger>
                  <CollapsibleContent>
                    {info.cidrs.map(c => <div key={c} className="mono">{c}</div>)}
                  </CollapsibleContent>
                </Collapsible> : <span className="muted">—</span>}
              </TableCell>
              <TableCell data-label="引用位置">
                {refParts.length ? refParts.join(' · ') : <span className="muted">未引用</span>}
              </TableCell>
              <TableCell data-label="操作" data-kind="actions">
                <Actions name={obj.name} disabled={locked} edit={() => startEdit(obj)} remove={() => requestRemove(obj)}/>
              </TableCell>
            </TableRow>
          })}
        </TableBody>
      </Table>
    </div> : <Empty>
      <EmptyHeader><EmptyMedia variant="icon"><Box/></EmptyMedia><EmptyTitle>尚未创建地址对象</EmptyTitle></EmptyHeader>
      <p>将多个 IP、IP 范围或网段保存为命名对象后，可在访问规则中直接复用。</p>
    </Empty>}

    {blocked && <BlockedDelete {...blocked} onOpenRules={() => openSection('')} onClose={() => setBlocked(undefined)}/>}
    {action && <Publish scope={scope} {...action} disabled={locked} onClose={() => setAction(undefined)}/>}
    {editor && candidate && <Publish scope={scope} direct={!referenced}
      reviewDetails={referenced && refs && <p className="notice">直接引用此对象的规则有 {refs.rules.length} 条，其他地址对象有 {refs.objects.length} 个。请核对访问范围。</p>}
      title={objects.some(o => o.id === editor.id) ? '编辑地址对象' : '新建地址对象'}
      subject={candidate.name} description=""
      facts={[
        ['展开网段',candidateResolved?.cidrs.join('、')],
        ['引用规则',refs?.rules.map(rule=>rule.name).join('、') || undefined],
        ['引用对象',refs?.objects.map(obj=>obj.name).join('、') || undefined],
      ]}
      disabled={locked || invalid}
      onClose={() => setEditor(undefined)}
      draft={saveObjects(nextObjects)}>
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
          help="支持单 IP（10.1.1.102）、IP 范围（192.168.2.10-192.168.2.20）和 CIDR（10.1.1.0/24），用换行或逗号分隔，不可填写 *。"/>
        <Textarea id={entriesId} autoCapitalize="none" spellCheck={false}
          placeholder={'10.1.1.0/24\n192.168.2.10-192.168.2.20'}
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
    </Publish>}
  </>
}
