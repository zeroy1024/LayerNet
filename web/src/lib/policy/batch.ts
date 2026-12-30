import type {NetworkNode} from '../../api/networks.ts'
import type {Policy,Settings} from '../../api/policy.ts'
import {withAdvanced,restoreInherited} from '../engine/inheritance.ts'
import {togglePolarity} from '../engine/presentation.ts'
import {options,groups} from '../engine/fields.ts'

export type Choice = 'keep' | 'true' | 'false' | 'inherit'
export type CoreKey = Exclude<keyof Settings, 'advanced'>

export function batchPlan(policy:Policy,nodes:NetworkNode[],core:Partial<Record<CoreKey,Choice>>,adv:Record<string,Choice>,resetAll:boolean) {
  const flagGroups = groups
    .map(g => ({name:g.name, items:g.items.filter(item => item.kind === 'flag')}))
    .filter(g => g.items.length > 0)

  const activeCore = options.filter(({id}) => (core[id] ?? 'keep') !== 'keep')
  const activeAdv = flagGroups.flatMap(g => g.items).filter(({id}) => (adv[id] ?? 'keep') !== 'keep')

  const draft: Policy = (() => {
    const overrides = {...policy.overrides}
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
    return {...policy, overrides}
  })()

  const resetMtu = resetAll ? nodes.filter(n=>n.mtu_override!==null).map(n=>n.id) : []
  const changed = resetMtu.length>0 || JSON.stringify(draft.overrides) !== JSON.stringify(policy.overrides)
  const describeChoice = (c: Choice) => c === 'true' ? '开启' : c === 'false' ? '关闭' : '恢复继承'
  const summaryParts = [
    ...(resetAll ? ['清除节点配置页的全部独立覆盖，包括 '+resetMtu.length+' 台节点的独立 MTU'] : []),
    ...activeCore.map(o => o.name + ' → ' + describeChoice(core[o.id]!)),
    ...activeAdv.map(o => o.name + ' → ' + describeChoice(adv[o.id]!)),
  ]
  return {draft,resetMtu,changed,summaryParts,flagGroups}
}
