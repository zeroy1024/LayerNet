import {useId} from 'react'
import {addressListError, objectRef, parseAddresses, type AddressLookup as Lookup} from '@/lib/firewall'
import {Plus, X} from 'lucide-react'
import type {AddressObject} from '@/policy'
import {
  Badge, Button, Field, FieldDescription, FieldError, HelpLabel, Input, Combobox, ComboboxInput,
  ComboboxContent, ComboboxEmpty, ComboboxList, ComboboxItem, ComboboxTrigger,
} from '@/components/ui'

export function RuleEndpointField({label, objectIds, text, objects, lookup, changeObjects, changeText}: {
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

export function RulePorts({label, value, change, error}: {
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
