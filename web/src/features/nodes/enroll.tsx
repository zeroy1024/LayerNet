import {ReviewFields} from '@/components/review'
import {useId, useState} from 'react'
import {useForm} from 'react-hook-form'
import {useQuery} from '@tanstack/react-query'
import {CircleAlert, Network as NetworkIcon} from 'lucide-react'
import {message, type Enrollment, type Network, type NetworkNode} from '@/api'
import {addressError, addressUsage, nameError, networkHints, networkPool, occupiedAddresses} from '@/lib/network-fields'
import {nodeApi} from '@/api/nodes'
import {policyOptions} from '@/queries/policy'
import {
  Alert, AlertDescription, AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, Button, Dialog,
  DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter, Field, FieldLabel,
  HelpLabel, FieldDescription, FieldError, Input, ScrollPanel,
} from '@/components/ui'
import {useDraftOverlay} from '@/components/draft-guard'
import {useCredentialWarning} from '@/hooks/use-overlay'
import {preventRepeat} from '@/hooks/use-review-step'
import {OverviewNotice, type OverviewStatus} from '@/components/status'
import {GrantImpact} from './grant-impact'
import {EnrollmentResult} from './enrollment-result'

interface NodeFormProps extends OverviewStatus {
  onSuccess: () => void
  onClose: () => void
  network: Network
  rotate?: NetworkNode
}

