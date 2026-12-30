import type {Network} from '../../api/networks.ts'
import type {Policy,Rule,AddressObject} from '../../api/policy.ts'
import {
  resolveObjects,addressListError,allowsPorts,hiddenBy,objectIdOf,objectRef,parseAddresses,portsError,
  protocolsError,ruleProtocols,sortProtocols,uncoveredEntrances,
} from '../../lib/firewall.ts'

export type RuleInput = Omit<Rule, 'sources' | 'destinations'> & {
  sourceObjects: string[]
  sourceText: string
  destObjects: string[]
  destText: string
}

function splitRefs(refs: string[]) {
  const objectIds: string[] = []
  const literals: string[] = []
  for (const value of refs) {
    const id = objectIdOf(value)
    if (id !== null) objectIds.push(id)
    else literals.push(value)
  }
  return {objectIds, text: literals.join(', ')}
}

export function editRule(rule: Rule): RuleInput {
  const src = splitRefs(rule.sources)
  const dst = splitRefs(rule.destinations)
  return {
    ...rule,
    protocols: ruleProtocols(rule),
    sourceObjects: src.objectIds,
    sourceText: src.text,
    destObjects: dst.objectIds,
    destText: dst.text,
  }
}

export function saveRules(policy:Policy,updated:Rule[]){
  return {...policy,firewall:{...policy.firewall,rules:updated}}
}

// A missing insertion target is invalid. Never fall back to putting a rule
// last after a concurrent edit, as this would change its matching priority.
export function ruleDraft(network:Network,policy:Policy,activeRules:Rule[],objects:AddressObject[],
  editor:RuleInput,before:string|null){
  const rules=policy.firewall.rules
  const resolved=resolveObjects(objects).map
  const candidate: Rule = {
    id: editor.id,
    name: editor.name.trim(),
    enabled: editor.enabled,
    action: editor.action,
    protocols: sortProtocols(editor.protocols),
    sources: [...new Set([...editor.sourceObjects.map(objectRef), ...parseAddresses(editor.sourceText)])],
    destinations: [...new Set([...editor.destObjects.map(objectRef), ...parseAddresses(editor.destText)])],
    source_ports: allowsPorts(editor.protocols) ? (editor.source_ports?.trim().replaceAll('，', ',') || undefined) : undefined,
    ports: allowsPorts(editor.protocols) ? editor.ports.trim().replaceAll('，', ',') : '',
  }
  const showPorts = allowsPorts(editor.protocols)
  const protoError = protocolsError(candidate.protocols)
  const sourcePortError = showPorts ? portsError(candidate.source_ports ?? '') : ''
  const portError = showPorts ? portsError(candidate.ports ?? '') : ''
  const invalid = !!protoError || !!addressListError(candidate.sources, resolved)
    || !!addressListError(candidate.destinations, resolved) || !!sourcePortError || !!portError
  const others = activeRules.filter(r => r.id !== editor.id)
  const positions = new Map(others.map((r, i) => [r.id, '第 ' + (i + 1) + ' 条 · 在「' + r.name + '」之前']))
  positions.set('last', '第 ' + (others.length + 1) + ' 条 · 放在末尾')
  const original = rules.find(r=>r.id===editor.id)
  const proposed = [...others]
  const proposedIndex = before ? others.findIndex(r => r.id === before) : others.length
  if (proposedIndex >= 0) proposed.splice(proposedIndex, 0, candidate)
  const renameOnly = !!(original && editor.name!==original.name && rules.indexOf(original)===proposedIndex &&
    JSON.stringify({...editor,name:original.name})===JSON.stringify(editRule(original)))
  const shadow = editor.enabled && proposedIndex >= 0 && !invalid && hiddenBy(proposed, proposedIndex, resolved)
  const uncovered = !invalid ? uncoveredEntrances(candidate, policy.services, network, resolved) : []

  return {
    candidate,showPorts,protoError,sourcePortError,portError,invalid,others,
    positions,original,proposed,proposedIndex,renameOnly,shadow,uncovered,
  }
}
