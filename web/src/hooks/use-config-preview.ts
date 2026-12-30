import {useQuery} from '@tanstack/react-query'
import type {Configuration,Network} from '@/api/networks'
import type {Policy} from '@/api/policy'
import {configPreviewOptions} from '@/queries/policy'
import {canPublish} from '@/lib/policy/publication'

export function useConfigPreview(base:Network,config:Configuration|undefined,draft:Policy|undefined,{
  review,enabled,canConfirm,
}:{review:boolean;enabled:boolean;canConfirm:boolean}) {
  const query=useQuery(configPreviewOptions(base,config,draft,{review,enabled}))
  const checking=query.fetchStatus!=='idle'
  const confirmable=canPublish({review,canConfirm,blocked:!enabled,checking,success:query.isSuccess,error:query.error})
  return {query,checking,confirmable}
}
