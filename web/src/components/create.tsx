import {ReviewFields} from './review'
import { useId, useRef, useState } from 'react'
import { useForm } from 'react-hook-form'
import { skipToken, useQuery } from '@tanstack/react-query'
import { ArrowRightLeft, ChevronRight, CircleAlert, Check, Copy, Eye, EyeOff, Globe, KeyRound, Network as NetworkIcon, Route, ShieldCheck, Terminal } from 'lucide-react'
import { api, clientCommand, message, request, type Enrollment, type Network, type NetworkNode } from '../api'
import {
  addressCapacity, addressError, addressUsage, nameError, cidrError, mtuLimits, mtuError,
  networkHints, networkPool, occupiedAddresses,
} from '@/lib/network-fields'
import { policyApi } from '../policy'
import { nodeDependencies, type NodeDependency, type RemovalTarget } from '@/lib/node-removal'
import {
  Alert, AlertDescription, AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
  Button, Checkbox, Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription,
  DialogFooter, Field, FieldLabel, HelpLabel, FieldDescription, FieldError, Input, Label,
  ScrollPanel, ScrollArea,
} from '@/components/ui'
import {useDraftOverlay} from './draft-guard'
import { useCredentialWarning, useOverlay } from '@/lib/use-overlay'
import { preventRepeat } from '@/lib/use-review-step'
import { State, OverviewNotice, type OverviewStatus } from './status'

interface CreationProps {
  onClose: () => void
  onSuccess: (network: Network) => void
}

type NetworkFields = Pick<Network, 'name' | 'cidr' | 'mtu'>

export function CreateNetwork({onClose, onSuccess}: CreationProps) {
  const id = useId()
  const {register, handleSubmit, watch, formState:{errors, isSubmitting, isDirty}} = useForm<NetworkFields>({
    defaultValues:{name:'', cidr:'10.42.0.0/24', mtu:1380},
  })
  const [error, setError] = useState('')
  const cidr = watch('cidr').trim()
  const pool = cidrError(cidr) ? null : networkPool({cidr})
  const {rootProps, close, guard} = useDraftOverlay(onClose, isSubmitting, isDirty)
  const submit = handleSubmit(async fields => {
    if (!rootProps.open || isSubmitting) return
    setError('')
    try {
      const network = await api.createNetwork({name:fields.name.trim(), cidr:fields.cidr.trim(), mtu:fields.mtu})
      onSuccess(network)
      close()
    } catch (e) { setError(message(e)) }
  })
  return (
    <Dialog {...rootProps}>
      <DialogContent showCloseButton={!isSubmitting}>
        <DialogHeader>
          <DialogTitle>新建网络</DialogTitle>
          <DialogDescription className="sr-only">设置网络名称、IPv4 地址范围和节点默认 MTU。</DialogDescription>
        </DialogHeader>
        <form noValidate onSubmit={submit} onKeyDownCapture={preventRepeat} onChange={()=>setError('')} autoComplete="off"
          aria-describedby={error ? id+'-error' : undefined}>
          <ScrollPanel className="body-fields">
            <Field data-invalid={!!errors.name}><FieldLabel><span>网络名称</span>
              <Input required maxLength={48} placeholder={networkHints.name} disabled={isSubmitting}
                aria-invalid={!!errors.name} aria-describedby={errors.name ? id+'-name' : undefined}
                {...register('name',{validate:value=>nameError(value)||true})}/>
            </FieldLabel><FieldError id={id+'-name'}>{errors.name?.message}</FieldError></Field>
            <Field data-invalid={!!errors.cidr}>
              <HelpLabel htmlFor={id+'-cidr-input'} label="IPv4 地址范围" descriptionId={id+'-range'}
                help="使用前缀为 /16 至 /30 的私有网段，节点和直属 VPN 设备共用地址池。"/>
              <Input id={id+'-cidr-input'} placeholder={networkHints.cidr} required spellCheck={false} disabled={isSubmitting} aria-invalid={!!errors.cidr}
                aria-describedby={id+'-range'+(pool?' '+id+'-capacity':'')+(errors.cidr ? ' '+id+'-cidr' : '')}
                {...register('cidr',{validate:value=>cidrError(value)||true})}/>
              {pool && <FieldDescription id={id+'-capacity'} role="status">
                {pool.start} – {pool.end} · {addressCapacity(cidr)} 个地址
              </FieldDescription>}
              <FieldError id={id+'-cidr'}>{errors.cidr?.message}</FieldError>
            </Field>
            <Field data-invalid={!!errors.mtu}>
              <HelpLabel htmlFor={id+'-mtu-input'} label="默认 MTU（字节）" help={'范围 '+mtuLimits.min+' 至 '+mtuLimits.max+' 字节。新节点默认继承，可在节点配置中单独覆盖。'} descriptionId={id+'-default'}/>
              <Input id={id+'-mtu-input'} {...mtuLimits} disabled={isSubmitting} aria-invalid={!!errors.mtu}
                aria-describedby={id+'-default'+(errors.mtu ? ' '+id+'-mtu' : '')}
                {...register('mtu',{valueAsNumber:true, validate:n=>
                  (Number.isInteger(n) && n>=mtuLimits.min && n<=mtuLimits.max) || mtuError})}/>
              <FieldError id={id+'-mtu'}>{errors.mtu?.message}</FieldError>
            </Field>
            {error && <Alert id={id+'-error'} variant="destructive"><CircleAlert/><AlertDescription>{error}</AlertDescription></Alert>}
          </ScrollPanel>
          <DialogFooter>
            <Button type="button" variant="ghost" disabled={isSubmitting} onClick={close}>取消</Button>
            <Button type="submit" disabled={isSubmitting || !rootProps.open}>{isSubmitting ? '创建中…' : '创建网络'}</Button>
          </DialogFooter>
        </form>
        {guard}
      </DialogContent>
    </Dialog>
  )
}