export function CreateNode({network, rotate, onClose, onSuccess, unavailable, retryOverview}: NodeFormProps) {
  const [base] = useState({network, rotate})
  const [enrollment, setEnrollment] = useState<Enrollment>()
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const id = useId()
  const {register, handleSubmit, formState:{errors,isDirty}} = useForm<{name:string;ip:string}>({
    defaultValues:{name:'',ip:''},
  })
  const {rootProps, close, guard} = useDraftOverlay(onClose, pending || !!enrollment, isDirty)
  useCredentialWarning(pending && !enrollment)
  const stale = base.network.id !== network.id || base.network.revision !== network.revision ||
    base.rotate?.id !== rotate?.id || base.rotate?.revision !== rotate?.revision
  const policy = useQuery({
    ...policyOptions(base.network),
    enabled:!base.rotate && !enrollment && !stale && !unavailable,
    refetchOnWindowFocus:false, retry:false,
  })
  const ready = !!policy.data && !policy.error && policy.fetchStatus==='idle' && !stale && !unavailable
  const pool = policy.data?.ipv4_pool ?? networkPool(base.network)
  const usage = ready && policy.data ? addressUsage(pool,occupiedAddresses(base.network)) : undefined
  const automatic = ready && pool.automatic && !!usage?.remaining
  const blocked = pending || !rootProps.open || stale || !!unavailable || (base.rotate ? !!rotate?.online : !ready)

  async function submit(send: () => Promise<Enrollment>) {
    if (blocked || enrollment) return
    setPending(true)
    setError('')
    try {
      const result = await send()
      setEnrollment(result)
      onSuccess()
    } catch (e) {
      setError(message(e))
      setPending(false)
    }
  }

  if (enrollment) return <EnrollmentResult network={network} enrollment={enrollment} onClose={onClose}/>
  const notice = !pending && <OverviewNotice unavailable={stale ? '网络版本已更新，请重新打开并核对。' : unavailable}
    retryOverview={stale ? undefined : retryOverview}/>

  const original = base.rotate
  if (original) return <AlertDialog {...rootProps}>
    <AlertDialogContent className="wrap-anywhere" onKeyDownCapture={preventRepeat}>
      <ScrollPanel className="alert-dialog-body">
        <AlertDialogHeader>
          <AlertDialogTitle>{original.revoked?'重新授权节点':'轮换管理凭据'}</AlertDialogTitle>
          <AlertDialogDescription>客户端需使用新地址连接，旧地址将无法使用。</AlertDialogDescription>
        </AlertDialogHeader>
        <ReviewFields facts={[['节点名称',original.name],['所属网络',base.network.name],
          ['虚拟 IP',original.ip]]}/>
        <p className="hint">节点身份密钥将更新，重新接入时可能重建网络实例。保留现有节点 ID、虚拟 IP 和配置。</p>
        <GrantImpact network={base.network} node={original}/>
        {!pending && rotate?.online && <p role="status">节点已在线，请先断开管理连接。</p>}
        {notice}
        {error && <Alert variant="destructive"><CircleAlert/><AlertDescription>{error}</AlertDescription></Alert>}
      </ScrollPanel>
      <AlertDialogFooter>
        <AlertDialogCancel disabled={pending}>取消</AlertDialogCancel>
        <AlertDialogAction type="button" variant={original.revoked?'default':'destructive'} disabled={blocked} onClick={()=>void submit(()=>nodeApi.rotate(base.network,original))}>
          {original.revoked ? pending?'授权中…':'确认重新授权' : pending?'轮换中…':'轮换凭据'}
        </AlertDialogAction>
      </AlertDialogFooter>
    </AlertDialogContent>
  </AlertDialog>

  return (
    <Dialog {...rootProps}>
      <DialogContent showCloseButton={!pending} initialFocus={()=>document.getElementById(id+'-name-input')}>
        <DialogHeader>
          <DialogTitle>接入节点</DialogTitle>
          <DialogDescription className="sr-only">在所选网络中创建节点并生成管理凭据。</DialogDescription>
        </DialogHeader>
        <form noValidate onSubmit={handleSubmit(fields=>submit(()=>nodeApi.addNode(base.network,{
          name:fields.name.trim(), ip:fields.ip.trim() || undefined, revision:base.network.revision,
        })))} onKeyDownCapture={preventRepeat} onChange={()=>setError('')}
          aria-describedby={error ? id+'-error' : undefined} autoComplete="off">
          <ScrollPanel className="body-fields">
            <div className="summary">
              <NetworkIcon className="blue" size="var(--icon-md)" />
              <div className="min-w-0 flex-1"><strong>{base.network.name}</strong><div className="muted">{base.network.cidr}</div></div>
              <span className="sub">继承 MTU {base.network.mtu} B</span>
            </div>
            <Field data-invalid={!!errors.name}>
              <HelpLabel htmlFor={id+'-name-input'} label="节点名称" descriptionId={id+'-hostname'}
                help="1 至 32 个英文字母、数字或短横线，首尾须为字母或数字。"/>
              <Input id={id+'-name-input'} placeholder={networkHints.node} disabled={pending} required maxLength={32} spellCheck={false}
                aria-invalid={!!errors.name} aria-describedby={id+'-hostname'+(errors.name ? ' '+id+'-name' : '')}
                {...register('name',{validate:value=>nameError(value,base.network)||true})}/>
              <FieldError id={id+'-name'}>{errors.name?.message}</FieldError>
            </Field>
            <Field data-invalid={!!errors.ip}><FieldLabel><span>虚拟 IPv4{automatic?'（可选）':''}</span>
              <Input disabled={pending || !ready} required={ready && !automatic} spellCheck={false}
                placeholder={!ready ? undefined : automatic ? '留空自动分配' : networkHints.address(base.network.cidr)}
                aria-invalid={!!errors.ip} aria-describedby={id+'-range'+(errors.ip ? ' '+id+'-ip' : '')}
                {...register('ip',{validate:value=>!ready || (automatic && !value.trim()) ||
                  addressError(value,base.network) || true})}/>
            </FieldLabel>
              <FieldDescription id={id+'-range'} role="status">
                {ready
                ? automatic ? '留空预计分配 '+usage?.next+'，地址池还剩 '+usage?.remaining+' 个地址。'
                  : pool.automatic ? '自动地址池已满。请在网段内指定空闲地址，或先调整地址池。'
                  : '自动分配已关闭，请填写 '+network.cidr+' 内的可用地址。'
                : stale || unavailable || policy.error ? '地址分配策略尚未确认。'
                  : policy.isPaused ? '网络连接中断，正在等待恢复…' : '正在读取地址分配策略…'}</FieldDescription>
              <FieldError id={id+'-ip'}>{errors.ip?.message}</FieldError>
            </Field>
            {notice}
            {!stale && !unavailable && policy.error && <Alert variant="destructive"><CircleAlert/><AlertDescription>
              {message(policy.error)} <Button type="button" variant="link" disabled={policy.isFetching} onClick={()=>void policy.refetch()}>重试</Button>
            </AlertDescription></Alert>}
            {error && <Alert id={id+'-error'} variant="destructive"><CircleAlert/><AlertDescription>{error}</AlertDescription></Alert>}
          </ScrollPanel>
          <DialogFooter>
            <Button type="button" variant="ghost" disabled={pending} onClick={close}>取消</Button>
            <Button type="submit" disabled={blocked}>{pending ? '创建中…' : '生成管理地址'}</Button>
          </DialogFooter>
        </form>
        {guard}
      </DialogContent>
    </Dialog>
  )
}
