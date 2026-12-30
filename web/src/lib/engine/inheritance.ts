import type {Advanced} from '../../api/engine.ts'
import type {Policy,Settings} from '../../api/policy.ts'
import {advancedOptions} from './fields.ts'

// Only undefined means "inherit". Empty lists, zero and false are explicit.
export function effectiveSettings(policy:Policy,id:string):Settings {
  const defaults=policy.defaults, override=policy.overrides[id]
  const effective={...defaults,...override}
  const own=override?.advanced
  if (defaults.advanced || own) {
    const advanced={...defaults.advanced,...own}
    // Named selections and extra prefixes form one list. An explicit []
    // overrides both lists, even when one list is empty.
    if (own?.routes!==undefined || own?.route_ids!==undefined) {
      if (own.route_ids===undefined) delete advanced.route_ids
      if (own.routes===undefined) delete advanced.routes
    }
    if (advanced.route_ids?.length || advanced.excluded_route_ids?.length) {
      const local=new Set(policy.routes.filter(r=>r.node_id===id).map(r=>r.id))
      if (advanced.route_ids) advanced.route_ids=advanced.route_ids.filter(key=>!local.has(key))
      if (advanced.excluded_route_ids) advanced.excluded_route_ids=advanced.excluded_route_ids.filter(key=>!local.has(key))
    }
    effective.advanced=advanced
  }
  return effective
}

export function withAdvanced<T extends Partial<Settings>>(current:T,patch:Advanced):T {
  const advanced={...current.advanced,...patch}
  for (const key of Object.keys(advanced) as (keyof Advanced)[]) {
    if (advanced[key]===undefined) delete advanced[key]
  }
  const next={...current}
  if (Object.keys(advanced).length) next.advanced=advanced
  else delete next.advanced
  return next
}

export function setAdvanced(policy:Policy,id:string|undefined,patch:Advanced):Policy {
  if (id===undefined) {
    return {...policy,defaults:withAdvanced(policy.defaults,patch)}
  }
  const overrides={...policy.overrides}, entry=withAdvanced(overrides[id]??{},patch)
  if (Object.keys(entry).length) overrides[id]=entry
  else delete overrides[id]
  return {...policy,overrides}
}

export function restoreInherited(settings:Partial<Settings>) {
  const advanced={...settings.advanced}
  for (const {id} of advancedOptions) delete advanced[id]
  return Object.keys(advanced).length ? {advanced} : {}
}

// Preserve blank lines while typing. Preview and publish both use the same
// cleaned arrays, including an explicit [] when the list is cleared.
export function normalizeSettings(values:Partial<Settings>) {
  if (!values.advanced) return values
  const advanced={...values.advanced}
  for (const option of advancedOptions) {
    if (option.kind==='lines' && advanced[option.id]) {
      advanced[option.id]=advanced[option.id]!.map(item=>item.trim()).filter(Boolean)
    }
  }
  return {...values,advanced}
}
