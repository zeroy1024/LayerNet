import {VersionConflict} from '@/components/version-conflict'
import {deployment,type Deployment} from '@/lib/policy/deployment'
import {useSubmission} from '@/hooks/use-submission'
import {useConfigPreview} from '@/hooks/use-config-preview'
import {draftStatus, staleTarget} from '@/lib/policy/publication'
import {ConfigImpact} from '@/components/configuration/config-impact'
import {api, type Configuration, type Network} from '@/api'
import {useId, useState} from 'react'
import {ArrowUpRight, CircleAlert} from 'lucide-react'
import {
  Alert, AlertDescription, Button, Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader,
  SheetTitle, ScrollPanel,
} from '@/components/ui'
import {ReviewChanges} from '@/components/review'
import {policyApi, type Policy} from '@/policy'
import {useOverlay} from '@/hooks/use-overlay'
import {useReviewStep} from '@/hooks/use-review-step'

export function NetworkReviewSheet({network,config,draft,changes,newRange,mtuChanged,unavailable,onClose,onPublished}:{
  network:Network
  config?:Configuration
  draft:Policy
  changes:string[]
  newRange?:boolean
  mtuChanged?:boolean
  unavailable?:string
  onClose:()=>void
  onPublished:(delivery?:Deployment)=>void
}) {
  const [base] = useState(network)
  const [reviewed] = useState(changes)
  const {pending,error,begin,fail}=useSubmission<'publish'>()
  const errorId = useId()
  const {rootProps, close} = useOverlay(onClose, pending)
  const {canConfirm, titleRef} = useReviewStep(true)
  const stale = staleTarget(base,network)
  const {blocked}=draftStatus({open:rootProps.open,pending,stale,unavailable})
  const preview=useConfigPreview(base,config,draft,{review:true,enabled:!blocked,canConfirm})

  async function confirm() {
    if (!preview.confirmable || !begin('publish')) return
    try {
      if (config) await api.updateConfig(base, config, draft)
      else await policyApi.save(base, draft)
      onPublished(deployment(base,preview.query.data?.affected))
      close()
    } catch (e) {
      fail(e)
    }
  }

  return <Sheet {...rootProps}>
    <SheetContent showCloseButton={!pending}>
      <SheetHeader>
        <SheetTitle ref={titleRef} tabIndex={-1}>预览网络变更</SheetTitle>
        <SheetDescription className="sr-only">确认网络配置变更与受影响的节点。</SheetDescription>
      </SheetHeader>
      <ScrollPanel className="body-fields" aria-describedby={error ? errorId : undefined}>
        <div className="summary">
          <div className="min-w-0 flex-1">
            <strong>{base.name}</strong>
            <div className="sub">{base.cidr}</div>
          </div>
          <span className="sub">v{base.revision}</span>
        </div>
        <section className="note-stack">
          <ReviewChanges changes={stale?reviewed:changes} title={stale?'我的修改':undefined}/>
          {newRange && <p className="notice">请确认手动填写的转发目标和防火墙网段仍然有效。</p>}
        </section>
        {!stale && !unavailable && <ConfigImpact network={network} preview={preview} blocked={blocked} mtuChanged={!!mtuChanged}/>}
        {stale && !pending && <VersionConflict id={errorId} base={base.revision} current={network.revision}
          error={error} action="请返回草稿，重新载入后核对修改。"/>}
        {!stale && error && <Alert id={errorId} variant="destructive"><CircleAlert/><AlertDescription>{error}</AlertDescription></Alert>}
      </ScrollPanel>
      <SheetFooter>
        <Button type="button" variant="ghost" disabled={pending} onClick={close}>{stale && !pending?'返回草稿':'返回修改'}</Button>
        <Button type="button" disabled={!preview.confirmable} onClick={()=>void confirm()}>
          {!pending && <ArrowUpRight/>}{pending ? '提交中…' : '确认发布'}
        </Button>
      </SheetFooter>
    </SheetContent>
  </Sheet>
}
