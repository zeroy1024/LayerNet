import {useRef, type ReactNode} from 'react'
import {Circle, RotateCcw, Search, X} from 'lucide-react'
import {Button, FieldLabel, HelpLabel, HelpTip, InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput, Label, Switch} from '@/components/ui'
import {DraftGuard} from './draft-guard'
import {preventRepeat} from '@/hooks/use-review-step'

export function SettingsGroup({title, count, help, actions, children, anchor}:{
  anchor?:string
  title:string
  count?:ReactNode
  help?:string
  actions?:ReactNode
  children:ReactNode
}) {
  return <section data-setting={anchor} className="settings-group">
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

export function SettingsSwitch({id, label, help, checked, disabled, onChange, children}:{
  id:string
  label:string
  help?:string
  checked:boolean
  disabled:boolean
  onChange:(checked:boolean)=>void
  children?:ReactNode
}) {
  return <div className="settings-row settings-compact">
    {help ? <HelpLabel htmlFor={id} label={label} descriptionId={id+'-help'} help={help}/>
      : <FieldLabel htmlFor={id}>{label}</FieldLabel>}
    <Label className="status justify-self-start">
      <Switch id={id} aria-label={label} aria-describedby={help?id+'-help':undefined}
        checked={checked} disabled={disabled} onCheckedChange={onChange}/>
      {checked?'已开启':'未开启'}
    </Label>
    {children}
  </div>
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

function SettingsBar({message, invalid, children}:{message:ReactNode;invalid:boolean;children:ReactNode}) {
  return <div className="floating-bar settings-changes" onKeyDownCapture={preventRepeat}>
    <span className="floating-bar-status" role="status">
      <Circle aria-hidden className={'dot '+(invalid?'red':'blue')}/>
      {message}
    </span>
    <div className="flex flex-wrap items-center gap-2 shrink-0">{children}</div>
  </div>
}

export function SettingsSaveBar({summary, action, saving, reload, disabled, reset, save}:{
  summary:string
  action:string
  saving:boolean
  reload?:string
  disabled?:boolean
  reset:()=>void
  save?:()=>void
}) {
  return <SettingsBar invalid={!!reload||!!disabled} message={
    <span className="settings-change-summary">{reload?'配置已更新，请载入最新版本':summary}</span>
  }>
    {!saving && !reload && <DraftGuard reset={reset}/>}
    <Button type="button" variant="ghost" disabled={saving} onClick={reset}><RotateCcw/>{reload||'取消'}</Button>
    <Button type={save?'button':'submit'} disabled={saving||!!reload||disabled} onClick={save}>
      {saving?'正在保存…':action}
    </Button>
  </SettingsBar>
}

export function SettingsChanges({formId, changes, error, canReview, reset, dirty=!!changes.length}:{
  formId:string
  changes:string[]
  dirty?:boolean
  error?:ReactNode
  canReview:boolean
  reset:()=>void
}) {
  if (!changes.length && !error) return null
  return <SettingsBar invalid={!!error} message={error || <span className="settings-change-summary">
    <strong>{changes.length}</strong> 项未发布<span>修改：{changes.slice(0,2).join('；')}{changes.length>2?' 等':''}</span>
  </span>}>
    {dirty && <DraftGuard reset={reset}/>}
    <Button type="button" variant="ghost" onClick={reset}><RotateCcw/>放弃更改</Button>
    <Button type="submit" form={formId} disabled={!canReview}>{changes.length?'预览变更（'+changes.length+'）':'预览变更'}</Button>
  </SettingsBar>
}
