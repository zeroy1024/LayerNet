import {useState} from 'react'
import {arrayMove} from '@dnd-kit/sortable'
import type {Rule} from '@/policy'
import type {Scope} from '@/components/policy-scope'
import {upsert} from '@/lib/policy/resources'

function sameOrderAndToggle(a: Rule[], b: Rule[]) {
  return a.length === b.length && a.every((item, i) => item.id === b[i].id && item.enabled === b[i].enabled)
}

function describeDraftChanges(base: Rule[], next: Rule[]) {
  const before = new Map(base.map((r, i) => [r.id, {enabled: r.enabled, index: i}]))
  const toggledOn: string[] = []
  const toggledOff: string[] = []
  let reordered = false
  next.forEach((r, i) => {
    const prev = before.get(r.id)
    if (!prev) return
    if (prev.index !== i) reordered = true
    if (prev.enabled !== r.enabled) (r.enabled ? toggledOn : toggledOff).push(r.name)
  })
  const parts: string[] = []
  if (reordered) parts.push('调整规则顺序')
  if (toggledOn.length) parts.push('启用 ' + toggledOn.length + ' 条（' + toggledOn.slice(0, 3).join('、') + (toggledOn.length > 3 ? ' 等' : '') + '）')
  if (toggledOff.length) parts.push('停用 ' + toggledOff.length + ' 条（' + toggledOff.slice(0, 3).join('、') + (toggledOff.length > 3 ? ' 等' : '') + '）')
  return parts.join('；')
}

export function useRuleOrder(scope:Scope){
  const {rules}=scope.policy.firewall
  const [draft, setDraft] = useState<{baseRevision: number; rules: Rule[]} | null>(null)
  const staleDraft = !!draft && draft.baseRevision !== scope.network.revision
  const activeRules = draft && !staleDraft ? draft.rules : rules
  const locked = staleDraft || !!scope.unavailable
  const editingDisabled = locked || !!draft
  const draftSummary = draft ? describeDraftChanges(rules, draft.rules) : ''

  function updateDraft(next: Rule[]) {
    if (sameOrderAndToggle(next, rules)) setDraft(null)
    else setDraft({baseRevision: draft?.baseRevision ?? scope.network.revision, rules: next})
  }
  function reorder(from: number, to: number) {
    if (from === to || !activeRules[to] || !activeRules[from] || locked) return
    updateDraft(arrayMove(activeRules, from, to))
  }
  function toggleRule(rule: Rule) {
    if (locked) return
    updateDraft(upsert(activeRules, {...rule, enabled: !rule.enabled}))
  }

  return {draft,discard:()=>setDraft(null),staleDraft,activeRules,locked,editingDisabled,draftSummary,reorder,toggleRule}
}
