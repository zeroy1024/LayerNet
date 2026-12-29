import type {Advanced,Policy,Settings} from '../policy'

// Only undefined means "inherit". Empty lists, zero and false are explicit.
export function effectiveSettings(policy:Policy,id:string):Settings {
  const defaults=policy.defaults, override=policy.overrides[id]
  const effective={...defaults,...override}
  const own=override?.advanced
  if (defaults.advanced || own) {
    const advanced={...defaults.advanced,...own}
    // Named selections and extra prefixes form one list. An explicit []
    // overrides both lists, including old policies containing only routes.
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
