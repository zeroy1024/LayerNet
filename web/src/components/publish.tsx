import {TableAction} from '@/components/table-action'
import {useEffect, useId, useState, type ReactNode} from 'react'
import {useQuery} from '@tanstack/react-query'
import {CircleAlert, ArrowUpRight} from 'lucide-react'
import {message, type Network, type NetworkNode} from '../api'
import {policyApi, type Policy, type Preview, type Telemetry} from '../policy'
import {
  Alert, Button, Field, FieldLabel, FieldError, Input, Sheet, SheetContent,
  Combobox, ComboboxTrigger, ComboboxValue, ComboboxContent, ComboboxInput, ComboboxEmpty, ComboboxList, ComboboxItem,
  HelpTip,
  SheetHeader, SheetTitle, SheetDescription, SheetFooter, AlertDescription,
  ScrollPanel,
} from '@/components/ui'
import {AffectedNodes, ReviewFields, ReviewWarnings, type ReviewFact} from './review'
import {ConfirmAction} from './confirm-action'
import {useDraftOverlay} from './draft-guard'
import {portLimits} from '@/lib/network-fields'
import {preventRepeat, useReviewStep} from '@/lib/use-review-step'

export interface Scope {
  focus?:string
  matches?:string[]
  network: Network
  policy: Policy
  stats?: Telemetry
  statsPending?: boolean
  unavailable?: string
  retryPolicy?: () => void
  onSuccess: (text: string) => void
  enroll: () => void
}

export function lookup(network: Network, id: string) {
  return network.nodes.find(n => n.id === id)?.name ?? '已移除的节点'
}

export function upsert<T extends {id: string}>(list:T[], item:T) {
  return list.some(x => x.id === item.id) ? list.map(x => x.id === item.id ? item : x) : [...list, item]
}

export function Header({title, count, note, help, helpId, children}:{
  title:string; count?:number; note?:string; help?:string; helpId?:string; children?:ReactNode
}) {
  return (
    <div className="feature-head">
      <div>
        <div className="help-caption">
          <h2>{title}{count !== undefined && <small> {count}</small>}</h2>
          {help && <HelpTip label={title} descriptionId={helpId}>{help}</HelpTip>}
        </div>
        {note && <p>{note}</p>}
      </div>
      {children && <div className="feature-actions">{children}</div>}
    </div>
  )
}


export function Actions({name, edit, remove, disabled, disableRemove, children}:{
  name:string; edit:()=>void; remove:()=>void; disabled?:boolean; disableRemove?:boolean; children?:ReactNode
}) {
  return <div className="entity-actions">
    {children}
    <TableAction action="edit" target={name} disabled={disabled} onClick={edit}/>
    <TableAction action="delete" target={name} disabled={disabled || disableRemove} onClick={remove}/>
  </div>
}


type Member = Pick<NetworkNode, 'id' | 'name' | 'ip'>

export function nodeLabel(node:Member) {
  return node.ip ? node.name+' · '+node.ip : node.name
}

// Resolve the selected ID against the latest snapshot. The search input lives
// inside the popup so Base UI clears its filter independently of the selection.
export function nodeChoices<T extends Member>(nodes:T[], id:string | undefined) {
  return {
    items:nodes,
    value:nodes.find(n=>n.id===id) ?? null,
    itemToStringLabel:nodeLabel,
    itemToStringValue:(node:T)=>node.id,
    isItemEqualToValue:(item:T,selected:T)=>item.id===selected.id,
    filter:(node:T,query:string)=>node.name.toLowerCase().includes(query.toLowerCase()) || node.ip.includes(query),
    autoHighlight:true,
  }
}

export function ChooseNode({network, label, value, change, disabled = []}:{
  network:Network; label:string; value:string; change:(id:string)=>void; disabled?:string[]
}) {
  const id = useId()
  const choices = nodeChoices(network.nodes, disabled.includes(value) ? undefined : value)
  const invalid = !choices.value
  return <Field data-invalid={invalid}>
    <FieldLabel htmlFor={id}>{label}</FieldLabel>
    <Combobox {...choices} required onValueChange={item=>{
      if (item && item.id!==value && !disabled.includes(item.id) && network.nodes.some(n=>n.id===item.id)) change(item.id)
    }}>
      <ComboboxTrigger id={id} render={<Button variant="outline"/>} aria-label={label}
        aria-invalid={invalid} aria-describedby={invalid ? id+'-error' : undefined}>
        <span className="min-w-0 truncate"><ComboboxValue placeholder="请选择节点"/></span>
      </ComboboxTrigger>
      <ComboboxContent>
        <ComboboxInput showTrigger={false} aria-label={'搜索'+label} placeholder="搜索名称或虚拟 IP"/>
        <ComboboxEmpty>没有匹配的节点</ComboboxEmpty>
        <ComboboxList>{(n:NetworkNode)=>
          <ComboboxItem key={n.id} value={n} disabled={disabled.includes(n.id)}>
            <span className="min-w-0 wrap-anywhere">{nodeLabel(n)}{n.observing ? ' · 待接管' : ''}{n.online ? '' : ' · 未连接'}</span>
          </ComboboxItem>}
        </ComboboxList>
      </ComboboxContent>
    </Combobox>
    {invalid && <FieldError id={id+'-error'}>请选择{label}。</FieldError>}
  </Field>
}

