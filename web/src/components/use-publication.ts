import {deployment} from '@/lib/policy/deployment'
import {useLayoutEffect,useRef,useState} from 'react'
import {useQuery} from '@tanstack/react-query'
import {message} from '@/api/client'
import type {Network} from '@/api/networks'
import {policyApi,type Policy,type Preview} from '@/api/policy'
import {policyPreviewOptions} from '@/queries/policy'
import {staleTarget,draftStatus,directSave,canPublish,requiresConfirmation} from '@/lib/policy/publication'
import {useReviewStep} from '@/hooks/use-review-step'
import {useSubmission} from '@/hooks/use-submission'
import {useDraftOverlay} from './draft-guard'
import type {Scope} from './policy-scope'

export interface Proposal {
  title:string
  draft:Policy
  danger?:boolean
  stop?:boolean
  batch?:boolean
}

export type PolicySaved = (base:Network, saved:Policy)=>void

export interface PublicationOptions extends Proposal {
  scope:Scope
  // Raw inputs that do not yet have a policy representation, e.g. a DERP map.
  inputDirty?:boolean
  resetMtu?:string[]
  onClose:()=>void
  onPublished?:PolicySaved
  disabled?:boolean
  direct?:boolean
}

function publishedMessage(title: string, preview: Preview) {
  return preview.affected.length ? title+' · 已保存，涉及 '+preview.affected.length+' 台节点。' : title+'已保存。'
}

// Opening captures the version. Polling can invalidate an editor but must not
// change the revision we send or silently apply a draft over newer rules.
export function usePublication({scope,title,draft,resetMtu,onClose,onPublished,danger,disabled,
  direct,batch,stop,inputDirty}:PublicationOptions,hasEditor:boolean) {
  const {network,onSuccess,unavailable}=scope
  const [base] = useState(network)
  const compact = !hasEditor && !batch
  const {review:reviewing, startReview, back, canConfirm, titleRef} = useReviewStep(!!batch && !hasEditor)
  const review = compact || reviewing
  const [prefetched, setPrefetched] = useState<Preview>()
  const {pending,error,setError,begin,release,fail}=useSubmission<'publish'>()
  const proposal = hasEditor ? JSON.stringify({draft,resetMtu}) : ''
  const [initialDraft] = useState(proposal)
  const overlay = useDraftOverlay(onClose, pending, hasEditor && (!!inputDirty || initialDraft!==proposal))
  const {rootProps, close} = overlay
  const stale = staleTarget(base,network)
  const {unavailableDraft,blocked}=draftStatus({open:rootProps.open,disabled,stale,unavailable,pending})
  // A direct save spans two requests. A changed proposal, stale base,
  // loss of availability or unmount invalidates the pending preview.
  const previewEpoch = useRef(0)
  useLayoutEffect(()=>()=>{previewEpoch.current++},[unavailableDraft, proposal])
  const saveDirectly = directSave({direct,danger,stop,batch})
  const preview=useQuery(policyPreviewOptions(base,draft,resetMtu,{
    review,enabled:!unavailableDraft&&!prefetched,
  }))
  const previewData = prefetched ?? preview.data
  const checking = !prefetched && preview.fetchStatus !== 'idle'
  const confirmable = canPublish({review,canConfirm:compact||canConfirm,blocked,checking,
    success:!!previewData,error:preview.error})

  async function commit(checked:Preview) {
    const saved=await policyApi.save(base, draft, resetMtu)
    onPublished?.(base,saved)
    onSuccess(publishedMessage(title, checked),deployment(base,checked.affected))
    close()
  }

  async function submitEdit() {
    if (review || blocked) return
    if (!saveDirectly) {
      setError('')
      setPrefetched(undefined)
      startReview()
      return
    }
    if (!begin('publish')) return
    try {
      const epoch = previewEpoch.current
      const res = await policyApi.preview(base, draft, undefined, resetMtu)
      if (epoch !== previewEpoch.current) {
        release()
        return
      }
      if (requiresConfirmation(res)) {
        setPrefetched(res)
        release()
        startReview()
        return
      }
      await commit(res)
    } catch (e) {
      fail(e)
    }
  }

  async function confirm() {
    if (!confirmable || !previewData) return
    if (!begin('publish')) return
    try {
      await commit(previewData)
    } catch (e) {
      fail(e)
    }
  }

  function cancel() {
    if (review && hasEditor) {
      if (preview.error) setError(message(preview.error))
      setPrefetched(undefined)
      back()
    } else close()
  }

  return {
    base, compact, overlay, review, titleRef, preview, previewData, checking,
    pending, blocked, confirmable, stale, saveDirectly, submitEdit, confirm, cancel,
    error, clearError:()=>setError(''),
  }
}
