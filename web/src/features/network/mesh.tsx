import {portLimits} from '@/lib/network-fields'
import type {Gateway, NetworkNode} from '@/api'
import {gatewaySummary} from '@/lib/gateway'
import {useId, useMemo, useState, type FormEvent} from 'react'
import {CircleAlert} from 'lucide-react'
import {flagText, meshOptions, normalizeSettings} from '@/lib/engine/index'
import {ConfigFlags} from '@/components/configuration/config-flags'
import {policyDraft, type Flags} from '@/lib/policy/configuration'
import {Alert, AlertDescription, Button, Field, HelpLabel, FieldDescription, FieldError, Input} from '@/components/ui'
import {PeerSettings} from '@/components/configuration/peer-settings'
import {peerChanges, peerPlan, peerRows, type PeerRow} from '@/lib/policy/peers'
import type {Scope} from '@/components/policy-scope'
import {Header} from '@/components/feature-header'
import {DerpPage} from './derp'
import {preventRepeat} from '@/hooks/use-review-step'
import {SettingsChanges, SettingsGroup} from '@/components/settings-controls'
import {NetworkReviewSheet} from './network-review-sheet'

export function NetworkMesh({scope, gateway, configure, openSection}: {
  scope:Scope
  gateway?:Gateway
  configure:(id?:string)=>void
  openSection?:(section:string)=>void
}) {
  const {network, policy, unavailable, onSuccess} = scope
  const id = useId()
  const formId = id+'-form'
  const [edit, setEdit] = useState<{baseRevision:number; flags?:Flags; listen?:string; peers?:PeerRow[]} | null>(null)
  const [reviewing, setReviewing] = useState(false)

  const stale = !!edit && edit.baseRevision !== network.revision
  const locked = stale || !!unavailable
  const patch = (next:{flags?:Flags; listen?:string; peers?:PeerRow[]}) =>
    setEdit(prev => ({baseRevision: prev?.baseRevision ?? network.revision, ...prev, ...next}))

  const savedFlags: Flags = policy.defaults
  const inputs: Flags = edit?.flags ?? savedFlags
  const values = normalizeSettings({...inputs, magic_dns: policy.defaults.magic_dns, advanced: policy.defaults.advanced})
  const initialPort = policy.listen_port ?? 11010
  const listenText = edit?.listen ?? String(initialPort)
  const port = Number(listenText)
  const rows = edit?.peers ?? peerRows(policy)
  const plan = peerPlan(policy, rows, network.nodes)
  const listenError = !!plan && (!Number.isInteger(port) || port < 1 || port > 65535)
  const draft = policyDraft(plan?.policy ?? policy, undefined, values, port)

  const changes: string[] = []
  for (const option of meshOptions) {
    const key = option.id
    if (savedFlags[key] === values[key]) continue
    changes.push(option.name+' · '+flagText(!!savedFlags[key])+' → '+flagText(!!values[key]))
  }
  if (port !== initialPort) changes.push('组网监听端口 · '+initialPort+' → '+port)
  if (plan) changes.push(...peerChanges(policy, draft, network.nodes))

  const dirty = changes.length > 0
  const canReview = !locked && dirty && !plan?.error && !listenError

  const gatewayStatus = gateway && gatewaySummary(network.nodes, policy, scope.stats)

  const coreOverrides = useMemo(()=>{
    const map: Partial<Record<Exclude<keyof typeof policy.defaults,'advanced'>, NetworkNode[]>> = {}
    for (const option of meshOptions) {
      map[option.id] = network.nodes.filter(n=>policy.overrides[n.id]?.[option.id]!==undefined)
    }
    return map
  }, [network.nodes, policy.overrides])

  const resetDraft = () => setEdit(null)

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!canReview) return
    setReviewing(true)
  }

  return <>
    <Header title="组网与中继"/>

    {stale && <Alert variant="destructive" className="mb-4"><CircleAlert/><AlertDescription>
      网络配置已更新至 v{network.revision}，当前未保存的修改基于旧版本。
      <Button type="button" variant="link" onClick={resetDraft}>重新加载最新配置</Button>
    </AlertDescription></Alert>}

    <form id={formId} className="network-editor" noValidate autoComplete="off" onSubmit={submit} onKeyDownCapture={preventRepeat}>
      <SettingsGroup title="默认连接策略" help="仅影响继承默认值的节点。Magic DNS 在「DNS 管理」中设置。">
        <ConfigFlags defaults={policy.defaults} values={inputs} member={false} items={meshOptions}
          disabled={locked} change={next=>patch({flags:next})} overrides={coreOverrides} onConfigureNode={configure}/>
        {gateway && gatewayStatus && <div className="settings-row">
          <span>Gateway</span>
          <div>
            <div className="split-line">
              <span>{gateway.relay_data?'允许中继业务流量':'仅转发信令'}</span>
              <span className={gatewayStatus.failed?'notice':'subtle'}>{scope.statsPending?'正在读取…':gatewayStatus.label}</span>
            </div>
            <p className="hint">仅限正式节点{!!gatewayStatus.disabled && <> · {gatewayStatus.disabled} 台未开启打洞</>}</p>
          </div>
        </div>}
        {!gateway && !rows.length && !policy.network_options?.derp?.enabled && <p className="notice mt-3" role="status">
          尚未配置组网入口。请在「系统 → Gateway」启用 Gateway，或在高级设置中添加手动对端。
        </p>}
      </SettingsGroup>

      {plan && <SettingsGroup title="监听与对端">
        <Field className="settings-row" data-invalid={listenError}>
          <HelpLabel htmlFor={id+'-port'} label="组网监听端口" descriptionId={id+'-protocols'}
            help="同时监听 TCP 和 UDP。单独设置监听地址的节点不使用此端口。"/>
          <Input id={id+'-port'} name="listen" {...portLimits} value={listenText}
            disabled={locked} onChange={e=>patch({listen:e.target.value})}
            aria-invalid={listenError} aria-describedby={id+'-protocols'+(policy.defaults.advanced?.listener_urls!==undefined?' '+id+'-listen':'')+(listenError?' '+id+'-listen-error':'')}/>
          {policy.defaults.advanced?.listener_urls!==undefined && <FieldDescription id={id+'-listen'}>
            已自定义监听地址。恢复默认监听后才会使用此端口。
          </FieldDescription>}
          <FieldError id={id+'-listen-error'}>{listenError && '端口须为 1 至 65535 的整数。'}</FieldError>
        </Field>
        <PeerSettings focus={scope.focus} nodes={network.nodes} rows={rows}
          error={plan.error} busy={locked} change={next=>patch({peers:next})}/>
      </SettingsGroup>}
    </form>

    <DerpPage scope={scope} openSecurity={openSection ? ()=>openSection('security') : undefined}/>
    <SettingsChanges formId={formId} changes={changes} canReview={canReview} reset={resetDraft}
      dirty={dirty || !!(edit?.peers && plan.error)}
      error={edit && (plan?.error || listenError) ? '请先修正监听与对端中的错误项' : undefined}/>

    {reviewing && <NetworkReviewSheet network={network} draft={draft} changes={changes}
      unavailable={unavailable} onClose={()=>setReviewing(false)}
      onPublished={delivery=>{
        resetDraft()
        onSuccess('已保存组网配置，'+(delivery?'正在同步受影响节点。':'无需同步节点。'),delivery)
      }}/>}
  </>
}
