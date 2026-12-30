import {useId, useState} from 'react'
import {ChevronRight, RotateCcw} from 'lucide-react'
import type {NetworkNode} from '@/api'
import type {Advanced,Settings} from '@/policy'
import {withAdvanced} from '@/lib/engine/inheritance'
import {
  Button, Collapsible, CollapsibleContent, CollapsibleTrigger, Field, FieldDescription, FieldError,
  HelpLabel, Input, Select, SelectContent, SelectItem, SelectTrigger, SelectValue, Textarea,
} from '@/components/ui'
import {advancedText, groups, implicitValue, togglePolarity, type AdvancedOption, type advancedErrors} from '@/lib/engine/index'

type Props={
  defaults:Settings
  values:Partial<Settings>
  member:boolean
  disabled:boolean
  port:number
  query?:string
  errors:ReturnType<typeof advancedErrors>
  change:(next:Partial<Settings>)=>void
  overrideNodes?:Map<string,NetworkNode[]>
  onConfigureNode?:(id:string)=>void
}

export function AdvancedSettings(props:Props) {
  const {values,member,errors,overrideNodes,query=''}=props
  const [expanded,setExpanded]=useState<string[]>([])
  const needle=query.trim().toLowerCase().replaceAll('-', '_')
  const visible=needle ? groups.map(({name,items})=>({
    name, items:items.filter(item=>[name,item.name,item.id].some(text=>text.toLowerCase().includes(needle))),
  })).filter(group=>group.items.length) : groups
  if (!visible.length) return <p role="status" className="hint">没有匹配的引擎参数。</p>

  return <div className="advanced-groups">{visible.map(({name,items})=>{
    const count=items.filter(({id})=>values.advanced?.[id]!==undefined).length
    const overridden=member ? 0 : items.filter(({id})=>(overrideNodes?.get(id)?.length ?? 0)>0).length
    const invalid=items.filter(({id})=>errors[id]).length
    const summary=<span className={invalid?'notice':count||overridden?'blue':'sub'}>
      {invalid ? invalid+' 项待修正' :
        [
          count ? count+(member?' 项独立配置':' 项自定义') : '',
          overridden ? overridden+' 项节点覆盖' : '',
        ].filter(Boolean).join(' · ') || items.length+' 项'}
    </span>
    const fields=<div className="config-flags">{items.map(option=>
      <AdvancedField key={option.id} {...props} option={option}/>
    )}</div>
    if (needle) return <section key={name} className="advanced-section">
      <h3 className="split-line">{name}{summary}</h3>
      {fields}
    </section>
    return <Collapsible key={name} className="advanced-section" open={expanded.includes(name)}
      onOpenChange={open=>setExpanded(current=>open?[...current,name]:current.filter(group=>group!==name))}>
      <CollapsibleTrigger type="button" aria-label={name}>
        <ChevronRight aria-hidden/>{name}{summary}
      </CollapsibleTrigger>
      <CollapsibleContent>{fields}</CollapsibleContent>
    </Collapsible>
  })}</div>
}

function AdvancedField({option,values,defaults,member,port,disabled,errors,change,overrideNodes,onConfigureNode}:Props & {option:AdvancedOption}) {
  const field=useId()
  const {id,name,note}=option
  const value=values.advanced?.[id]
  const custom=value!==undefined
  const overridden=!member ? overrideNodes?.get(id) : undefined
  const implicit=implicitValue(option,values.udp_punch??defaults.udp_punch,port)
  const base=member ? defaults.advanced?.[id]??implicit : implicit
  const inherited=advancedText(id,base)
  const error=errors[id]
  const toggle=member || id==='listener_urls'
  const constraint=option.kind==='flag' || option.kind==='algorithm' || !toggle || custom ? option.constraint : undefined
  const showDetails=constraint || (custom && member) || !!overridden?.length
  const description=field+'-help'+(showDetails?' '+field+'-details':'')+(error?' '+field+'-error':'')
  const label=<HelpLabel htmlFor={field} label={name} help={note} descriptionId={field+'-help'}/>
  const save=(next:Advanced[keyof Advanced])=>change(withAdvanced(values,{[id]:next}))
  const details=showDetails && <FieldDescription id={field+'-details'}>
    {constraint}
    {custom && member && <span className="block blue">网络默认 · {inherited}</span>}
    {!!overridden?.length && onConfigureNode && <span className="override-inline">
      独立配置：
      {overridden.map(n=><Button key={n.id} type="button" variant="link" onClick={()=>onConfigureNode(n.id)}>{n.name}</Button>)}
    </span>}
  </FieldDescription>
  if (option.kind==='flag' || option.kind==='algorithm') {
    const choices=[
      {value:'inherit',label:(member?'继承':'默认')+' · '+inherited},
      ...option.kind==='flag' ? [{value:'true',label:'开启'},{value:'false',label:'关闭'}] : option.choices,
    ]
    const selected=!custom?'inherit':typeof value==='boolean'?String(togglePolarity(id,value)):String(value)
    return <Field className={'setting-line'+(option.kind==='algorithm'?' algorithm-line':'')} orientation="horizontal">
      <div>{label}{details}</div>
      <Select items={choices} disabled={disabled} value={selected} onValueChange={choice=>{
        if (choice===null || disabled) return
        if (choice==='inherit') save(undefined)
        else save(option.kind==='flag'?togglePolarity(id,choice==='true'):choice)
      }}>
        <SelectTrigger id={field} aria-label={name} aria-describedby={description} className={custom?'flag-select':undefined}>
          <SelectValue/>
        </SelectTrigger>
        <SelectContent>{choices.map(item=>
          <SelectItem key={item.value} value={item.value}>{item.label}</SelectItem>
        )}</SelectContent>
      </Select>
    </Field>
  }

  // An empty listener list explicitly disables all listeners. Switching away
  // from the network port therefore starts with a copy of the active URLs.
  const action=custom ? member?'恢复继承':'恢复默认' : member?'单独设置':'自定义'
  const props={
    id:field,name:id,spellCheck:false,disabled:disabled || (toggle && !custom),
    'aria-invalid':!!error,'aria-describedby':description,placeholder:option.placeholder,
  }
  const current=value??base
  return <Field className="advanced-input" data-invalid={!!error}>
    <div className="split-line">
      {label}
      {(toggle || custom) && <Button type="button" variant="link" disabled={disabled}
        aria-label={action+name} onClick={()=>save(custom ? undefined : base??0)}>
        {custom && <RotateCcw/>}{action}
      </Button>}
    </div>
    {option.kind==='lines' ? <Textarea {...props} rows={2} value={Array.isArray(current)?current.join('\n'):''}
      onChange={e=>save(e.target.value.split('\n'))}/> :
      option.kind==='number' ? <Input {...props} type="number" min={0} max={4294967295} step={1}
        value={typeof current==='number' && Number.isFinite(current)?current:''}
        onChange={e=>save(!member && e.target.value==='' ? undefined : e.target.valueAsNumber)}/> :
        <Input {...props} type="text" inputMode={id==='instance_recv_bps_limit'?'numeric':undefined}
          value={String(current??'')} onChange={e=>save(e.target.value)}/>}
    {details}
    <FieldError id={field+'-error'}>{error}</FieldError>
  </Field>
}
