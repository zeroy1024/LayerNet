import {ReviewChanges} from '@/components/review'
import {useId, useState} from 'react'
import {ChevronRight, RotateCcw} from 'lucide-react'
import type {NetworkNode} from '@/api'
import {batchPlan,type Choice,type CoreKey} from '@/lib/policy/batch'
import {
  Button, Collapsible, CollapsibleContent, CollapsibleTrigger, Field, FieldDescription, HelpLabel, HelpTip,
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from '@/components/ui'
import {flagText, implicitValue, options, togglePolarity} from '@/lib/engine/index'
import type {Scope} from '@/components/policy-scope'
import {Publish} from '@/components/publish'

type BatchChoices = {core:Partial<Record<CoreKey,Choice>>;adv:Record<string,Choice>}

function choicesFor(inherited:string,resetAll:boolean):{value:Choice;label:string}[] {
  const choices:{value:Choice;label:string}[]=[
    {value:'keep',label:resetAll?'继承（'+inherited+'）':'保持原状'},
    {value:'true',label:'统一开启'},
    {value:'false',label:'统一关闭'},
  ]
  if(!resetAll)choices.push({value:'inherit',label:'恢复继承（'+inherited+'）'})
  return choices
}

export function BatchConfig({scope, nodes, hiddenCount, onClose, onPublished}:{
  scope:Scope
  nodes:NetworkNode[]
  hiddenCount:number
  onClose:()=>void
  onPublished:()=>void
}) {
  const uid = useId()
  // Resetting all overrides is a separate proposal. Cancelling it restores
  // the complete draft that was on screen before the reset, including flags.
  const [draftChoices,setDraftChoices]=useState<BatchChoices>({core:{},adv:{}})
  const [resetChoices,setResetChoices]=useState<BatchChoices>()
  const resetAll=!!resetChoices
  const current=resetChoices??draftChoices
  const {core,adv}=current
  const change=resetAll?setResetChoices:setDraftChoices

  const {draft,resetMtu,changed,summaryParts,flagGroups} = batchPlan(scope.policy,nodes,core,adv,resetAll)
  const port = scope.policy.listen_port ?? 11010

  return <Publish scope={scope} title={'批量修改节点配置（' + nodes.length + ' 台）'}
    description="" facts={[['目标节点',nodes.map(n=>n.name).join('、')]]}
    reviewDetails={<ReviewChanges changes={summaryParts}/>}
    draft={draft} resetMtu={resetMtu.length ? resetMtu : undefined} disabled={!changed}
    onClose={onClose} onPublished={onPublished}>
    <div className="split-line wrap">
      <p className="hint min-w-0">已选：{nodes.slice(0,5).map(n=>n.name).join('、')}{nodes.length>5?' 等 '+nodes.length+' 台节点':''}</p>
      <Button type="button" variant="link" onClick={()=>setResetChoices(resetAll?undefined:{core:{},adv:{}})}>
        <RotateCcw/>{resetAll ? '取消全部恢复继承' : '所选节点全部恢复继承'}
      </Button>
    </div>
    {hiddenCount>0 && <p className="notice" role="status">包含筛选范围外的 {hiddenCount} 台节点。</p>}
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
          const choices=choicesFor(flagText(scope.policy.defaults[id]),resetAll)
          return <Field key={id} className="setting-line" orientation="horizontal">
            <div>
              <HelpLabel htmlFor={field} label={name} help={note} descriptionId={field+'-help'}/>
            </div>
            <Select items={choices} value={value} onValueChange={next=>{
              if (!next) return
              change({...current,core:{...core,[id]:next}})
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
                  const choices=choicesFor(inheritedLabel,resetAll)
                  return <Field key={option.id} className="setting-line" orientation="horizontal">
                    <div>
                      <HelpLabel htmlFor={field} label={option.name} help={option.note} descriptionId={field+'-help'}/>
                      {option.constraint && <FieldDescription id={field+'-constraint'}>{option.constraint}</FieldDescription>}
                    </div>
                    <Select items={choices} value={value} onValueChange={next=>{
                      if (!next) return
                      change({...current,adv:{...adv,[option.id]:next}})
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
