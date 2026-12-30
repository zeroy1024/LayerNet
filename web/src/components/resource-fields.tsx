import {useId, useState} from 'react'
import type {Network, NetworkNode} from '../api'
import {
  Button, Field, FieldLabel, FieldError, Input,
  Combobox, ComboboxTrigger, ComboboxValue, ComboboxContent, ComboboxInput, ComboboxEmpty, ComboboxList, ComboboxItem,
} from '@/components/ui'
import {portLimits} from '@/lib/network-fields'

type Member = Pick<NetworkNode, 'id' | 'name' | 'ip'>

export function nodeLabel(node:Member) {
  return node.ip ? node.name+' · '+node.ip : node.name
}

// Resolve the selected ID against the latest snapshot. The search input lives
// inside the popup so Base UI clears its filter independently of the selection.
export function nodeChoices<T extends Member>(nodes:T[], id:string | undefined) {
  return {
    items:nodes,
    value:nodes.find(n=>n.id===id) ?? null,
    itemToStringLabel:nodeLabel,
    itemToStringValue:(node:T)=>node.id,
    isItemEqualToValue:(item:T,selected:T)=>item.id===selected.id,
    filter:(node:T,query:string)=>node.name.toLowerCase().includes(query.toLowerCase()) || node.ip.includes(query),
    autoHighlight:true,
  }
}

export function ChooseNode({network, label, value, change, disabled = [], invalidMessage}:{
  network:Network; label:string; value:string; change:(id:string)=>void; disabled?:string[]; invalidMessage?:string
}) {
  const id = useId()
  const choices = nodeChoices(network.nodes, disabled.includes(value) ? undefined : value)
  const invalid = !choices.value
  return <Field data-invalid={invalid}>
    <FieldLabel htmlFor={id}>{label}</FieldLabel>
    <Combobox {...choices} required onValueChange={item=>{
      if (item && item.id!==value && !disabled.includes(item.id) && network.nodes.some(n=>n.id===item.id)) change(item.id)
    }}>
      <ComboboxTrigger id={id} render={<Button variant="outline"/>} aria-label={label}
        aria-invalid={invalid} aria-describedby={invalid ? id+'-error' : undefined}>
        <span className="min-w-0 truncate"><ComboboxValue placeholder="请选择节点"/></span>
      </ComboboxTrigger>
      <ComboboxContent>
        <ComboboxInput showTrigger={false} aria-label={'搜索'+label} placeholder="搜索名称或虚拟 IP"/>
        <ComboboxEmpty>没有匹配的节点</ComboboxEmpty>
        <ComboboxList>{(n:NetworkNode)=>
          <ComboboxItem key={n.id} value={n} disabled={disabled.includes(n.id)}>
            <span className="min-w-0 wrap-anywhere">{nodeLabel(n)}{n.observing ? ' · 待接管' : ''}{n.online ? '' : ' · 未连接'}</span>
          </ComboboxItem>}
        </ComboboxList>
      </ComboboxContent>
    </Combobox>
    {invalid && <FieldError id={id+'-error'}>{invalidMessage??'请选择'+label+'。'}</FieldError>}
  </Field>
}

export function PortField({label, value, change}: {label:string; value:number; change:(value:number)=>void}) {
  const id = useId()
  const [invalid, setInvalid] = useState(false)
  return <Field data-invalid={invalid}><FieldLabel><span>{label}</span>
    <Input {...portLimits}
      aria-invalid={invalid} aria-describedby={invalid ? id : undefined} onInvalid={()=>setInvalid(true)}
      value={value || ''} onChange={e=>{
        if (invalid) setInvalid(!e.target.validity.valid)
        change(Number(e.target.value))
      }} /></FieldLabel>
    {invalid && <FieldError id={id}>端口须为 1 至 65535 的整数。</FieldError>}
  </Field>
}
