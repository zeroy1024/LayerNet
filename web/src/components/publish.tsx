import {VersionConflict} from './version-conflict'
import {useEffect,useId,type ReactNode} from 'react'
import {CircleAlert,ArrowUpRight} from 'lucide-react'
import {message} from '@/api/client'
import {
  Alert, Button, Sheet, SheetContent,
  SheetHeader, SheetTitle, SheetDescription, SheetFooter, AlertDescription,
  ScrollPanel,
} from '@/components/ui'
import {AffectedNodes, ReviewFields, ReviewWarnings, type ReviewFact} from './review'
import {ConfirmAction} from './confirm-action'
import {preventRepeat} from '@/hooks/use-review-step'
import {usePublication,type Proposal,type PublicationOptions} from './use-publication'

export interface Change extends Proposal {
  subject?:string
  facts?:ReviewFact[]
  description:string
}

interface PublishProps extends Change, PublicationOptions {
  reviewDetails?:ReactNode
  children?:ReactNode
  confirmLabel?:string
}

export function Publish(props:PublishProps) {
  const {scope,title,subject,facts,description,reviewDetails,children,danger,stop,confirmLabel}=props
  const {network,unavailable,retryPolicy}=scope
  const {
    base, compact, overlay, review, titleRef, preview, previewData, checking,
    pending, blocked, confirmable, stale, saveDirectly, submitEdit, confirm, cancel,
    error, clearError,
  }=usePublication(props,!!children)
  const {rootProps}=overlay
  const errorId=useId()
  useEffect(()=>{
    if (error) document.getElementById(errorId)?.scrollIntoView({block:'nearest'})
  },[error,errorId])

  const conflict=stale && !pending
  const feedback = <>
    {!pending && !stale && unavailable && (retryPolicy ?
      <Alert variant="destructive"><CircleAlert/><AlertDescription>{unavailable}
        <Button variant="link" type="button" onClick={retryPolicy}>重试</Button>
      </AlertDescription></Alert> : <p role="status" className="muted">{unavailable}</p>)}
    {conflict && <VersionConflict id={errorId} base={base.revision} current={network.revision} error={error}
      action={unavailable??'请关闭后重新核对配置。'}/>}
    {!stale && error && <Alert id={errorId} variant="destructive"><CircleAlert/><AlertDescription>{error}</AlertDescription></Alert>}
  </>
  const impact = !stale && !unavailable && <>
    <ReviewFields facts={facts}/>
    {checking ? <p className="muted" role="status">{preview.isPaused ? '网络连接中断，正在等待恢复…' : '正在检查变更影响…'}</p>
      : preview.error ? <Alert variant="destructive"><CircleAlert/><AlertDescription>
        {message(preview.error)}
        <Button type="button" variant="link" disabled={blocked} onClick={()=>void preview.refetch()}>重新检查</Button>
      </AlertDescription></Alert> : previewData && <ReviewWarnings warnings={previewData.warnings}/>}
    {reviewDetails && <div className="review-details" inert={pending}>{reviewDetails}</div>}
    {!checking && !preview.error && previewData && <AffectedNodes network={network} ids={previewData.affected} impacts={previewData.impacts}/>}
  </>
  if (compact) return <ConfirmAction overlay={overlay} title={title} subject={subject} description={description}
    pending={pending} danger={danger} stop={stop} disabled={!confirmable} confirm={confirm}>
    {feedback}
    {impact}
  </ConfirmAction>

  return <Sheet {...rootProps}>
      <SheetContent showCloseButton={!pending}>
        <SheetHeader>
          <SheetTitle ref={titleRef} tabIndex={-1}>{review ? '确认变更影响' : title}</SheetTitle>
          <SheetDescription className="sr-only">{description || subject || title}</SheetDescription>
        </SheetHeader>
    <form autoComplete="off" onKeyDownCapture={preventRepeat} aria-describedby={error ? errorId : undefined}
      onChange={clearError} onSubmit={event => {
        event.preventDefault()
        void submitEdit()
      }}>
      <ScrollPanel className="body-fields" inert={pending && !review} key={review ? 'review' : 'edit'}>
        <div className="summary"><strong className="flex-1">{base.name}</strong><span className="sub">{base.cidr} · v{base.revision}</span></div>
        {review ? <>
          {feedback}
          <section><h3>{title}{subject && ' · '+subject}</h3>
            {description && <p className="hint break-words">{description}</p>}</section>
          {conflict?<ReviewFields facts={facts}/>:impact}
        </> : children}
        {!review && feedback}
      </ScrollPanel>
      <SheetFooter>
        <Button type="button" variant="ghost" disabled={pending}
          onClick={cancel}>
          {review && children ? conflict?'查看草稿':'返回修改' : '取消'}
        </Button>
        {review ? <Button key="confirm" type="button" variant={danger || stop ? 'destructive' : 'default'}
          disabled={!confirmable} onClick={confirm}>
          <ArrowUpRight />{pending ? '提交中…' : confirmLabel ?? (danger || stop ? title : '确认发布')}
        </Button> : <Button key="preview" type="submit" disabled={blocked}>
          {pending ? '提交中…' : saveDirectly ? '保存修改' : '预览变更'}
        </Button>}
      </SheetFooter>
    </form>
      {overlay.guard}
      </SheetContent>
    </Sheet>
}
