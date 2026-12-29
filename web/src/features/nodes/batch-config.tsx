import {ReviewChanges} from '@/components/review'
import {useId, useState} from 'react'
import {ChevronRight, RotateCcw} from 'lucide-react'
import type {NetworkNode} from '@/api'
import type {Policy, Settings} from '@/policy'
import {withAdvanced} from '@/lib/advanced'
import {
  Button, Collapsible, CollapsibleContent, CollapsibleTrigger, Field, FieldDescription, HelpLabel, HelpTip,
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from '@/components/ui'
import {flagText, groups, implicitValue, options, restoreInherited, togglePolarity} from '@/components/config-options'
import {Publish, type Scope} from '@/components/publish'
import '@/components/settings.css'

type Choice = 'keep' | 'true' | 'false' | 'inherit'
type CoreKey = Exclude<keyof Settings, 'advanced'>

const baseChoices:{value:Choice;label:string}[] = [
  {value:'keep',label:'保持原状'},
  {value:'true',label:'统一开启'},
  {value:'false',label:'统一关闭'},
  {value:'inherit',label:'恢复继承'},
]

export function BatchConfig({scope, nodes, onClose, onPublished}:{
  scope:Scope
  nodes:NetworkNode[]
  onClose:()=>void
  onPublished:()=>void
}) {
  const uid = useId()
  const [core, setCore] = useState<Partial<Record<CoreKey, Choice>>>({})
  const [adv, setAdv] = useState<Record<string, Choice>>({})
  const [resetAll, setResetAll] = useState(false)

  const flagGroups = groups
    .map(g => ({name:g.name, items:g.items.filter(item => item.kind === 'flag')}))
    .filter(g => g.items.length > 0)

  const activeCore = options.filter(({id}) => (core[id] ?? 'keep') !== 'keep')
  const activeAdv = flagGroups.flatMap(g => g.items).filter(({id}) => (adv[id] ?? 'keep') !== 'keep')

  const draft: Policy = (() => {
    const overrides = {...scope.policy.overrides}
    for (const node of nodes) {
      let current: Partial<Settings> = resetAll
        ? restoreInherited(overrides[node.id] ?? {})
        : {...(overrides[node.id] ?? {})}
      if (!resetAll && current.advanced) current = {...current, advanced:{...current.advanced}}
      for (const {id} of options) {
        const choice = core[id] ?? 'keep'
        if (choice === 'keep') continue
        if (choice === 'inherit') delete current[id]
        else current[id] = choice === 'true'
      }
      for (const item of activeAdv) {
        const choice = adv[item.id] ?? 'keep'
        if (choice === 'keep') continue
        if (choice === 'inherit') current = withAdvanced(current, {[item.id]: undefined})
        else current = withAdvanced(current, {[item.id]: togglePolarity(item.id, choice === 'true')})
      }
      if (Object.keys(current).length) overrides[node.id] = current
      else delete overrides[node.id]
    }
    return {...scope.policy, overrides}
  })()

  const resetMtu = resetAll ? nodes.filter(n=>n.mtu_override!==null).map(n=>n.id) : []
  const changed = resetMtu.length>0 || JSON.stringify(draft.overrides) !== JSON.stringify(scope.policy.overrides)
  const describeChoice = (c: Choice) => c === 'true' ? '开启' : c === 'false' ? '关闭' : '恢复继承'
  const summaryParts = [
    ...(resetAll ? ['清除节点配置页的全部独立覆盖，包括 '+resetMtu.length+' 台节点的独立 MTU'] : []),
    ...activeCore.map(o => o.name + ' → ' + describeChoice(core[o.id]!)),
    ...activeAdv.map(o => o.name + ' → ' + describeChoice(adv[o.id]!)),
  ]
  const port = scope.policy.listen_port ?? 11010

  return <Publish scope={scope} title={'批量修改节点配置（' + nodes.length + ' 台）'}
    description="" facts={[['目标节点',nodes.map(n=>n.name).join('、')]]}
    reviewDetails={<ReviewChanges changes={summaryParts}/>}
    draft={draft} resetMtu={resetMtu.length ? resetMtu : undefined} disabled={!changed}
    onClose={onClose} onPublished={onPublished}>
    <div className="split-line wrap">
      <p className="hint min-w-0">已选：{nodes.slice(0,5).map(n=>n.name).join('、')}{nodes.length>5?' 等 '+nodes.length+' 台节点':''}</p>
      <Button type="button" variant="link" onClick={()=>{
        setResetAll(v=>!v)
        if (!resetAll) { setCore({}); setAdv({}) }
      }}>
        <RotateCcw/>{resetAll ? '取消全部恢复继承' : '所选节点全部恢复继承'}
      </Button>
    </div>
    {resetAll && <p className="notice-row">
      将清除所选 {nodes.length} 台节点的基础与高级覆盖配置，含独立 MTU。路由接收、出口网关和 SOCKS5 代理设置保持不变。下方仍可继续指定需要统一开启或关闭的开关。
    </p>}
    <section className="config-section">
      <div className="help-caption"><h3>基础开关</h3>
        <HelpTip label="批量配置">仅提交有变化的覆盖项。保留各节点名称和虚拟 IP，未选择全部恢复继承时也会保留独立 MTU。</HelpTip>
      </div>
      <div className="config-flags">
        {options.map(({id, name, note}) => {
          const field = uid + '-' + id
          const value = core[id] ?? 'keep'
          const choices = baseChoices.map(c => c.value === 'inherit'
            ? {value:c.value, label:'恢复继承（' + flagText(scope.policy.defaults[id]) + '）'}
            : c)
          return <Field key={id} className="setting-line" orientation="horizontal">
            <div>
              <HelpLabel htmlFor={field} label={name} help={note} descriptionId={field+'-help'}/>
            </div>
            <Select items={choices} value={value} onValueChange={next=>{
              if (!next) return
              setCore(prev => ({...prev, [id]: next as Choice}))
            }}>
              <SelectTrigger id={field} aria-label={name} aria-describedby={field + '-help'}
                className={value !== 'keep' ? 'flag-select' : undefined}>
                <SelectValue/>
              </SelectTrigger>
              <SelectContent>{choices.map(c =>
                <SelectItem key={c.value} value={c.value}>{c.label}</SelectItem>
              )}</SelectContent>
            </Select>
          </Field>
        })}
      </div>
    </section>
    <section className="config-section">
      <h3>高级开关</h3>
      <div className="advanced-groups">
        {flagGroups.map(({name, items}) => {
          const count = items.filter(({id}) => (adv[id] ?? 'keep') !== 'keep').length
          return <Collapsible key={name} className="advanced-section">
            <CollapsibleTrigger type="button" aria-label={name}>
              <ChevronRight aria-hidden/>{name}
              <span className={count ? 'blue' : 'sub'}>{count ? '已设 ' + count + ' 项' : items.length + ' 项'}</span>
            </CollapsibleTrigger>
            <CollapsibleContent>
              <div className="config-flags">
                {items.map(option => {
                  const field = uid + '-' + option.id
                  const value = adv[option.id] ?? 'keep'
                  const inheritedVal = scope.policy.defaults.advanced?.[option.id] ??
                    implicitValue(option, scope.policy.defaults.udp_punch, port)
                  const inheritedLabel = typeof inheritedVal === 'boolean'
                    ? flagText(togglePolarity(option.id, inheritedVal)) : '默认'
                  const choices = baseChoices.map(c => c.value === 'inherit'
                    ? {value:c.value, label:'恢复继承（' + inheritedLabel + '）'}
                    : c)
                  return <Field key={option.id} className="setting-line" orientation="horizontal">
                    <div>
                      <HelpLabel htmlFor={field} label={option.name} help={option.note} descriptionId={field+'-help'}/>
                      {option.constraint && <FieldDescription id={field+'-constraint'}>{option.constraint}</FieldDescription>}
                    </div>
                    <Select items={choices} value={value} onValueChange={next=>{
                      if (!next) return
                      setAdv(prev => ({...prev, [option.id]: next as Choice}))
                    }}>
                      <SelectTrigger id={field} aria-label={option.name} aria-describedby={field+'-help'+(option.constraint?' '+field+'-constraint':'')}
                        className={value !== 'keep' ? 'flag-select' : undefined}>
                        <SelectValue/>
                      </SelectTrigger>
                      <SelectContent>{choices.map(c =>
                        <SelectItem key={c.value} value={c.value}>{c.label}</SelectItem>
                      )}</SelectContent>
                    </Select>
                  </Field>
                })}
              </div>
            </CollapsibleContent>
          </Collapsible>
        })}
      </div>
    </section>
  </Publish>
}
