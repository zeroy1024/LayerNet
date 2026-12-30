import {queryOptions,skipToken} from '@tanstack/react-query'
import type {Network,NetworkNode} from '../api/networks.ts'
import {policyApi} from '../api/policy.ts'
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
