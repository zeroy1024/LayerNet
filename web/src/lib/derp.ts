import type {NetworkNode} from '../api'
import type {Policy,Telemetry} from '../policy'
import type {Derp,DerpEndpoint} from './network-options'

export const derpLimit=256
export const sourceLimit=1024*1024
export type DerpMap = {endpoints:DerpEndpoint[];skipped:number}

export function sourceError(value:string,file=false) {
  if (new TextEncoder().encode(value).length>sourceLimit) return 'DERP Map 原文不能超过 1 MiB。'
  const raw=value.trim()
  if (file || raw.startsWith('{')) {
    try {
      if (raw.startsWith('{') && JSON.parse(raw)) return ''
    } catch { /* Render the same message for any malformed document. */ }
    return '请选择或粘贴有效的 DERP Map JSON 对象。'
  }
  if (/^https:\/\/[^/?#@]+/i.test(raw) && !/[\s\p{Cc}#\\]/u.test(raw)) {
    try {
      const url=new URL(raw)
      if (!url.username && !url.password && !raw.split('/')[2].includes('@') && url.port!=='0') return ''
    } catch { /* Report the accepted formats below. */ }
  }
  return '请填写 DERP Map JSON 或公网 HTTPS 地址，地址不可包含用户信息或片段。'
}

// ET accepts only a host and port. Compare canonical addresses so equivalent
// spellings cannot be added twice, even if an existing entry is switched off.
export function normalizeDerpUrl(raw:string):string|undefined {
  if (raw.length>266 || /[\s\p{Cc}]/u.test(raw)) return
  const parts=/^derp:\/\/(\[[\da-f:.]+\]|[\da-z.-]+)(?::(\d+))?\/?$/i.exec(raw)
  if (!parts) return
  let host:string
  try {host=new URL('https://'+parts[1]).hostname} catch {return}
  const port=Number(parts[2]??443)
  if (port<1 || port>65535) return
  if (host.startsWith('[')) {
    if (host==='[::]' || /^\[ff[\da-f]{2}:/.test(host)) return
  } else {
    if (host.length>253 || host.split('.').some(label=>!/^([a-z0-9]|[a-z0-9][a-z0-9-]{0,61}[a-z0-9])$/.test(label))) return
    if (/^[.\d]+$/.test(host)) {
      const first=Number(host.split('.')[0])
      if (host!==parts[1] || host==='0.0.0.0' || host==='255.255.255.255' || (first>=224 && first<=239)) return
    }
  }
  return 'derp://'+host+':'+port
}

export function regionError(value:string) {
  return !value.trim() || [...value].length>80 || /\p{Cc}/u.test(value)
    ? '地区需为 1 至 80 个字符，不能包含控制字符。' : ''
}

export function derpCandidates(saved:DerpEndpoint[],result:DerpMap) {
  const seen=new Set(saved.map(entry=>normalizeDerpUrl(entry.url)))
  const candidates:DerpEndpoint[]=[]
  let duplicates=0, skipped=result.skipped
  for (const item of result.endpoints) {
    const url=normalizeDerpUrl(item.url)
    if (!url || (item.region!==undefined && regionError(item.region))) {skipped++;continue}
    if (seen.has(url)) {duplicates++;continue}
    seen.add(url)
    candidates.push({...item,url})
  }
  return {candidates,duplicates,skipped}
}

export function matchEndpoint(item:DerpEndpoint,query:string) {
  const key=query.trim().toLowerCase()
  return !key || item.url.toLowerCase().includes(key) || !!item.region?.toLowerCase().includes(key)
}

export function derpDraft(policy:Policy,derp:Derp):Policy {
  const options={...policy.network_options,secure_mode:true}
  if (!derp.enabled && !derp.endpoints.length) delete options.derp
  else options.derp=derp
  return {...policy,network_options:options}
}

export function derpReports(nodes:NetworkNode[],policy:Policy,stats?:Telemetry) {
  const reports=new Map(stats?.nodes.filter(row=>row.online).map(row=>[row.id,row.stats]))
  const {credentials,derp,secure_mode}=policy.network_options??{}
  const active=!!(derp?.enabled && secure_mode && derp.endpoints.some(e=>e.enabled))
  return nodes.map(node=>{
    const credential=!!credentials?.[node.id]
    const included=active && !credential && !node.observing && !node.revoked
    const synced=included && node.online && node.state==='applied' && node.applied_revision===node.revision
    const report=synced ? reports.get(node.id) : undefined
    const overlay=!!report?.derp_overlay
    const routes=report?.routes.filter(route=>route.via_derp).length??0
    return {node,credential,included,synced,overlay,routes}
  })
}
