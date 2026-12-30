import type {AddressObject,Policy} from '../../api/policy.ts'
import {entryError,objectReferences,parseAddresses,resolveObjects,wouldCycle} from '../../lib/firewall.ts'
import {upsert} from '../../lib/policy/resources.ts'

export type ObjectInput = {
  id: string
  name: string
  entriesText: string
  children: string[]
}

export function saveObjects(policy:Policy,next: AddressObject[]) {
  return {
    ...policy,
    firewall: {
      ...policy.firewall,
      ...(next.length ? {objects: next} : {objects: undefined}),
    },
  }
}

export function objectDraft(policy:Policy,editor:ObjectInput){
  const objects=policy.firewall.objects??[]
  const parsedEntries = parseAddresses(editor.entriesText)
  const candidate: AddressObject = {
    id: editor.id,
    name: editor.name.trim(),
    ...(parsedEntries.length ? {entries: parsedEntries} : {}),
    ...(editor.children.length ? {children: editor.children} : {}),
  }
  const nextObjects = upsert(objects, candidate)
  const validation = resolveObjects(nextObjects)
  const firstEntryErr = parsedEntries.map(entryError).find(Boolean) ?? ''
  const nameDuplicate = !!candidate.name && objects.some(o => o.id !== candidate.id && o.name.toLowerCase() === candidate.name.toLowerCase())
  const draftError = !candidate.name ? '' :
    nameDuplicate ? '已有同名的地址对象。' :
    firstEntryErr || validation.error
  const refs = objectReferences(candidate.id,policy.firewall)
  const referenced = !!(refs?.objects.length || refs?.rules.length)
  const candidateResolved = !draftError ? validation.map.get(candidate.id) : undefined
  const invalid = !candidate.name || !!draftError

  const eligibleChildren = objects.filter(o => o.id !== editor.id && !editor.children.includes(o.id) && !wouldCycle(nextObjects, editor.id, o.id))
  const skippedCycleCount = objects.filter(o => o.id !== editor.id && !editor.children.includes(o.id) && wouldCycle(nextObjects, editor.id, o.id)).length

  return {candidate,nextObjects,firstEntryErr,nameDuplicate,draftError,refs,referenced,candidateResolved,invalid,eligibleChildren,skippedCycleCount}
}