export function PortField({label, value, change}: {label:string; value:number; change:(value:number)=>void}) {
  const id = useId()
  const [invalid, setInvalid] = useState(false)
  return <Field data-invalid={invalid}><FieldLabel><span>{label}</span>
    <Input {...portLimits}
      aria-invalid={invalid} aria-describedby={invalid ? id : undefined} onInvalid={()=>setInvalid(true)}
      value={value || ''} onChange={e=>{
        if (invalid) setInvalid(!e.target.validity.valid)
        change(Number(e.target.value))
      }} /></FieldLabel>
    {invalid && <FieldError id={id}>端口须为 1 至 65535 的整数。</FieldError>}
  </Field>
}


export interface Change {
  title: string
  subject?: string
  facts?: ReviewFact[]
  description: string
  draft: Policy
  danger?: boolean
  stop?: boolean
  batch?: boolean
}

interface PublishProps extends Change {
  scope: Scope
  resetMtu?: string[]
  reviewDetails?: ReactNode
  children?: ReactNode
  onClose: () => void
  onPublished?: () => void
  disabled?: boolean
  direct?: boolean
  confirmLabel?: string
}

function publishedMessage(title: string, preview: Preview) {
  return preview.affected.length ? title+'已发布 · 涉及 '+preview.affected.length+' 台节点，实际生效以同步状态为准。' : title+'已保存。'
}

// Opening captures the version. Polling can invalidate an editor but must not
// change the revision we send or silently apply a draft over newer rules.
export function Publish({scope, title, subject, facts, description, draft, resetMtu, reviewDetails, children, onClose, onPublished, danger, disabled, direct, batch, stop, confirmLabel}: PublishProps) {
  const {network, onSuccess, unavailable, retryPolicy} = scope
  const [base] = useState(network)
  const compact = !children && !batch
  const {review:reviewing, startReview, back, canConfirm, titleRef} = useReviewStep(!!batch && !children)
  const review = compact || reviewing
  const [prefetched, setPrefetched] = useState<Preview>()
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const errorId = useId()
  const [initialDraft] = useState(()=>children ? JSON.stringify({draft,resetMtu}) : '')
  const overlay = useDraftOverlay(onClose, pending, !!children && initialDraft!==JSON.stringify({draft,resetMtu}))
  const {rootProps, close} = overlay
  const stale = network.id !== base.id || network.revision !== base.revision
  const unavailableDraft = !rootProps.open || disabled || stale || !!unavailable
  const blocked = unavailableDraft || pending
  const saveDirectly = !!direct && !danger && !stop && !batch
  const preview = useQuery({
    queryKey: ['preview', base.id, base.revision, review ? {draft,resetMtu} : null],
    queryFn: () => policyApi.preview(base, draft, undefined, resetMtu),
    retry: false,
    gcTime: 0,
    enabled: review && !unavailableDraft && !prefetched,
    refetchOnWindowFocus: false,
  })
  const previewData = prefetched ?? preview.data
  const checking = !prefetched && preview.fetchStatus !== 'idle'
  const confirmable = review && (compact || canConfirm) && !blocked && !!previewData && !checking && !preview.error

  async function submitEdit() {
    if (review || blocked) return
    setError('')
    if (!saveDirectly) {
      setPrefetched(undefined)
      startReview()
      return
    }
    setPending(true)
    try {
      const res = await policyApi.preview(base, draft, undefined, resetMtu)
      const hasRebuild = Object.values(res.impacts ?? {}).includes('rebuild')
      if (hasRebuild || (res.affected.length > 0 && res.warnings.length > 0)) {
        setPrefetched(res)
        setPending(false)
        startReview()
        return
      }
      await policyApi.save(base, draft, resetMtu)
      onPublished?.()
      onSuccess(publishedMessage(title, res))
      close()
    } catch (e) {
      setError(message(e))
      setPending(false)
    }
  }

  async function confirm() {
    if (!confirmable) return
    setPending(true)
    setError('')
    try {
      await policyApi.save(base, draft, resetMtu)
      onPublished?.()
      onSuccess(publishedMessage(title, previewData))
      close()
    } catch (e) {
      setError(message(e))
      setPending(false)
    }
  }

  useEffect(()=>{
    if (error) document.getElementById(errorId)?.scrollIntoView({block:'nearest'})
  },[error,errorId])

  const feedback = <>
    {!pending && unavailable && (retryPolicy ?
      <Alert variant="destructive"><CircleAlert/><AlertDescription>{unavailable}
        <Button variant="link" type="button" onClick={retryPolicy}>重试</Button>
      </AlertDescription></Alert> : <p role="status" className="muted">{unavailable}</p>)}
    {stale && !pending && <Alert variant="destructive"><CircleAlert/><AlertDescription>网络版本已更新，请关闭并重新检查配置。</AlertDescription></Alert>}
    {error && <Alert id={errorId} variant="destructive"><CircleAlert/><AlertDescription>{error}</AlertDescription></Alert>}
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
      onChange={()=>setError('')} onSubmit={event => {
        event.preventDefault()
        void submitEdit()
      }}>
      <ScrollPanel className="body-fields" inert={pending && !review} key={review ? 'review' : 'edit'}>
        <div className="summary"><strong className="flex-1">{base.name}</strong><span className="sub">{base.cidr} · v{base.revision}</span></div>
        {review ? <>
          {feedback}
          <section><h3>{title}{subject && ' · '+subject}</h3>
            {description && <p className="hint break-words">{description}</p>}</section>
          {impact}
        </> : children}
        {!review && feedback}
      </ScrollPanel>
      <SheetFooter>
        <Button type="button" variant="ghost" disabled={pending}
          onClick={() => {
            if (review && children) {
              if (preview.error) setError(message(preview.error))
              setPrefetched(undefined)
              back()
            } else close()
          }}>
          {review && children ? '返回修改' : '取消'}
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
