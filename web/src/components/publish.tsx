import {useId, useState, type ReactNode} from 'react'
import {useQuery} from '@tanstack/react-query'
import {CircleAlert, ChevronRight, ArrowUpRight, Pencil, Trash2} from 'lucide-react'
import {message, type Network, type NetworkNode} from '../api'
import {policyApi, type Policy, type Preview, type Telemetry} from '../policy'
import {
  Alert, Button, Collapsible, CollapsibleContent, CollapsibleTrigger, Field, FieldLabel, FieldError, Input, Sheet, SheetContent,
  Combobox, ComboboxTrigger, ComboboxValue, ComboboxContent, ComboboxInput, ComboboxEmpty, ComboboxList, ComboboxItem,
  Tooltip, TooltipTrigger, TooltipContent, HelpTip,
  SheetHeader, SheetTitle, SheetDescription, SheetFooter, AlertDescription,
  ScrollPanel,
} from '@/components/ui'
import {useOverlay} from '@/lib/use-overlay'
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


export function AffectedNodes({network,ids,impacts}:{network:Network;ids:string[];impacts?:Preview['impacts']}) {
  const retained=network.nodes.filter(n=>impacts?.[n.id]==='unchanged')
  const nodes=new Map(network.nodes.map(n=>[n.id,n]))
  return <>
    <div className="heading">
      <div className="help-caption"><h3>运行配置变化</h3>
        {ids.length>0 && <HelpTip label="运行配置变化">按当前与目标配置估算。下发时会再次核对客户端实际配置。</HelpTip>}
      </div>
      <small>{ids.length} / {network.nodes.length} 个节点受影响</small>
    </div>
    {ids.length ? <dl className="affected-nodes">{ids.map(id=>{
      const node=nodes.get(id)
      const impact=impacts?.[id]
      const operation=impact==='rebuild'?'重建网络实例':impact==='patch'?'热更新':impact==='unchanged'?'无需更新':'同步配置'
      return <div key={id}>
        <dt>{node?.name??'已移除的节点'} <small>{node?.ip}</small></dt>
        <dd className={node?.online && !node.observing ? (impact==='rebuild'?'notice':'green'):'muted'}>
          {!node?'无法同步':node.revoked?'已撤销授权，停止下发':node.observing?'待接管，暂不下发':node.state==='waiting'?'接入后创建实例':
            <>{!node.online && <small className="block">等待上线</small>}{operation}</>}
        </dd>
      </div>
    })}</dl> : <p className="hint">运行配置保持不变。</p>}
    {!!retained.length && <Collapsible>
      <CollapsibleTrigger type="button">无需更新 · {retained.length} 个节点<ChevronRight/></CollapsibleTrigger>
      <CollapsibleContent className="hint">{retained.map(n=>n.name).join('、')}</CollapsibleContent>
    </Collapsible>}
  </>
}

export function Actions({name, edit, remove, disabled, disableRemove, children}:{
  name:string; edit:()=>void; remove:()=>void; disabled?:boolean; disableRemove?:boolean; children?:ReactNode
}) {
  return <div className="entity-actions">
    {children}
    <Tooltip>
      <TooltipTrigger render={<Button variant="ghost" size="icon" disabled={disabled} aria-label={'编辑 ' + name} onClick={edit}/>}>
        <Pencil/>
      </TooltipTrigger>
      <TooltipContent>编辑</TooltipContent>
    </Tooltip>
    <Tooltip>
      <TooltipTrigger render={<Button variant="ghost" size="icon" className="remove" disabled={disabled || disableRemove} aria-label={'删除 ' + name} onClick={remove}/>}>
        <Trash2/>
      </TooltipTrigger>
      <TooltipContent>删除</TooltipContent>
    </Tooltip>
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
    <Input type="number" required min={1} max={65535} step={1}
      aria-invalid={invalid} aria-describedby={invalid ? id : undefined} onInvalid={()=>setInvalid(true)}
      value={value || ''} onChange={e=>{
        if (invalid) setInvalid(!e.target.validity.valid)
        change(Number(e.target.value))
      }} /></FieldLabel>
    {invalid && <FieldError id={id}>端口须为 1 至 65535 的整数。</FieldError>}
  </Field>
}


interface PublishProps {
  scope: Scope
  title: string
  description: string
  draft: Policy
  resetMtu?: string[]
  reviewDetails?: ReactNode
  children?: ReactNode
  onClose: () => void
  onPublished?: () => void
  danger?: boolean
  disabled?: boolean
  fast?: boolean
  initialPreview?: Preview
}

function fastToast(title: string, preview: Preview) {
  const count = preview.affected.length
  return count ? title + ' · 热更新 ' + count + ' 台节点' : title + '已保存。'
}

