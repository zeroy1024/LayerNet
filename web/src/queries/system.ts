import {queryOptions} from '@tanstack/react-query'
import {maintenanceApi} from '../api/maintenance.ts'
import {sessionApi} from '../api/session.ts'
import {systemApi} from '../api/system.ts'
import {keys} from './keys.ts'

export const statusOptions=queryOptions({
  queryKey:keys.status,queryFn:({signal})=>systemApi.status(signal),retry:false,
})
export const gatewayOptions=queryOptions({
  queryKey:keys.gateway,queryFn:({signal})=>systemApi.gateway(signal),retry:false,
})
export const maintenanceOptions=queryOptions({
  queryKey:keys.maintenance,queryFn:({signal})=>maintenanceApi.status(signal),refetchInterval:30_000,
})
export const sessionOptions=queryOptions({
  queryKey:keys.session,queryFn:({signal})=>sessionApi.read(signal),
})
export const incidentsOptions=queryOptions({
  queryKey:keys.incidents,queryFn:({signal})=>systemApi.events(signal),refetchInterval:15_000,retry:false,
})
export const measurementsOptions=(range:'1h'|'24h')=>queryOptions({
  queryKey:keys.measurements(range),queryFn:({signal})=>systemApi.history(range,signal),
  refetchInterval:range==='1h'?5000:60_000,retry:false,
})
