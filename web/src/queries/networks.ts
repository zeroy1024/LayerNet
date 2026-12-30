import {queryOptions} from '@tanstack/react-query'
import {api,type Network} from '../api/networks.ts'
import {historyApi} from '../api/history.ts'
import {keys} from './keys.ts'

export const networksOptions = queryOptions({
  queryKey:keys.networks,
  queryFn:({signal})=>api.list(signal),
  retry:false,
  refetchInterval:10_000,
})

export const eventsOptions = (net:Network)=>queryOptions({
  queryKey:keys.events(net.id),
  queryFn:({signal})=>historyApi.events(net,signal),
  refetchInterval:30_000,
})

export const historyOptions = (net:Network)=>queryOptions({
  queryKey:keys.history(net),
  queryFn:({signal})=>historyApi.versions(net,signal),
})

export const diffOptions = (net:Network,rev:number,base:number)=>queryOptions({
  queryKey:keys.diff(net,rev,base),
  queryFn:({signal})=>historyApi.compare(net,rev,signal),
  retry:false,gcTime:0,refetchOnWindowFocus:false,
})
