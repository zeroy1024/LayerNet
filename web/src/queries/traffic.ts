import {useQuery} from '@tanstack/react-query'
import {telemetryApi} from '../api/telemetry.ts'
import type {Network} from '../api/networks.ts'
import {keys} from './keys.ts'

export function useSamples(network:Network,nodeId:string) {
  return useQuery({
    queryKey:keys.samples(network.id,nodeId),
    queryFn:({signal})=>telemetryApi.samples(network,nodeId,signal),
    enabled:network.nodes.length>0,
    staleTime:15_000,refetchInterval:30_000,
  })
}

export function useOverviewSamples(network:Network) {
  return useQuery({
    queryKey:keys.overviewSamples(network),
    queryFn:({signal})=>telemetryApi.overview(network,signal),
    enabled:network.nodes.length>0,
    staleTime:15_000,refetchInterval:30_000,
  })
}
