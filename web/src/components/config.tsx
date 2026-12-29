import { useId, useRef, useState, type FormEvent } from 'react'
import { useQuery } from '@tanstack/react-query'
import { CircleAlert, ArrowUpRight, RotateCcw } from 'lucide-react'
import { api, pathOf, request, message, type Configuration, type Network, type NetworkNode } from '../api'
import { policyApi, type Policy, type Settings } from '../policy'
import {
  Alert, AlertDescription, Button, Field, FieldLabel, HelpLabel, FieldDescription, FieldError, Input,
  Sheet, SheetContent, SheetHeader, SheetTitle, SheetDescription, SheetFooter,
  Select, SelectTrigger, SelectValue, SelectContent, SelectItem,
  ScrollPanel,
} from '@/components/ui'
import { State, OverviewNotice, type OverviewStatus } from './status'
import { addressError, addressNumber, cidrError, nameError, mtuLimits, mtuError, networkHints, networkPool, occupiedAddresses, portLimits } from '@/lib/network-fields'
import { vpnOverlapError } from '@/lib/vpn'
import {AffectedNodes, ReviewChanges, ReviewWarnings} from './review'
import { Readback } from './node-readback'
import { advancedChanges, advancedErrors, customNames, flagText, normalizeSettings, options, restoreInherited } from './config-options'
import { AdvancedSettings } from './config-advanced'
import { PeerSettings, peerChanges, peerPlan, peerRows, type PeerRow } from './peers'
import {useDraftOverlay} from './draft-guard'
import { preventRepeat, useReviewStep } from '@/lib/use-review-step'
import './settings.css'

interface Props extends OverviewStatus {
  network: Network
  node?: NetworkNode
  onClose: () => void
  onSuccess: (message: string) => void
}

export type Flags = Partial<Settings>
type FlagProps = {
  defaults: Settings
  values: Flags
  member: boolean
  disabled: boolean
  change: (next:Flags)=>void
  items?: typeof options
  overrides?: Partial<Record<Exclude<keyof Settings,'advanced'>, NetworkNode[]>>
  onConfigureNode?: (id:string)=>void
}

export function ConfigFlags({defaults,values,member,disabled,change,items=options,overrides,onConfigureNode}:FlagProps) {
  const uid = useId()
  return <div className="config-flags">
    {items.map(({id,name,note})=>{
      const custom = member && values[id]!==undefined
      const overridden = !member ? overrides?.[id] : undefined
      const field = uid+'-'+id
      const choices = [{value:'true',label:'开启'}, {value:'false',label:'关闭'}]
      if (member) choices.unshift({value:'inherit',label:'继承 · '+flagText(defaults[id])})
      return <Field key={id} className="setting-line" orientation="horizontal">
        <div>
          <HelpLabel htmlFor={field} label={name} help={note} descriptionId={field+'-help'}/>
          {(custom || !!overridden?.length) && <FieldDescription id={field+'-source'}>
            {custom && <span className="block blue">网络默认 · {flagText(defaults[id])}</span>}
            {!!overridden?.length && onConfigureNode && <span className="override-inline">
              独立配置：
              {overridden.map(n=><Button key={n.id} type="button" variant="link" onClick={()=>onConfigureNode(n.id)}>{n.name}</Button>)}
            </span>}
          </FieldDescription>}
        </div>
        <Select items={choices} value={String(values[id]??'inherit')} disabled={disabled}
          onValueChange={value=>{
            if (!value || disabled) return
            const next = {...values}
            if (value==='inherit') delete next[id]
            else next[id] = value==='true'
            change(next)
          }}>
          <SelectTrigger id={field} aria-label={name} aria-describedby={field+'-help'+(custom || overridden?.length?' '+field+'-source':'')} className={custom?'flag-select':undefined}>
            <SelectValue/>
          </SelectTrigger>
          <SelectContent>{choices.map(choice=>
            <SelectItem value={choice.value} key={choice.value}>{choice.label}</SelectItem>
          )}</SelectContent>
        </Select>
      </Field>
    })}
  </div>
}

