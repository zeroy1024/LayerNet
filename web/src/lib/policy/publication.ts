import type {Network,NetworkNode} from '../../api/networks.ts'
import type {Preview} from '../../api/policy.ts'

type Revision = Pick<Network,'id'|'revision'>
type Member = Pick<NetworkNode,'id'|'revision'|'instance_id'>

// Overview refreshes can invalidate a snapshot, never advance its revision.
export function staleTarget(base:Revision,network:Revision,original?:Member,current?:Member) {
  return network.id!==base.id || network.revision!==base.revision ||
    original?.id!==current?.id || original?.revision!==current?.revision ||
    original?.instance_id!==current?.instance_id
}

export function draftStatus({open,stale,disabled,unavailable,pending}:{
  open:boolean; stale:boolean; disabled?:boolean; unavailable?:string; pending:boolean
}) {
  // A direct save remains eligible while its own preview request is pending.
  const unavailableDraft = !open || !!disabled || stale || !!unavailable
  return {unavailableDraft,blocked:unavailableDraft||pending}
}

export function canPublish({review,canConfirm,blocked,checking,success,error}:{
  review:boolean; canConfirm:boolean; blocked:boolean; checking:boolean; success:boolean; error:unknown
}) {
  return review && canConfirm && !blocked && success && !checking && !error
}

export function directSave({direct,danger,stop,batch}:{
  direct?:boolean; danger?:boolean; stop?:boolean; batch?:boolean
}) {
  return !!direct && !danger && !stop && !batch
}

export function requiresConfirmation(result:Preview) {
  return Object.values(result.impacts??{}).includes('rebuild') ||
    (result.affected.length>0 && result.warnings.length>0)
}