export function useQuickPublish(scope: Scope) {
  const [busyId, setBusyId] = useState<string>()
  const [fallback, setFallback] = useState<Change & {preview?: Preview; onPublished?: () => void; reviewDetails?: ReactNode}>()

  async function run(id: string, change: Change & {onPublished?: () => void; reviewDetails?: ReactNode}) {
    if (busyId || scope.unavailable) return
    if (change.danger || change.reviewDetails) {
      setFallback(change)
      return
    }
    setBusyId(id)
    try {
      const res = await policyApi.preview(scope.network, change.draft)
      const hasRebuild = Object.values(res.impacts ?? {}).includes('rebuild')
      if (hasRebuild || res.warnings.length > 0) {
        setFallback({...change, preview: res})
        return
      }
      await policyApi.save(scope.network, change.draft)
      change.onPublished?.()
      scope.onSuccess(fastToast(change.title, res))
    } catch {
      setFallback(change)
    } finally {
      setBusyId(undefined)
    }
  }

  return {busyId, fallback, clearFallback: () => setFallback(undefined), run}
}

// Opening captures the version. Polling can invalidate an editor but must not
// change the revision we send or silently apply a draft over newer rules.
export function Publish({scope, title, description, draft, resetMtu, reviewDetails, children, onClose, onPublished, danger, disabled, fast, initialPreview}: PublishProps) {
  const {network, onSuccess, unavailable, retryPolicy} = scope
  const [base] = useState(network)
  const {review, startReview, back, canConfirm, titleRef} = useReviewStep(!children)
  const [prefetched, setPrefetched] = useState<Preview | undefined>(initialPreview)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const errorId = useId()
  const {rootProps, close} = useOverlay(onClose, pending)
  const stale = network.id !== base.id || network.revision !== base.revision
  const unavailableDraft = !rootProps.open || disabled || stale || !!unavailable
  const blocked = unavailableDraft || pending
  const canFast = !!fast && !danger && !reviewDetails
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
  const confirmable = review && canConfirm && !blocked && !!previewData && !checking && !preview.error

  async function submitEdit() {
    if (review || blocked) return
    setError('')
    if (!canFast) {
      setPrefetched(undefined)
      startReview()
      return
    }
    setPending(true)
    try {
      const res = await policyApi.preview(base, draft, undefined, resetMtu)
      const hasRebuild = Object.values(res.impacts ?? {}).includes('rebuild')
      if (hasRebuild || res.warnings.length > 0) {
        setPrefetched(res)
        setPending(false)
        startReview()
        return
      }
      await policyApi.save(base, draft, resetMtu)
      onPublished?.()
      onSuccess(fastToast(title, res))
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
      onSuccess(previewData ? fastToast(title, previewData) : '配置已保存，正在同步节点。')
      close()
    } catch (e) {
      setError(message(e))
      setPending(false)
    }
  }

  return <Sheet {...rootProps}>
      <SheetContent showCloseButton={!pending}>
        <SheetHeader>
          <SheetTitle ref={titleRef} tabIndex={-1}>{review ? '确认变更影响' : title}</SheetTitle>
          <SheetDescription className="sr-only">{description}</SheetDescription>
        </SheetHeader>
    <form autoComplete="off" onKeyDownCapture={preventRepeat} aria-describedby={error ? errorId : undefined}
      onChange={()=>setError('')} onSubmit={event => {
        event.preventDefault()
        void submitEdit()
      }}>
      <ScrollPanel className="body-fields" key={review ? 'review' : 'edit'}>
        <div className="summary"><strong className="flex-1">{base.name}</strong><span className="sub">{base.cidr} · v{base.revision}</span></div>
        {review ? <>
          <section><h3>{title}</h3><p className="hint break-words">{description}</p></section>
          {reviewDetails}
          {!stale && !unavailable && checking && <p className="muted" role="status">{preview.isPaused ? '网络连接中断，正在等待恢复…' : '正在检查配置和受影响的节点…'}</p>}
          {!stale && !unavailable && !checking && preview.error && <Alert variant="destructive"><CircleAlert/><AlertDescription>
            {message(preview.error)}
            <Button type="button" variant="link" disabled={blocked} onClick={()=>{setPrefetched(undefined); void preview.refetch()}}>重新检查</Button>
          </AlertDescription></Alert>}
          {!stale && !unavailable && !checking && !preview.error && previewData && <section>
            {previewData.warnings.map((text, index)=><p key={index} className="notice mb-3">{text}</p>)}
            <AffectedNodes network={network} ids={previewData.affected} impacts={previewData.impacts}/>
          </section>}
        </> : children}
        {!pending && unavailable && (retryPolicy ?
          <Alert variant="destructive"><CircleAlert/><AlertDescription>{unavailable}
            <Button variant="link" type="button" onClick={retryPolicy}>重试</Button>
          </AlertDescription></Alert> : <p role="status" className="muted">{unavailable}</p>)}
        {stale && !pending && <Alert variant="destructive"><CircleAlert/><AlertDescription>网络版本已更新，请关闭并重新检查配置。</AlertDescription></Alert>}
        {error && <Alert id={errorId} variant="destructive"><CircleAlert/><AlertDescription>{error}</AlertDescription></Alert>}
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
        {review ? <Button key="confirm" type="button" variant={danger ? 'destructive' : 'default'}
          disabled={!confirmable} onClick={confirm}>
          <ArrowUpRight />{pending ? '提交中…' : '确认发布'}
        </Button> : <Button key="preview" type="submit" disabled={blocked}>
          {pending ? '提交中…' : canFast ? '保存并应用' : '预览变更'}
        </Button>}
      </SheetFooter>
    </form>
      </SheetContent>
    </Sheet>
}

export type Change = {title:string; description:string; draft:Policy; danger?:boolean}
