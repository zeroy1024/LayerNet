import {useState} from 'react'
import {Box, ChevronRight, Plus} from 'lucide-react'
import {objectReferences, resolveObjects} from '@/lib/firewall'
import {newResourceId} from '@/lib/policy/resources'
import {useOverlay} from '@/hooks/use-overlay'
import type {AddressObject} from '@/policy'
import type {Scope} from '@/components/policy-scope'
import {Header} from '@/components/feature-header'
import {Actions} from '@/components/table-action'
import {Publish, type Change} from '@/components/publish'
import {
  AlertDialog, AlertDialogAction, ScrollPanel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, Badge, Button, Collapsible,
  CollapsibleContent, CollapsibleTrigger, Empty, EmptyHeader, EmptyMedia, EmptyTitle, Table,
  TableBody, TableCell, TableHead, TableHeader, TableRow,
} from '@/components/ui'
import {saveObjects, type ObjectInput} from './object-draft'
import {ObjectEditor} from './object-editor'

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
  const [editor, setEditor] = useState<ObjectInput>()
  const [action, setAction] = useState<Change>()
  const [blocked, setBlocked] = useState<{name: string; objects: AddressObject[]; rules: {id: string; name: string}[]}>()
  const locked = !!scope.unavailable

  function startNew() {
    if (locked) return
    setEditor({id: newResourceId(), name: '', entriesText: '', children: []})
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
      draft: saveObjects(policy,objects.filter(x => x.id !== obj.id)),
    })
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
    {editor && <ObjectEditor key={editor.id} scope={scope} initial={editor} onClose={()=>setEditor(undefined)}/>}
  </>
}