interface NodeFormProps extends OverviewStatus {
  onSuccess: () => void
  onClose: () => void
  network: Network
  rotate?: NetworkNode
}

function EnrollmentResult({network, enrollment, onClose}: {
  network: Network; enrollment: Enrollment; onClose: () => void
}) {
  const {rootProps, close} = useOverlay(onClose, true)
  const [visible, setVisible] = useState(false)
  const [copied, setCopied] = useState<'address'|'command'>()
  const [saved, setSaved] = useState(false)
  const [error, setError] = useState('')
  const title = useRef<HTMLHeadingElement>(null)
  useCredentialWarning(!saved)
  const status = useQuery({queryKey:['status'],queryFn:()=>request<{et:string}>('/status'),staleTime:Infinity,retry:false})
  const etVersion = status.data?.et ? 'EasyTier '+status.data.et : 'EasyTier'
  const node = network.nodes.find(n => n.id === enrollment.node.id) ?? enrollment.node
  const address = enrollment.management_url
  async function copy(kind:'address'|'command') {
    try {
      await navigator.clipboard.writeText(kind==='command'?clientCommand(address):address)
      setCopied(kind)
      setError('')
    } catch {
      setCopied(undefined)
      setError('无法写入剪贴板，请展开并手动复制管理地址。')
    }
  }
  return (
    <Dialog {...rootProps}>
      <DialogContent showCloseButton={false} initialFocus={title} onKeyDownCapture={preventRepeat}>
        <DialogHeader>
          <DialogTitle ref={title} tabIndex={-1}>启动官方客户端</DialogTitle>
          <DialogDescription className="sr-only">请保存本次生成的管理凭据。</DialogDescription>
        </DialogHeader>
        <ScrollPanel className="body-fields">
          <div className="summary">
            <NetworkIcon className="blue" size="var(--icon-md)" />
            <div className="min-w-0 flex-1"><strong>{node.name}</strong><div className="muted">
              {network.name} · {network.client_dhcp?'预留 '+(node.reserved_ip??node.ip):node.ip}
            </div></div>
            <State node={node} />
          </div>
          <div>
            <p>将地址填入 {etVersion} 的配置服务器并开启安全模式，或在 Linux / macOS 终端运行启动命令。</p>
            {visible ? <Input aria-label="节点管理地址" className="my-3" value={address} readOnly autoComplete="off"
              spellCheck={false} onFocus={event=>event.currentTarget.select()}/> :
              <pre className="command">••••••••••••••••</pre>}
            <div className="flex flex-wrap justify-end gap-2">
              <Button type="button" variant="ghost" aria-pressed={visible} onClick={() => setVisible(v => !v)}>
                {visible ? <EyeOff /> : <Eye />}{visible ? '隐藏' : '显示地址'}
              </Button>
              <Button type="button" variant="secondary" onClick={()=>void copy('address')}>
                {copied==='address' ? <Check /> : <Copy />}{copied==='address' ? '已复制地址' : '复制管理地址'}
              </Button>
              <Button type="button" variant="secondary" onClick={()=>void copy('command')}>
                {copied==='command'?<Check/>:<Terminal/>}{copied==='command'?'已复制命令':'复制启动命令'}
              </Button>
            </div>
          </div>
          <p className="notice">原生通道加密，但客户端不验证服务端身份。地址和命令包含长期凭据，关闭后无法再次查看。请妥善保存，避免留在终端历史中。</p>
          {error && <Alert variant="destructive"><CircleAlert/><AlertDescription>{error}</AlertDescription></Alert>}
          <Label className="flex items-center gap-2">
            <Checkbox checked={saved} onCheckedChange={setSaved}/>
            我已保存管理地址
          </Label>
        </ScrollPanel>
        <DialogFooter><Button type="button" disabled={!saved} onClick={close}>完成</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

// The member list already subscribes to this revision. A policy read error
// must never prevent an administrator from revoking a node.
function GrantImpact({network,node}:{network:Network;node:NetworkNode}) {
  const {data}=useQuery({queryKey:['policy',network.id,network.revision],queryFn:()=>policyApi.read(network),enabled:false})
  if (data && !data.network_options?.credentials?.[node.id]) return null
  return <p className="notice">{data?'此节点使用限时凭证，':'若此节点使用限时凭证，'}其他正式节点也将同步凭证变更，可能短暂断网。</p>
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
    queryKey:['policy',base.network.id,base.network.revision],
    queryFn:()=>policyApi.read(base.network),
    enabled:!base.rotate && !enrollment && !stale && !unavailable,
    refetchOnWindowFocus:false, retry:false,
  })
  const ready = !!policy.data && !policy.error && policy.fetchStatus==='idle' && !stale && !unavailable
  const pool = policy.data?.ipv4_pool ?? networkPool(base.network)
  const usage = ready && policy.data ? addressUsage(pool,occupiedAddresses(base.network,policy.data)) : undefined
  const dynamic=base.network.client_dhcp
  const automatic = ready && (dynamic || (pool.automatic && !!usage?.remaining))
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
          [dynamic?'预留 IPv4':'虚拟 IP',original.ip]]}/>
        <p className="hint">节点身份密钥将更新，重新接入时可能重建网络实例。保留现有节点 ID、{dynamic?'预留 IPv4':'虚拟 IP'} 和配置。</p>
        <GrantImpact network={base.network} node={original}/>
        {!pending && rotate?.online && <p role="status">节点已在线，请先断开管理连接。</p>}
        {notice}
        {error && <Alert variant="destructive"><CircleAlert/><AlertDescription>{error}</AlertDescription></Alert>}
      </ScrollPanel>
      <AlertDialogFooter>
        <AlertDialogCancel disabled={pending}>取消</AlertDialogCancel>
        <AlertDialogAction type="button" variant={original.revoked?'default':'destructive'} disabled={blocked} onClick={()=>void submit(()=>api.rotate(base.network,original))}>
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
        <form noValidate onSubmit={handleSubmit(fields=>submit(()=>api.addNode(base.network,{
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
            <Field data-invalid={!!errors.ip}><FieldLabel><span>{(dynamic?'预留 IPv4':'虚拟 IPv4')+(automatic?'（可选）':'')}</span>
              <Input disabled={pending || !ready} required={ready && !automatic} spellCheck={false}
                placeholder={!ready ? undefined : automatic ? dynamic?'留空自动预留':'留空自动分配' : networkHints.address(base.network.cidr)}
                aria-invalid={!!errors.ip} aria-describedby={id+'-range'+(errors.ip ? ' '+id+'-ip' : '')}
                {...register('ip',{validate:value=>!ready || (automatic && !value.trim()) ||
                  addressError(value,base.network,policy.data) || true})}/>
            </FieldLabel>
              <FieldDescription id={id+'-range'} role="status">
                {dynamic && ready && '实际动态地址由 EasyTier 选择，恢复控制面分配后使用预留地址。'}
                {ready
                ? dynamic
                  ? '留空自动从 '+network.cidr+' 预留空闲地址。'
                  : automatic ? '留空预计分配 '+usage?.next+'，地址池还剩 '+usage?.remaining+' 个地址。'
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

function dependencyIcon(target:RemovalTarget) {
  switch (target.view) {
    case 'routes': return 'section' in target ? Globe : Route
    case 'services': return ArrowRightLeft
    case 'vpn': return KeyRound
    case 'network': return target.section==='mesh' ? NetworkIcon : ShieldCheck
    case 'nodes': return ShieldCheck
  }
}

function DependencyList({items,visit}:{items:NodeDependency[];visit:(target:RemovalTarget)=>void}) {
  const hasSwitchableResources = items.some(({target})=>target.view==='services' || target.view==='vpn' ||
    (target.view==='routes' && !('section' in target)))
  return <>
    <ScrollArea className="node-dependencies"><ul aria-label="阻止删除的关联资源">
      {items.map(({name,description,target})=>{
        const Icon = dependencyIcon(target)
        return <li key={target.view+('focus' in target?target.focus:'')}>
          <Button type="button" variant="ghost" onClick={()=>visit(target)}>
            <Icon/>
            <span className="min-w-0"><span>{name}</span><small>{description}</small></span>
            <ChevronRight/>
          </Button>
        </li>
      })}
    </ul></ScrollArea>
    {hasSwitchableResources && <p className="hint">仅停用资源不会解除关联。</p>}
  </>
}

export function ConfirmAction({network, node, revoke, onClose, onSuccess, onVisit, unavailable, retryOverview}: OverviewStatus & {
  network: Network; onClose:()=>void; onSuccess:(text:string)=>void
} & ({revoke:true;node:NetworkNode;onVisit?:never}|{revoke?:false;node?:NetworkNode;onVisit:(target:RemovalTarget)=>void})) {
  const [base,setBase] = useState({network,node})
  const destination = useRef<RemovalTarget | null>(null)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const {rootProps,close} = useOverlay(()=>{
    onClose()
    if (destination.current) onVisit?.(destination.current)
  },pending)
  const removal = revoke ? undefined : base.node
  const sameTarget = base.network.id===network.id && base.node?.id===node?.id
  const stale = !sameTarget || base.network.revision!==network.revision || base.node?.revision!==node?.revision
  const recheck = !!removal && sameTarget && stale && !unavailable && !node?.online
  const reason = removal && node?.online ? '请先断开此节点的管理连接。'
    : recheck ? '网络配置已更新，请重新检查关联资源。'
    : stale ? '网络版本已更新，请重新打开并核对。'
    : revoke ? node.revoked ? '该节点已撤销授权。' : unavailable
    : !base.node && network.nodes.length ? '请先移除网络下的所有节点。' : unavailable
  const kind = base.node ? '节点' : '网络'
  const name = base.node?.name || base.network.name
  // Check a fresh snapshot without replacing the node list's policy cache.
  // DELETE guards the live session and validates the revision and remaining policy before commit.
  const check = useQuery({
    queryKey:['node-removal',base.network.id,base.network.revision,base.node?.id],
    queryFn:removal ? async ()=>nodeDependencies(base.network,removal,await policyApi.read(base.network)) : skipToken,
    enabled:!!removal && !reason && !pending,
    gcTime:0, retry:false,
  })
  const checking = check.isPending || check.fetchStatus!=='idle'
  const dependencies = removal && !reason && !checking && check.isSuccess ? check.data : []
  const [confirmation,setConfirmation]=useState('')
  const deletingNetwork = !revoke && !base.node
  const blocked = pending || !rootProps.open || !!reason || (deletingNetwork && confirmation!==name) ||
    (!!removal && (checking || !check.isSuccess || dependencies.length>0))

  function nodeNotice() {
    if (reason) return null
    if (checking) return <p className="hint" role="status">
      {check.isPaused?'等待网络连接，暂时无法检查关联资源。':'正在检查关联资源…'}
    </p>
    if (check.isError) return <OverviewNotice unavailable={'无法检查关联资源。'+message(check.error)}
      retryOverview={()=>void check.refetch()}/>
    if (dependencies.length) return <DependencyList items={dependencies} visit={target=>{
      destination.current=target
      close()
    }}/>
    return <p className="hint">删除管理记录不会清理客户端已有的本地配置。</p>
  }

  async function confirm() {
    if (blocked) return
    setPending(true)
    setError('')
    try {
      if (revoke) {
        await api.revoke(base.network, node)
        onSuccess('已撤销 ' + name + ' 的授权')
      } else {
        await api.remove(base.network, base.node)
        onSuccess('已删除' + kind + ' ' + name)
      }
      close()
    } catch (e) {
      setPending(false)
      setError(message(e))
    }
  }
  return <AlertDialog {...rootProps}>
    <AlertDialogContent className="wrap-anywhere" onKeyDownCapture={preventRepeat}>
      <ScrollPanel className="alert-dialog-body">
        <AlertDialogHeader>
          <AlertDialogTitle>{revoke?'撤销节点授权':'删除'+kind}</AlertDialogTitle>
          <AlertDialogDescription>{revoke ? '旧凭据将失效，管理连接和 Gateway 连接会立即断开。' :
            dependencies.length ? '暂时无法删除，请先处理以下 '+dependencies.length+' 项配置。' :
            removal && (checking || reason || check.isError) ? '请核对节点和关联配置。' :
            '删除后无法撤销。'}</AlertDialogDescription>
        </AlertDialogHeader>
        <ReviewFields facts={base.node ? [['节点名称',name],['所属网络',base.network.name],['虚拟 IP',base.node.ip]] :
          [['网络名称',name],['IPv4 范围',base.network.cidr]]}/>
        {deletingNetwork && !reason && <Field>
          <FieldLabel><span>输入网络名称「{name}」确认删除</span>
            <Input autoComplete="off" value={confirmation} disabled={pending} onChange={e=>setConfirmation(e.target.value)}/>
          </FieldLabel>
        </Field>}
        {revoke ? <p className="hint">节点配置和地址将保留。已建立的 P2P 直连或 DERP 通道可能继续传输业务。重新授权后需使用新的管理地址。</p>
          : removal && nodeNotice()}
        {revoke && <GrantImpact network={base.network} node={node}/>}
        {!pending && <OverviewNotice unavailable={reason} retryOverview={reason===unavailable ? retryOverview : undefined}/>}
        {recheck && !pending && <Button variant="secondary" onClick={()=>{setError('');setBase({network,node})}}>重新检查</Button>}
        {error && <Alert variant="destructive"><CircleAlert/><AlertDescription>{error}</AlertDescription></Alert>}
      </ScrollPanel>
      <AlertDialogFooter>
        <AlertDialogCancel disabled={pending}>取消</AlertDialogCancel>
        <AlertDialogAction type="button" variant="destructive" onClick={confirm} disabled={blocked}>
          {revoke ? pending?'撤销中…':'撤销授权' : pending?'删除中…':'删除'+kind}
        </AlertDialogAction>
      </AlertDialogFooter>
    </AlertDialogContent>
  </AlertDialog>
}
