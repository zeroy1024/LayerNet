import {useEffect, useMemo, useReducer} from 'react'
import {useQuery} from '@tanstack/react-query'
import {serverNowSec} from '../api/client.ts'
import {telemetryApi} from '../api/telemetry.ts'
import type {Network} from '../api/networks.ts'
import {freshSnapshot} from '../lib/runtime.ts'
import {keys} from './keys.ts'

export function useTelemetry(network:Network, enabled:boolean) {
  const query = useQuery({
    queryKey:keys.stats(network.id), queryFn:({signal})=>telemetryApi.stats(network,signal),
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
