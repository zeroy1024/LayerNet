import {queryOptions,skipToken} from '@tanstack/react-query'
import type {Network,NetworkNode} from '../api/networks.ts'
import {policyApi,type Policy} from '../api/policy.ts'
import {nodeDependencies} from '../lib/node-removal.ts'
import {keys} from './keys.ts'

export function policyOptions(net?:Network) {
  return queryOptions({
    queryKey:keys.policy(net),
    queryFn:net ? ({signal})=>policyApi.read(net,signal) : skipToken,
    retry:false,
  })
}

export function removalOptions(net:Network,node?:NetworkNode) {
  return queryOptions({
    queryKey:keys.removal(net,node?.id),
    queryFn:node ? async ({signal})=>nodeDependencies(net,node,await policyApi.read(net,signal)) : skipToken,
    gcTime:0,retry:false,
  })
}

const previewDefaults = {retry:false,gcTime:0,refetchOnWindowFocus:false} as const

export function policyPreviewOptions(net:Network,draft:Policy,resetMtu:string[]|undefined,
  {review,enabled}:{review:boolean;enabled:boolean}) {
  return queryOptions({
    ...previewDefaults,
    queryKey:keys.policyPreview(net,review?{draft,resetMtu}:null),
    queryFn:()=>policyApi.preview(net,draft,undefined,resetMtu),
    enabled:review && enabled,
  })
}