export function subnetError(cidr:string,network:Network,policy:Policy|undefined) {
  const error=cidrError(cidr)
  if (error || !policy || cidr===network.cidr) return error
  const conflict=vpnOverlapError(policy,cidr)
  if (conflict) return conflict
  const limits=networkPool({cidr})
  const start=addressNumber(limits.start)!, end=addressNumber(limits.end)!
  const outside=(ip:string)=>{
    const value=addressNumber(ip)
    return value===undefined || value<start || value>end
  }
  const address=[...occupiedAddresses(network,policy)].find(outside)
  if(address) return '新网段无法容纳已分配的 '+address+'。请先调整对应节点或 VPN 设备地址。'
  const pool=policy.ipv4_pool
  return pool && (outside(pool.start)||outside(pool.end)) ?
    '现有地址池超出新网段。请先在地址管理中调整地址池，或恢复全网段自动分配。' : ''
}

export function policyDraft(policy:Policy,member:NetworkNode|undefined,values:Flags,port:number) {
  if (!member) return {
    ...policy,defaults:{...policy.defaults,...values,advanced:values.advanced},
    listen_port:port===(policy.listen_port??11010)?policy.listen_port:port,
  }
  const overrides={...policy.overrides}
  if(Object.keys(values).length) overrides[member.id]=values
  else delete overrides[member.id]
  return {...policy,overrides}
}

