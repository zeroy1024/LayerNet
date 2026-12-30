import {TableAction} from '@/components/table-action'
import type {NetworkNode} from '@/api'
import {nodeInfo} from '@/lib/node-info'
import {useId, useMemo, useState} from 'react'
import {CircleAlert} from 'lucide-react'
import {advancedChanges, advancedErrors, advancedOptions, normalizeSettings} from '@/lib/engine/index'
import {AdvancedSettings} from '@/components/configuration/advanced-settings'
import {policyDraft, type Flags} from '@/lib/policy/configuration'
import {Alert, AlertDescription, Button, Table, TableHeader, TableHead, TableBody, TableRow, TableCell} from '@/components/ui'
import type {Scope} from '@/components/policy-scope'
import {Header} from '@/components/feature-header'
import {preventRepeat} from '@/hooks/use-review-step'
import {SettingsChanges, SettingsGroup, SettingsSearch} from '@/components/settings-controls'
import {NetworkReviewSheet} from './network-review-sheet'

export function NetworkEngine({scope, configure}: {scope:Scope; configure:(id?:string)=>void}) {
  const {network, policy, unavailable, onSuccess} = scope
  const id = useId()
  const formId = id+'-form'
  const [edit, setEdit] = useState<{baseRevision:number; flags:Flags} | null>(null)
  const [reviewing, setReviewing] = useState(false)
  const [query, setQuery] = useState('')

  const stale = !!edit && edit.baseRevision !== network.revision
  const locked = stale || !!unavailable

  const savedFlags: Flags = policy.defaults
  const inputs: Flags = edit?.flags ?? savedFlags
  const values = normalizeSettings({...policy.defaults, advanced: inputs.advanced})
  const errors = advancedErrors(values)
  const port = policy.listen_port ?? 11010
  const draft = policyDraft(policy, undefined, values, port)
  const changes = advancedChanges(savedFlags, values, policy.defaults, false, port, port)
  const dirty = changes.length > 0
  const firstError = advancedOptions.find(option=>errors[option.id])
  const canReview = !locked && dirty && !Object.keys(errors).length

  const advOverrides = useMemo(()=>{
    const map = new Map<string, NetworkNode[]>()
    for (const option of advancedOptions) {
      const matched = network.nodes.filter(n=>policy.overrides[n.id]?.advanced?.[option.id]!==undefined)
      if (matched.length) map.set(option.id, matched)
    }
    return map
  }, [network.nodes, policy.overrides])

  const infoMap = useMemo(()=>nodeInfo(network.nodes, policy), [network.nodes, policy])
  const customNodes = network.nodes.filter(n=>infoMap.get(n.id)?.custom.length)

  const resetDraft = () => setEdit(null)
  function showError(key:string) {
    setQuery(key)
    requestAnimationFrame(()=>{
      const form = document.getElementById(formId)
      const field = form instanceof HTMLFormElement && form.elements.namedItem(key)
      if (field instanceof HTMLElement) field.focus()
    })
  }

  return <>
    <Header title="引擎默认" count={advancedOptions.length} help="未自定义的参数沿用 EasyTier 客户端默认值。节点独立配置优先。">
      <SettingsSearch label="搜索引擎参数" placeholder="参数名称或分组" value={query} onChange={setQuery}/>
    </Header>

    {stale && <Alert variant="destructive" className="mb-4"><CircleAlert/><AlertDescription>
      网络配置已更新至 v{network.revision}，当前未保存的修改基于旧版本。
      <Button type="button" variant="link" onClick={resetDraft}>重新加载最新配置</Button>
    </AlertDescription></Alert>}

    <form id={formId} className="network-editor" noValidate autoComplete="off"
      onSubmit={e=>{e.preventDefault(); if (canReview) setReviewing(true)}} onKeyDownCapture={preventRepeat}>
      <AdvancedSettings defaults={policy.defaults} values={inputs} member={false} query={query}
        errors={errors} port={port} disabled={locked}
        change={next=>setEdit({baseRevision: edit?.baseRevision ?? network.revision, flags: next})}
        overrideNodes={advOverrides} onConfigureNode={configure}/>
    </form>

    <SettingsGroup title="节点独立配置汇总"
      count={customNodes.length ? (network.nodes.length-customNodes.length)+' 台全部继承 · '+customNodes.length+' 台有独立配置' : undefined}>
      {customNodes.length ? <div className="table-wrap">
        <Table aria-label="节点独立配置">
          <TableHeader><TableRow>
            <TableHead>节点</TableHead><TableHead>节点配置覆盖</TableHead>
            <TableHead>操作</TableHead>
          </TableRow></TableHeader>
          <TableBody>{customNodes.map(node=>{
            const info = infoMap.get(node.id)!
            return <TableRow key={node.id}>
              <TableCell data-label="节点" data-kind="title"><strong>{node.name}</strong><small className="micro mono">{node.ip}</small></TableCell>
              <TableCell data-label="节点配置覆盖" className="ln-wrap">{info.custom.join('、')}</TableCell>
              <TableCell data-label="操作" data-kind="actions">
                <TableAction action="settings" label="节点配置" onClick={()=>configure(node.id)}/>
              </TableCell>
            </TableRow>
          })}</TableBody>
        </Table>
      </div> : <p className="hint">{network.nodes.length ? '当前所有节点均完全继承网络默认配置。' : '接入节点后，可在此集中查看各节点的覆盖项。'}</p>}
    </SettingsGroup>
    <SettingsChanges formId={formId} changes={changes} canReview={canReview} reset={resetDraft}
      error={edit && firstError && <span>请先修正<Button type="button" variant="link" onClick={()=>showError(firstError.id)}>{firstError.name}</Button></span>}/>

    {reviewing && <NetworkReviewSheet network={network} draft={draft} changes={changes}
      unavailable={unavailable} onClose={()=>setReviewing(false)}
      onPublished={delivery=>{
        resetDraft()
        onSuccess('已保存引擎默认参数，'+(delivery?'正在同步受影响节点。':'无需同步节点。'),delivery)
      }}/>}
  </>
}
