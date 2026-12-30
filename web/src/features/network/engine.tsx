import type {NetworkNode} from '@/api'
import {useId, useMemo, useState, type ReactNode} from 'react'
import {CircleAlert} from 'lucide-react'
import {advancedChanges, advancedErrors, options, advancedOptions, normalizeSettings} from '@/lib/engine/index'
import {AdvancedSettings} from '@/components/configuration/advanced-settings'
import {policyDraft, type Flags} from '@/lib/policy/configuration'
import {Alert, AlertDescription, Button} from '@/components/ui'
import type {Scope} from '@/components/policy-scope'
import {preventRepeat} from '@/hooks/use-review-step'
import {SettingsChanges} from '@/components/settings-controls'
import {NetworkReviewSheet} from './network-review-sheet'

export function useDefaultFields({network,policy}:Scope, flags?:Flags, port=policy.listen_port??11010) {
  const overrides = useMemo(()=>{
    const map:Record<string,NetworkNode[]>={}
    for (const node of network.nodes) {
      const own=policy.overrides[node.id]
      if (!own) continue
      for (const {id} of options) if (own[id]!==undefined) (map[id]??=[]).push(node)
      for (const {id} of advancedOptions) if (own.advanced?.[id]!==undefined) (map[id]??=[]).push(node)
    }
    return map
  }, [network.nodes, policy.overrides])
  const defaults=policy.defaults
  const values=flags??defaults
  const normalized=flags ? normalizeSettings(flags) : defaults
  const errors=advancedErrors(normalized)
  const invalid=advancedOptions.find(item=>errors[item.id])
  const changes=advancedChanges(defaults,normalized,defaults,false,policy.listen_port??11010,port)
  return {fields:{defaults,values,overrides,port,member:false,errors},normalized,changes,invalid}
}

export function NetworkEngine({scope,configure,section,children}: {
  scope:Scope; configure:(id?:string)=>void;section:'engine'|'security';children?:ReactNode
}) {
  const {network, policy, unavailable, onSuccess} = scope
  const id = useId()
  const formId = id+'-form'
  const [edit, setEdit] = useState<{baseRevision:number; flags:Flags} | null>(null)
  const [reviewing, setReviewing] = useState(false)

  const stale = !!edit && edit.baseRevision !== network.revision
  const locked = stale || !!unavailable

  const {fields,normalized,changes,invalid}=useDefaultFields(scope,edit?.flags)
  const draft=policyDraft(policy,undefined,normalized,fields.port)
  const canReview=!locked && changes.length>0 && !invalid
  const resetDraft = () => setEdit(null)

  return <>
    {stale && <Alert variant="destructive" className="mb-4"><CircleAlert/><AlertDescription>
      网络配置已更新至 v{network.revision}，当前未保存的修改基于旧版本。
      <Button type="button" variant="link" onClick={resetDraft}>重新加载最新配置</Button>
    </AlertDescription></Alert>}

    <form id={formId} className="network-editor" noValidate autoComplete="off"
      onSubmit={e=>{e.preventDefault(); if (canReview) setReviewing(true)}} onKeyDownCapture={preventRepeat}>
      <AdvancedSettings section={section} {...fields} disabled={locked} onConfigureNode={configure}
        change={flags=>setEdit({baseRevision:edit?.baseRevision??network.revision,flags})}/>
    </form>
    {children}
    <SettingsChanges formId={formId} changes={changes} canReview={canReview} reset={resetDraft}
      error={edit && invalid && '请先修正'+invalid.name}/>

    {reviewing && <NetworkReviewSheet network={network} draft={draft} changes={changes}
      unavailable={unavailable} onClose={()=>setReviewing(false)}
      onPublished={delivery=>{
        resetDraft()
        onSuccess('已保存网络默认参数，'+(delivery?'正在同步受影响节点。':'无需同步节点。'),delivery)
      }}/>}
  </>
}
