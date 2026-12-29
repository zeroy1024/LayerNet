import {useRef, type ReactNode} from 'react'
import {Circle, RotateCcw, Search, X} from 'lucide-react'
import {Button, HelpTip, InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput} from '@/components/ui'
import {preventRepeat} from '@/lib/use-review-step'

export function SettingsGroup({title, count, help, actions, children}:{
  title:string
  count?:ReactNode
  help?:string
  actions?:ReactNode
  children:ReactNode
}) {
  return <section className="settings-group">
    <div className="heading wrap">
      <div className="help-caption">
        <h3>{title}{count!==undefined && <small> {count}</small>}</h3>
        {help && <HelpTip label={title}>{help}</HelpTip>}
      </div>
      {actions && <div className="feature-actions">{actions}</div>}
    </div>
    {children}
  </section>
}

export function SettingsSearch({label, placeholder, value, onChange}:{
  label:string
  placeholder:string
  value:string
  onChange:(value:string)=>void
}) {
  const input=useRef<HTMLInputElement>(null)
  return <InputGroup className="resource-search">
    <InputGroupAddon align="inline-start"><Search aria-hidden/></InputGroupAddon>
    <InputGroupInput ref={input} aria-label={label} placeholder={placeholder}
      value={value} onChange={event=>onChange(event.target.value)}/>
    {value && <InputGroupAddon align="inline-end">
      <InputGroupButton type="button" size="icon-sm" aria-label="清除搜索" onClick={()=>{
        onChange('')
        input.current?.focus()
      }}><X/></InputGroupButton>
    </InputGroupAddon>}
  </InputGroup>
}

export function SettingsChanges({formId, changes, error, canReview, reset}:{
  formId:string
  changes:string[]
  error?:ReactNode
  canReview:boolean
  reset:()=>void
}) {
  if (!changes.length && !error) return null
  return <div className="floating-bar settings-changes" onKeyDownCapture={preventRepeat}>
    <span className="floating-bar-status" role="status">
      <Circle aria-hidden className={'dot '+(error?'red':'blue')}/>
      {error || <span className="settings-change-summary">
        <strong>{changes.length}</strong> 项未发布<span>修改：{changes.slice(0,2).join('；')}{changes.length>2?' 等':''}</span>
      </span>}
    </span>
    <div className="flex flex-wrap items-center gap-2 shrink-0">
      <Button type="button" variant="ghost" onClick={reset}><RotateCcw/>放弃更改</Button>
      <Button type="submit" form={formId} disabled={!canReview}>{changes.length?'预览变更（'+changes.length+'）':'预览变更'}</Button>
    </div>
  </div>
}
