import {useEffect, useMemo, useReducer, useState} from 'react'
import {useQuery} from '@tanstack/react-query'
import {pathOf, request, serverNowSec, type Network} from '../api.ts'
import type {Telemetry} from '../policy.ts'

// A cached snapshot may outlive an individual report, even while a request
// hangs. Keep valid members, but discard aggregates computed over a different set.
export function freshSnapshot(network:Network, data:Telemetry, now:number) {
  const members = new Map(network.nodes.map(n=>[n.id,n]))
  let changed = data.nodes.length !== members.size
  let expires = Infinity
  const nodes = data.nodes.map(row=>{
    const node = members.get(row.id)
    if (!node || row.online !== node.online || row.revision !== node.revision ||
      (row.stats && (!row.online || node.revoked || !row.updated_at || Math.abs(now-row.updated_at)>=30))) {
      changed = true
      return {...row,stats:null,updated_at:0}
    }
    if (row.stats) expires = Math.min(expires,row.updated_at+30)
    return row
  })
  const snapshot = changed ? {...data,summary:undefined,
    nodes:nodes.map(n=>({...n,direct:undefined,rank:undefined}))} : data
  return {snapshot,expires}
}

export function useTelemetry(network:Network, enabled:boolean) {
  const query = useQuery({
    queryKey:['stats', network.id], queryFn:()=>request<Telemetry>(pathOf(network)+'/telemetry'),
    enabled, staleTime:4000, refetchInterval:10_000, retry:false,
  })
  const [tick,expire]=useReducer(n=>n+1,0)
  const {snapshot,expires}=useMemo(()=>enabled && query.data ?
    freshSnapshot(network,query.data,serverNowSec()) : {snapshot:undefined,expires:Infinity},
    [network,query.data,enabled,tick])
  useEffect(()=>{
    if (!Number.isFinite(expires)) return
    const timer=window.setTimeout(expire,Math.max(0,(expires-serverNowSec())*1000)+1)
    return ()=>window.clearTimeout(timer)
  },[expires,tick])
  return {...query,data:snapshot}
}

// Persist view controls only. Runtime measurements never enter browser storage.
export function useViewChoice<T extends string>(key:string, choices:readonly T[], initial:T) {
  const name = 'layernet-view-'+key
  const [value,setValue] = useState<T>(()=>{
    try {
      const saved = sessionStorage.getItem(name)
      return choices.find(item=>item===saved)??initial
    } catch { return initial }
  })
  function select(next:T) {
    setValue(next)
    try { sessionStorage.setItem(name,next) } catch { /* Storage can be disabled. */ }
  }
  return [value,select] as const
}

export function invalidations(events:ReadonlySet<string>) {
  if (events.has('refresh')) return ['networks','events','history','stats','status','gateway'].map(key=>[key])
  const keys = new Set<string>()
  for (const event of events) {
    const [kind,id] = event.split(':')
    if (!id) continue
    if (kind==='config' || kind==='node') {
      keys.add('networks')
      keys.add('status')
      keys.add('events:'+id)
      keys.add('stats:'+id)
      if (kind==='config') keys.add('history:'+id)
    } else if (kind==='events') {
      keys.add('networks')
      keys.add(event)
    } else if (kind==='stats') keys.add(event)
  }
  return Array.from(keys,key=>key.split(':'))
}
