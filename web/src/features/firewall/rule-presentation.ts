import type {ReviewFact} from '@/components/review'
import {objectIdOf, transport} from '../../lib/firewall.ts'
import type {Action, AddressObject, Rule} from '@/policy'

export function describe(action: Action) {
  return action === 'allow' ? '允许' : '拒绝'
}

export const actions = {allow: '允许', deny: '拒绝'}

export function formatRefList(values: string[], objects: AddressObject[]) {
  const byId = new Map(objects.map(o => [o.id, o.name]))
  return values.map(value => {
    const id = objectIdOf(value)
    if (id !== null) return '对象「' + (byId.get(id) ?? id) + '」'
    return value === '*' ? '任意' : value
  }).join('、')
}

export function ruleFacts(rule: Rule, objects: AddressObject[], position:number, previous?:Rule):ReviewFact[] {
  return [
    ['匹配顺序','第 '+position+' 条'],
    ['状态',rule.enabled?'启用':'停用',previous && (previous.enabled?'启用':'停用')],
    ['动作',describe(rule.action),previous && describe(previous.action)],
    ['来源',formatRefList(rule.sources,objects),previous && formatRefList(previous.sources,objects)],
    ['目标',formatRefList(rule.destinations,objects),previous && formatRefList(previous.destinations,objects)],
    ['协议 / 端口',transport(rule),previous && transport(previous)],
  ]
}