export function EditConfig({network,node,onClose,onSuccess,unavailable,retryOverview}:Props) {
  const id = useId()
  const nameRef = useRef<HTMLInputElement>(null)
  const [base] = useState({network,node})
  const [cidr,setCidr] = useState(network.cidr)
  const [flags,setFlags] = useState<Flags>()
  const [peers,setPeers] = useState<PeerRow[]>()
  const [listen,setListen] = useState<string>()
  const [name, setName] = useState(node?.name ?? network.name)
  const savedIp=base.node?.reserved_ip??base.node?.ip??''
  const ipLabel=base.network.client_dhcp?'预留 IPv4':'虚拟 IPv4'
  const [ip, setIp] = useState(savedIp)
  const [inherit, setInherit] = useState(!!node && node.mtu_override === null)
  const [mtu, setMtu] = useState(String(node?.effective_mtu ?? network.mtu))
  const [confirmation, setConfirmation] = useState('')
  const [checked, setChecked] = useState(false)
  const [pending, setPending] = useState<'publish' | 'activate' | 'retry'>()
  const [error, setError] = useState('')
  const {review:preview, startReview, back, canConfirm, titleRef} = useReviewStep()
  const stale = base.network.id !== network.id || base.network.revision !== network.revision ||
    base.node?.id !== node?.id || base.node?.revision !== node?.revision || base.node?.instance_id !== node?.instance_id
  const policy = useQuery({
    queryKey:['policy',base.network.id,base.network.revision],
    queryFn:()=>policyApi.read(base.network),
    enabled:!stale && !unavailable, staleTime:Infinity, retry:false,
  })
  const original = policy.data
  const ready = policy.isSuccess && policy.fetchStatus==='idle'
  const saved:Flags = base.node ? original?.overrides[base.node.id]??{} : original?.defaults??{}
  const inputs = flags??saved
  const values = normalizeSettings(inputs)
  const errors = advancedErrors(values)
  const rows = peers??(original ? peerRows(original) : [])
  const plan = original && !base.node ? peerPlan(original,rows,base.network.nodes) : undefined
  const initialPort=original?.listen_port??11010
  const port=Number(listen??initialPort)
  const listenError = !!plan && (!Number.isInteger(port) || port<1 || port>65535)
  const draft = original && policyDraft(plan?.policy??original,base.node,values,port)
  const overrides = base.node ? Number(!inherit)+customNames(values).length : 0
  const target = inherit ? base.network.mtu : Number(mtu)
  const newAddress = !!base.node && ip.trim() !== savedIp
  const newRange = !base.node && cidr.trim()!==base.network.cidr
  const mtuChanged = (!base.node ? base.network.mtu : base.node.mtu_override) !== (inherit ? null : target)
  const invalidName = nameError(name, base.node ? base.network : undefined, base.node?.id)
  const invalidRange = newRange ? subnetError(cidr.trim(),base.network,original) : ''
  const invalidIp = newAddress ? addressError(ip, base.network, original, base.node?.id) : ''
  const bound = newAddress && original?.services.some(s=>s.node_id===base.node?.id && s.bind_ip===savedIp)
  const invalidMtu = !Number.isInteger(target) || target < mtuLimits.min || target > mtuLimits.max

  const changes:string[]=[]
  const oldName = base.node?.name??base.network.name
  if(name.trim()!==oldName) changes.push((base.node?'节点名称':'网络名称')+' · '+oldName+' → '+name.trim())
  if(newAddress) changes.push(ipLabel+' · '+savedIp+' → '+ip.trim())
  if(newRange) changes.push('IPv4 地址范围 · '+base.network.cidr+' → '+cidr.trim())
  if(mtuChanged) {
    const before = base.node ? (base.node.mtu_override===null?'继承 ':'独立 ')+base.node.effective_mtu : base.network.mtu
    changes.push('MTU · '+before+' B → '+(base.node ? inherit?'继承 ':'独立 ': '')+target+' B')
  }
  if(original && draft) {
    for(const option of options) {
      const key=option.id
      if(saved[key]===values[key]) continue
      const describe=(value?:boolean)=>value===undefined?'继承（'+flagText(original.defaults[key])+'）':flagText(value)
      changes.push(option.name+' · '+describe(saved[key])+' → '+describe(values[key]))
    }
    changes.push(...advancedChanges(saved,values,original.defaults,!!base.node,initialPort,port))
    if(port!==initialPort) changes.push('组网监听端口 · '+initialPort+' → '+port)
    if(plan) changes.push(...peerChanges(original,draft,base.network.nodes))
  }
  const unchanged=!changes.length
  const nameOnly=changes.length===1 && name.trim()!==oldName
  const {rootProps, close, guard} = useDraftOverlay(onClose, !!pending, !unchanged)
  const locked = !!pending || stale || !!unavailable || !rootProps.open
  const canReview = !locked && !unchanged && ready && !bound && !plan?.error && !listenError && !Object.keys(errors).length
  const config: Configuration = base.node
    ? {node:{id:base.node.id,revision:base.node.revision,name:name.trim(),ip:ip.trim(),mtu_override:inherit?null:target}}
    : {network:{name:name.trim(),cidr:cidr.trim(),mtu:target}}

  // The same object-level change and policy snapshot are previewed and committed
  // together. Never apply remaining fields in a second, unreviewed request.
  const review = useQuery({
    queryKey:['preview',base.network.id,base.network.revision,preview?config:null,preview?draft:null],
    enabled:preview && canReview && !!draft,
    queryFn:()=>policyApi.preview(base.network,draft!,config),
    gcTime:0, retry:false, refetchOnWindowFocus:false,
  })
  const checking = review.fetchStatus!=='idle'
  const confirmable = preview && canConfirm && canReview && !invalidName && !invalidIp && !invalidRange && !invalidMtu &&
    !checking && review.isSuccess
  const canActivate = node?.observing && node.online && (node.state==='applied' || node.error?.startsWith('仅观察'))
  const canRetry = node && !node.observing && node.online && node.state==='error'

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (preview || !canReview) return
    setChecked(true)
    setError('')
    const invalid = invalidName ? 'name' : invalidIp ? 'ip' : invalidRange ? 'cidr' : invalidMtu ? 'mtu' : undefined
    if (invalid) {
      const field = event.currentTarget.elements.namedItem(invalid)
      if (field instanceof HTMLInputElement) field.focus()
      return
    }
    if (nameOnly) void apply('publish')
    else startReview()
  }

  // All three operations share a lock. An in-flight request must outlive
  // neither the editor nor the node/version the operator confirmed.
  async function apply(action:'publish'|'activate'|'retry') {
    if (locked || !ready || !draft) return
    const {network:net,node:member} = base
    const canRename = !preview && nameOnly && canReview && !invalidName && !invalidIp && !invalidRange && !invalidMtu
    if (action === 'publish' ? !(confirmable || canRename) : preview || !unchanged || !member) return
    if (action === 'activate' && (!canActivate || confirmation !== member?.name)) return
    if (action === 'retry' && !canRetry) return
    setPending(action)
    setError('')
    try {
      if (action === 'publish') {
        await api.updateConfig(net,config,draft)
        onSuccess('已保存' + (member ? '节点配置' : '网络配置') + '，请在节点列表查看同步状态。')
      } else if (member && action === 'activate') {
        await request(pathOf(net,member)+'/activate','POST',{
          revision:net.revision,confirm_name:confirmation,instance_id:member.instance_id,
        })
        onSuccess('已允许该节点接收网络配置，正在同步。')
      } else if (member) {
        await request(pathOf(net,member)+'/retry','POST',{revision:net.revision})
        onSuccess('已为 '+member.name+' 重新发起同步。')
      }
      close()
    } catch (e) {
      setError(message(e))
      setPending(undefined)
    }
  }

  return (
    <Sheet {...rootProps}>
      <SheetContent showCloseButton={!pending} initialFocus={nameRef}>
        <SheetHeader>
          <SheetTitle ref={titleRef} tabIndex={-1}>{preview ? '预览变更' : node ? '节点配置' : '网络配置'}</SheetTitle>
          <SheetDescription className="sr-only">更新配置并核对受影响的节点。</SheetDescription>
        </SheetHeader>
      <form noValidate onSubmit={submit} autoComplete="off" onKeyDownCapture={preventRepeat} onChange={()=>setError('')}
        aria-describedby={error ? id+'-error' : undefined}>
        <ScrollPanel className="body-fields" key={preview ? 'preview' : 'edit'}>
          <div className="summary">
            <div className="min-w-0 flex-1">
              <strong>{node?.name || network.name}</strong>
              <div className="sub">{node ? [node.ip,network.name].filter(Boolean).join(' · ') : network.cidr}</div>
            </div>
            {node && !preview ? <State node={node}/> : <span className="sub">v{node?.revision ?? network.revision}</span>}
          </div>
          {!pending && !stale && !unavailable && !ready && (policy.error && !policy.isFetching
            ? <Alert variant="destructive"><CircleAlert/><AlertDescription>
                {message(policy.error)} <Button type="button" variant="link" onClick={()=>void policy.refetch()}>重试</Button>
              </AlertDescription></Alert>
            : <p role="status">{policy.isPaused ? '网络连接中断，正在等待恢复…' : '正在读取网络配置…'}</p>
          )}
          {preview ? <>
            <section className="note-stack">
              <ReviewChanges changes={changes}/>
              {(newAddress || newRange) && <p className="notice">{newAddress && base.network.client_dhcp
                ? '修改预留地址不会指定当前的动态地址，恢复控制面分配后才会使用。'
                : '请确认手动填写的转发目标和防火墙网段仍然有效。'}</p>}
            </section>
            {!stale && !unavailable && ready && (checking ?
              <p role="status" className="muted">{review.isPaused ? '网络连接中断，正在等待恢复…' : '正在检查配置和受影响的节点…'}</p>
              : review.error ? <Alert variant="destructive"><CircleAlert/><AlertDescription>
                {message(review.error)} <Button type="button" variant="link" disabled={locked} onClick={()=>void review.refetch()}>重新检查</Button>
              </AlertDescription></Alert> : review.data && <section className="config-section">
                <ReviewWarnings warnings={review.data.warnings}/>
                <AffectedNodes network={network} ids={review.data.affected} impacts={review.data.impacts}/>
                {!node && mtuChanged && <p className="hint">{network.nodes.filter(n=>n.mtu_override!==null).length} 个节点保留独立 MTU。新节点将继承更新后的默认值。</p>}
              </section>)}
          </> : (
            <>
              {node?.error && <Alert variant="destructive"><CircleAlert/><AlertDescription>{node.error}</AlertDescription></Alert>}
              {canRetry && <section className="note-stack">
                <p className="hint" id={id+'-retry'}>请先排查失败原因。重新下发使用已保存的配置，可能重建此节点的网络实例。</p>
                <Button type="button" variant="secondary" onClick={()=>void apply('retry')} disabled={!unchanged || locked || !ready}
                  aria-describedby={id+'-retry'}>{pending==='retry' ? '重新下发中…' : '重新下发已保存的配置'}</Button>
              </section>}
              <Field data-invalid={checked && !!invalidName}>
                <HelpLabel htmlFor={id+'-name-input'} label={node?'节点名称':'网络名称'} descriptionId={id+'-name'}
                  help={node?'同步到客户端主机名。使用 1 至 32 个英文字母、数字或短横线，首尾须为字母或数字。':'最多 48 个字符。'}/>
                <Input id={id+'-name-input'} ref={nameRef} name="name" placeholder={node?networkHints.node:networkHints.name}
                  value={name} onChange={event => setName(event.target.value)}
                  maxLength={node ? 32 : 48} disabled={locked} required spellCheck={false}
                  aria-invalid={checked && !!invalidName} aria-describedby={id+'-name'+(checked && invalidName ? ' '+id+'-name-error' : '')}/>
                {checked && <FieldError id={id+'-name-error'}>{invalidName}</FieldError>}
              </Field>
              {node && <Field data-invalid={(checked && !!invalidIp) || !!bound}>
                <HelpLabel htmlFor={id+'-ip-input'} label={ipLabel} descriptionId={id+'-ip'}
                  help={'选择 '+network.cidr+' 内未被占用的地址。'+(base.network.client_dhcp?'实际地址由 EasyTier 选择，恢复控制面分配后使用预留地址。':'')}/>
                <Input id={id+'-ip-input'} name="ip" required value={ip} placeholder={networkHints.address(base.network.cidr)}
                  disabled={locked} onChange={e=>setIp(e.target.value)}
                  aria-invalid={(checked && !!invalidIp) || !!bound}
                  aria-describedby={id+'-ip'+((checked && invalidIp) || bound ? ' '+id+'-ip-error' : '')}/>
                {!base.network.client_dhcp && newAddress && <p className="notice" role="status">修改地址会重建网络实例，连接可能短暂中断。</p>}
                <FieldError id={id+'-ip-error'}>{bound ? '有服务绑定了该节点的原虚拟 IP。请先修改对应服务的监听地址。' : checked && invalidIp}</FieldError>
              </Field>}
              {!node && <Field data-invalid={checked && !!invalidRange}>
                <HelpLabel htmlFor={id+'-cidr'} label="IPv4 地址范围" descriptionId={id+'-range'}
                  help="使用前缀为 /16 至 /30 的私有网段。调整范围时须保留已分配地址，不能与独立 VPN 地址池重叠。"/>
                <Input id={id+'-cidr'} name="cidr" required spellCheck={false} value={cidr} placeholder={networkHints.cidr}
                    disabled={locked} onChange={e=>setCidr(e.target.value)}
                    aria-invalid={checked && !!invalidRange} aria-describedby={id+'-range'+(checked && invalidRange?' '+id+'-range-error':'')}/>
                <FieldError id={id+'-range-error'}>{checked && invalidRange}</FieldError>
              </Field>}
              <section className="config-section">
                <div className="heading">
                  <h3>{node?'高级配置':'节点默认配置'}</h3>
                  {node && original && <Button type="button" variant="link" disabled={locked || !ready || !overrides}
                    onClick={()=>{setInherit(true);setMtu(String(base.network.mtu));setFlags(restoreInherited(values));setError('')}}>
                    <RotateCcw/>全部恢复继承
                  </Button>}
                </div>
                {node && original && <p className="subtle mb-3">{overrides
                  ? '独立配置 '+overrides+' 项 · 其余继承网络默认值'
                  : '全部继承网络默认值。'}
                </p>}
                <Field data-invalid={checked && invalidMtu}>
                  <div className="split-line">
                    <HelpLabel htmlFor={id+'-mtu-input'} label={node?'节点 MTU（字节）':'默认 MTU（字节）'} descriptionId={id+'-mtu'}
                      help={'范围 '+mtuLimits.min+' 至 '+mtuLimits.max+' 字节。'}/>
                    {node && <Button type="button" variant="link" disabled={locked} onClick={()=>{setInherit(!inherit);setError('')}}>
                      {inherit?'单独设置':<><RotateCcw/>恢复继承</>}
                    </Button>}
                  </div>
                  <Input id={id+'-mtu-input'} name="mtu" value={inherit ? base.network.mtu : mtu} {...mtuLimits} disabled={inherit || locked}
                    aria-invalid={checked && invalidMtu} aria-describedby={id+'-mtu'+(node && !inherit?' '+id+'-default':'')+(checked && invalidMtu ? ' '+id+'-mtu-error' : '')}
                    onChange={event => setMtu(event.target.value)} />
                  {node && !inherit && <FieldDescription id={id+'-default'}>网络默认 · {base.network.mtu} B</FieldDescription>}
                  <FieldError id={id+'-mtu-error'}>{checked && invalidMtu && mtuError}</FieldError>
                </Field>
                {original && <ConfigFlags defaults={original.defaults} values={inputs} member={!!node}
                  disabled={locked || !ready} change={next=>{setFlags(next);setError('')}}/>}
                {original && <AdvancedSettings defaults={original.defaults} values={inputs} member={!!node}
                  errors={errors} port={listenError?initialPort:port} disabled={locked || !ready}
                  change={next=>{setFlags(next);setError('')}}/>}
              </section>
              {plan && <section className="config-section config-fields">
                <Field data-invalid={listenError}>
                  <HelpLabel htmlFor={id+'-port'} label="组网监听端口" descriptionId={id+'-listen'}
                    help="同时监听 TCP 和 UDP。单独设置监听地址的节点不使用此端口。"/>
                  <Input id={id+'-port'} name="listen" {...portLimits} value={listen??initialPort}
                      disabled={locked || !ready} onChange={e=>setListen(e.target.value)}
                      aria-invalid={listenError} aria-describedby={id+'-listen'+(values.advanced?.listener_urls!==undefined?' '+id+'-custom':'')+(listenError?' '+id+'-listen-error':'')}/>
                  {values.advanced?.listener_urls!==undefined && <FieldDescription id={id+'-custom'}>
                    已自定义监听地址。恢复默认监听后才会使用此端口。
                  </FieldDescription>}
                  <FieldError id={id+'-listen-error'}>{listenError && '端口须为 1 至 65535 的整数。'}</FieldError>
                </Field>
                <PeerSettings secure={original?.network_options?.secure_mode} nodes={base.network.nodes} rows={rows} error={plan.error}
                  busy={locked || !ready} change={next=>{setPeers(next);setError('')}}/>
              </section>}
              {node?.observing && unchanged && <section className="note-stack">
                <h3>迁移保护 · 待接管</h3>
                <p className="sub">原实例 {node.instance_id}</p>
                <p className="hint">离线时先轮换管理凭据，停止旧控制面对此实例的写入，使用独立管理链路接入后核对旧实例。</p>
                {canActivate && <>
                  <p className="notice" id={id+'-activation'}>开启同步会按当前网络设置发布配置，可能创建或重建实例并改变路由。请确认已有原配置备份，且旧控制面已停止下发。</p>
                  <Field><FieldLabel><span>{'输入节点名 '+node.name+' 确认接管'}</span>
                    <Input value={confirmation} disabled={locked} autoComplete="off" aria-describedby={id+'-activation'}
                      onChange={event=>setConfirmation(event.target.value)}/></FieldLabel></Field>
                  <Button type="button" variant="destructive" disabled={locked || !ready || confirmation!==node.name}
                    onClick={()=>void apply('activate')}>{pending==='activate' ? '开启同步中…' : '确认并开启同步'}</Button>
                </>}
              </section>}
              {node && <Readback node={node}/>}
            </>
          )}
          {error && <Alert id={id+'-error'} variant="destructive"><CircleAlert/><AlertDescription>{error}</AlertDescription></Alert>}
          {!pending && <OverviewNotice unavailable={stale ? '此配置已被更新。请关闭后重新打开，再核对变更。' : unavailable}
            retryOverview={stale ? undefined : retryOverview}/>}
        </ScrollPanel>
        <SheetFooter>
          <Button type="button" variant="ghost" disabled={!!pending} onClick={preview ? back : close}>
            {preview ? '返回修改' : unchanged ? '关闭' : '取消'}
          </Button>
          {preview ? <Button key="confirm" type="button" disabled={!confirmable} onClick={()=>void apply('publish')}>
            {!pending && <ArrowUpRight />}{pending ? '提交中…' : '确认发布'}
          </Button> : <Button key="preview" type="submit" disabled={!canReview}>{pending==='publish'?'保存中…':nameOnly?'保存修改':'预览变更'}</Button>}
        </SheetFooter>
      </form>
      {guard}
      </SheetContent>
    </Sheet>
  )
}
