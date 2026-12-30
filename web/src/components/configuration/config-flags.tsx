import {useId} from 'react'
import type {NetworkNode} from '@/api'
import type {Settings} from '@/policy'
import type {Flags} from '@/lib/policy/configuration'
import {flagText,options} from '@/lib/engine/index'
import {Field, FieldDescription, HelpLabel, Button, Select, SelectTrigger, SelectValue, SelectContent, SelectItem} from '@/components/ui'

type FlagProps = {
  defaults: Settings
  values: Flags
  member: boolean
  disabled: boolean
  change: (next:Flags)=>void
  items?: typeof options
  overrides?: Partial<Record<Exclude<keyof Settings,'advanced'>, NetworkNode[]>>
  onConfigureNode?: (id:string)=>void
}

export function ConfigFlags({defaults,values,member,disabled,change,items=options,overrides,onConfigureNode}:FlagProps) {
  const uid = useId()
  return <div className="config-flags">
    {items.map(({id,name,note})=>{
      const custom = member && values[id]!==undefined
      const overridden = !member ? overrides?.[id] : undefined
      const field = uid+'-'+id
      const choices = [{value:'true',label:'开启'}, {value:'false',label:'关闭'}]
      if (member) choices.unshift({value:'inherit',label:'继承 · '+flagText(defaults[id])})
      return <Field data-setting={id} key={id} className="setting-line" orientation="horizontal">
        <div>
          <HelpLabel htmlFor={field} label={name} help={note} descriptionId={field+'-help'}/>
          {(custom || !!overridden?.length) && <FieldDescription id={field+'-source'}>
            {custom && <span className="block blue">网络默认 · {flagText(defaults[id])}</span>}
            {!!overridden?.length && onConfigureNode && <span className="override-inline">
              独立配置：
              {overridden.map(n=><Button key={n.id} type="button" variant="link" onClick={()=>onConfigureNode(n.id)}>{n.name}</Button>)}
            </span>}
          </FieldDescription>}
        </div>
        <Select items={choices} value={String(values[id]??'inherit')} disabled={disabled}
          onValueChange={value=>{
            if (!value || disabled) return
            const next = {...values}
            if (value==='inherit') delete next[id]
            else next[id] = value==='true'
            change(next)
          }}>
          <SelectTrigger id={field} aria-label={name} aria-describedby={field+'-help'+(custom || overridden?.length?' '+field+'-source':'')} className={custom?'flag-select':undefined}>
            <SelectValue/>
          </SelectTrigger>
          <SelectContent>{choices.map(choice=>
            <SelectItem value={choice.value} key={choice.value}>{choice.label}</SelectItem>
          )}</SelectContent>
        </Select>
      </Field>
    })}
  </div>
}
