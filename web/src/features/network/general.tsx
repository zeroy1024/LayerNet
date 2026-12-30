import {useSubmission} from '@/hooks/use-submission'
import {mtuError, mtuLimits, nameError, networkHints} from '@/lib/network-fields'
import {api, message, type Configuration} from '@/api'
import {useId, useState, type FormEvent} from 'react'
import {CircleAlert} from 'lucide-react'
import {AdvancedSettings} from '@/components/configuration/advanced-settings'
import {useDefaultFields} from './engine'
import {subnetError,policyDraft,type Flags} from '@/lib/policy/configuration'
import {
  Alert, AlertDescription, Button, Field, HelpLabel, FieldLabel, FieldDescription, FieldError,
  Input,
} from '@/components/ui'
import type {Scope} from '@/components/policy-scope'
import {preventRepeat} from '@/hooks/use-review-step'
import {SettingsSaveBar, SettingsChanges, SettingsGroup} from '@/components/settings-controls'
import {NetworkReviewSheet} from './network-review-sheet'
import {AllocationSection} from './address-pool'

export function NetworkGeneral({scope, configure}: {scope:Scope; configure:(id?:string)=>void}) {
  const {network, policy, unavailable, onSuccess} = scope
  const id = useId()
  const formId = id+'-form'
  const [edit, setEdit] = useState<{baseRevision:number; name?:string; cidr?:string; mtu?:string;flags?:Flags} | null>(null)
  const [checked, setChecked] = useState(false)
  const [reviewing, setReviewing] = useState(false)

  const stale = !!edit && edit.baseRevision !== network.revision
  const {pending:saving,error:saveError,setError:setSaveError,begin,release}=useSubmission<'rename'>()
  const locked = saving || stale || !!unavailable
  const patch = (next:{name?:string; cidr?:string; mtu?:string;flags?:Flags}) => {
    setSaveError('')
    setEdit(prev => ({baseRevision: prev?.baseRevision ?? network.revision, ...prev, ...next}))
  }

  const name = edit?.name ?? network.name
  const cidr = edit?.cidr ?? network.cidr
  const mtuText = edit?.mtu ?? String(network.mtu)
  const targetMtu = Number(mtuText)
  const newRange = cidr.trim() !== network.cidr
  const mtuChanged = targetMtu !== network.mtu
  const invalidName = nameError(name)
  const invalidRange = newRange ? subnetError(cidr.trim(), network, policy) : ''
  const invalidMtu = !Number.isInteger(targetMtu) || targetMtu < mtuLimits.min || targetMtu > mtuLimits.max

  const {fields,normalized,changes,invalid}=useDefaultFields(scope,edit?.flags)
  const draft=policyDraft(policy,undefined,normalized,fields.port)
  if (name.trim() !== network.name) changes.push('网络名称 · '+network.name+' → '+name.trim())
  if (newRange) changes.push('IPv4 地址范围 · '+network.cidr+' → '+cidr.trim())
  if (mtuChanged) changes.push('默认 MTU · '+network.mtu+' B → '+targetMtu+' B')

  const dirty = changes.length > 0
  const canReview = !locked && dirty && !invalid
  const config: Configuration = {network:{name:name.trim(), cidr:cidr.trim(), mtu:targetMtu}}
  const mtuOverrides = network.nodes.filter(n=>n.mtu_override!==null)

  const nameOnly = changes.length===1 && name.trim()!==network.name
  const resetDraft = () => { setEdit(null); setChecked(false); setSaveError('') }
  async function rename() {
    if (!canReview || !nameOnly || invalidName) return
    if (!begin('rename')) return
    try {
      await api.updateConfig(network,config,policy)
      resetDraft()
      onSuccess('已保存网络名称。')
    } catch(e) {setSaveError(message(e))}
    finally {release()}
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!canReview) return
    setChecked(true)
    const invalid = invalidName ? 'name' : invalidRange ? 'cidr' : invalidMtu ? 'mtu' : undefined
    if (invalid) {
      const field = event.currentTarget.elements.namedItem(invalid)
      if (field instanceof HTMLInputElement) field.focus()
      return
    }
    if (nameOnly) void rename()
    else setReviewing(true)
  }

  return <>
    {stale && <Alert variant="destructive" className="mb-4"><CircleAlert/><AlertDescription>
      网络配置已更新至 v{network.revision}，当前未保存的修改基于旧版本。
      <Button type="button" variant="link" onClick={resetDraft}>重新加载最新配置</Button>
    </AlertDescription></Alert>}

    <form id={formId} className="network-editor" noValidate autoComplete="off" onSubmit={submit} onKeyDownCapture={preventRepeat}>
      <SettingsGroup title="基础信息">
        <Field data-setting="name" className="settings-row" data-invalid={checked && !!invalidName}>
          <FieldLabel htmlFor={id+'-name'}>网络名称</FieldLabel>
          <Input id={id+'-name'} name="name" value={name} placeholder={networkHints.name} maxLength={48} required spellCheck={false} disabled={locked}
            aria-invalid={checked && !!invalidName}
            aria-describedby={checked && invalidName ? id+'-name-error' : undefined}
            onChange={e=>patch({name:e.target.value})}/>
          {checked && <FieldError id={id+'-name-error'}>{invalidName}</FieldError>}
        </Field>
      </SettingsGroup>
      <SettingsGroup title="IPv4 地址">
        <Field data-setting="cidr" className="settings-row" data-invalid={checked && !!invalidRange}>
          <HelpLabel htmlFor={id+'-cidr'} label="IPv4 地址范围" descriptionId={id+'-range'}
            help={networkHints.editSubnet}/>
          <Input id={id+'-cidr'} name="cidr" value={cidr} placeholder={networkHints.cidr} required spellCheck={false} disabled={locked}
            aria-invalid={checked && !!invalidRange}
            aria-describedby={id+'-range'+(checked && invalidRange ? ' '+id+'-range-error' : '')}
            onChange={e=>patch({cidr:e.target.value})}/>
          {checked && <FieldError id={id+'-range-error'}>{invalidRange}</FieldError>}
        </Field>
      </SettingsGroup>
      <AdvancedSettings {...fields} section="general" disabled={locked} onConfigureNode={configure}
        change={flags=>patch({flags})}>
        <Field data-setting="mtu" className="settings-row" data-invalid={checked && invalidMtu}>
          <HelpLabel htmlFor={id+'-mtu-input'} label="默认 MTU（字节）" descriptionId={id+'-mtu'}
            help={'范围 '+mtuLimits.min+' 至 '+mtuLimits.max+' 字节。新节点和继承默认值的节点使用此设置。'}/>
          <Input id={id+'-mtu-input'} name="mtu" value={mtuText} {...mtuLimits} disabled={locked}
            aria-invalid={checked && invalidMtu}
            aria-describedby={id+'-mtu'+(mtuOverrides.length?' '+id+'-overrides':'')+(checked && invalidMtu ? ' '+id+'-mtu-error' : '')}
            onChange={e=>patch({mtu:e.target.value})}/>
          {!!mtuOverrides.length && <FieldDescription id={id+'-overrides'}>
            <span className="override-inline">
              独立配置：
              {mtuOverrides.map(n=><Button key={n.id} type="button" variant="link" onClick={()=>configure(n.id)}>{n.name}（{n.mtu_override}）</Button>)}
            </span>
          </FieldDescription>}
          {checked && <FieldError id={id+'-mtu-error'}>{invalidMtu && mtuError}</FieldError>}
        </Field>
      </AdvancedSettings>
      {saveError && <Alert variant="destructive"><CircleAlert/><AlertDescription>{saveError}</AlertDescription></Alert>}
      {nameOnly && <SettingsSaveBar summary="网络名称未保存" action="保存修改" saving={saving}
        disabled={!canReview} reset={resetDraft}/>}
    </form>
    <AllocationSection scope={scope}/>
    {!nameOnly && <SettingsChanges formId={formId} changes={changes} canReview={canReview} reset={resetDraft}
      error={invalid ? '请先修正'+invalid.name : checked && (invalidName || invalidRange || invalidMtu) ? '请先修正错误项' : undefined}/>}

    {reviewing && <NetworkReviewSheet network={network} config={config} draft={draft} changes={changes}
      newRange={newRange} mtuChanged={mtuChanged} unavailable={unavailable}
      onClose={()=>setReviewing(false)}
      onPublished={delivery=>{
        resetDraft()
        onSuccess('已保存常规配置，'+(delivery?'正在同步受影响节点。':'无需同步节点。'),delivery)
      }}/>}
  </>
}
