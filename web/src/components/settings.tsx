import { addressNumber, addressUsage, mtuError, mtuLimits, nameError, networkPool, occupiedAddresses } from '@/lib/network-fields'
import { api, message, type Configuration, type Coordinator, type Network, type NetworkNode } from '../api'
import { gatewaySummary } from '@/lib/gateway'
import { nodeInfo } from '@/lib/node-info'
import { vpnUsage } from '@/lib/vpn'
import { useId, useMemo, useState, type FormEvent } from 'react'
import { useQuery } from '@tanstack/react-query'
import { ArrowUpRight, Circle, CircleAlert, Pencil, RotateCcw, Search, Settings2, X } from 'lucide-react'
import {
  advancedChanges, advancedErrors, advancedOptions, flagText, meshOptions, normalizeSettings,
} from './config-options'
import { AdvancedSettings } from './config-advanced'
import { ConfigFlags, policyDraft, subnetError, type Flags } from './config'
import {
  Alert, AlertDescription, Button, Checkbox, Field, HelpTip, HelpLabel, FieldLabel, FieldDescription, FieldError,
  Input, InputGroup, InputGroupInput, InputGroupAddon, InputGroupButton, Label, Progress,
  Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle,
  Table, TableHeader, TableHead, TableBody, TableRow, TableCell,
  ScrollPanel,
} from '@/components/ui'
import { PeerSettings, peerChanges, peerPlan, peerRows, type PeerRow } from './peers'
import { AffectedNodes, Publish, Header, type Scope } from './publish'
import { NetworkDns, NetworkSecurity } from './network-options'
import { DerpPage } from './derp'
import { policyApi, type Policy } from '../policy'
import { useOverlay } from '@/lib/use-overlay'
import { preventRepeat, useReviewStep } from '@/lib/use-review-step'
import './settings.css'

const ipNumber = (value:string) => addressNumber(value) ?? NaN

function AllocationSection({scope}:{scope:Scope}){
  const limits=networkPool(scope.network)
  const dynamic=!!scope.policy.network_options?.client_dhcp
  const vpnFixed=!dynamic && (!!scope.policy.vpn.length || !!scope.policy.vpn_networks?.length)
  const [switching,setSwitching]=useState(false)
  const nextOptions={...scope.policy.network_options,client_dhcp:!dynamic||undefined}
  const toggle=dynamic?'恢复控制面分配':'使用客户端 DHCP'
  const pool=scope.policy.ipv4_pool??limits
  const [edit,setEdit]=useState<typeof pool>()
  const [followRange,setFollowRange]=useState(false)
  const change=(next:typeof pool,follow=false)=>{setEdit(next);setFollowRange(follow)}
  const [search,setSearch]=useState('')
  const assignments=[
    ...scope.network.nodes.map(n=>({name:n.name,ip:n.reserved_ip??n.ip,kind:dynamic?n.ip:'网络节点'})),
    ...scope.policy.vpn.flatMap(v=>v.clients.map(c=>({name:c.name,ip:c.ip,kind:'VPN · '+v.name}))),
  ].sort((a,b)=>ipNumber(a.ip)-ipNumber(b.ip))
  const occupied=occupiedAddresses(scope.network,scope.policy)
  const usage=addressUsage(pool,occupied)
  const needle=search.trim().toLowerCase()
  const filtered=needle?assignments.filter(a=>[a.name,a.ip,a.kind].some(v=>v.toLowerCase().includes(needle))):assignments
  const poolError=(value:string)=>{
    const ip=ipNumber(value)
    if (!Number.isFinite(ip)) return '请输入完整的 IPv4 地址。'
    if (ip<ipNumber(limits.start)||ip>ipNumber(limits.end)) return '地址须在 '+limits.start+' 至 '+limits.end+' 之间。'
    return ''
  }
  const startError=edit && poolError(edit.start)
  const endError=edit && (poolError(edit.end) || (ipNumber(edit.end)<ipNumber(edit.start)?'结束地址不能小于起始地址。':''))
  const proposed=edit && !startError && !endError && addressUsage(edit,occupied)
  const changed=edit && (followRange ? !!scope.policy.ipv4_pool :
    edit.start!==pool.start || edit.end!==pool.end || edit.automatic!==pool.automatic)
  return <section className="network-defaults">
    <div className="heading wrap">
      <div>
        <div className="help-caption"><h3>地址分配与占用</h3>
          <HelpTip label="地址分配与占用">{dynamic?'预留地址不限制客户端的动态分配范围。':'节点和主网直连 VPN 设备共用此池，离线或停用仍占用地址。'}</HelpTip>
        </div>
        <p className="hint">{scope.network.cidr}{dynamic?' · 客户端协商 IPv4，控制面保留预留地址。':' · 新节点'+(pool.automatic?'自动分配固定 IPv4':'需手动指定 IPv4')}</p>
      </div>
      <div className="feature-actions">
        <Button variant="secondary" disabled={vpnFixed} onClick={()=>setSwitching(true)}>{toggle}</Button>
        <Button variant="secondary" onClick={()=>change(pool,!scope.policy.ipv4_pool)}><Pencil/>编辑地址池</Button>
      </div>
    </div>
    {vpnFixed && <p className="hint mb-3">VPN 需要固定地址。使用客户端 DHCP 前请先移除 VPN 网络和网关。</p>}
    {switching&&<Publish scope={scope} title={toggle} onClose={()=>setSwitching(false)}
      draft={{...scope.policy,network_options:Object.values(nextOptions).some(Boolean)?nextOptions:undefined}}
      description={dynamic?'所有节点将使用表中的预留地址。':'EasyTier 在 '+scope.network.cidr+' 内协商地址，虚拟 IPv4 可能改变。'}>
      <section><h3>{dynamic?'使用预留地址':'由客户端协商地址'}</h3>
        <p className="hint mt-2">{dynamic?'切换后继续使用原来的自动分配范围和固定地址。':
          '网络范围作为协商起始网段。原固定地址和分配范围将保留，供恢复时使用。依赖固定地址的 VPN、出口列表和端口转发需先解除。'}</p>
      </section>
    </Publish>}
    <div className="pool-usage" data-full={!usage.remaining}>
      <div className="split-line">
        <strong>{dynamic?'恢复时使用的预留池':pool.automatic?'地址池':'保留的地址池'}　{pool.start} – {pool.end}</strong>
        <span className="subtle">池内已用 {usage.used} / {usage.total} · 剩余 {usage.remaining}</span>
      </div>
      <Progress aria-label="地址池占用" value={usage.used} max={usage.total}/>
      {pool.automatic && <div className="split-line">
        {usage.next?<span>下一可分配地址　<strong className="mono">{usage.next}</strong></span>
          :<span className="notice">地址池已满，请调整范围或手动指定可用地址。</span>}
      </div>}
    </div>
    {!!scope.policy.vpn_networks?.length && <section className="mb-4">
      <div className="help-caption"><h3>独立 VPN 地址池</h3>
        <HelpTip label="独立 VPN 地址池">在 VPN 页面管理，设备地址不占用主网地址池。</HelpTip>
      </div>
      <dl>{scope.policy.vpn_networks.map(v=>{
        const usage=vpnUsage(v)
        return <div key={v.id}><dt className="wrap-anywhere">{v.name}</dt>
          <dd className="mono">{v.cidr} · 已用 {usage.used} / {usage.total}</dd></div>
      })}</dl>
    </section>}
    <div className="heading wrap">
      <h3>地址占用 <small>{needle?filtered.length+' / '+assignments.length:assignments.length} 个{occupied.size>usage.used && !needle?' · 池外 '+(occupied.size-usage.used)+' 个':''}</small></h3>
      {!!assignments.length && <InputGroup className="resource-search">
        <InputGroupAddon align="inline-start"><Search aria-hidden/></InputGroupAddon>
        <InputGroupInput aria-label="搜索地址占用" placeholder="搜索名称或虚拟 IP" value={search} onChange={e=>setSearch(e.target.value)}/>
        {search && <InputGroupAddon align="inline-end"><InputGroupButton size="icon-sm" aria-label="清除搜索" onClick={()=>setSearch('')}><X/></InputGroupButton></InputGroupAddon>}
      </InputGroup>}
    </div>
    {filtered.length ? <div className="table-wrap">
      <Table aria-label="地址占用">
        <TableHeader><TableRow><TableHead>{dynamic?'预留 IPv4':'虚拟 IP'}</TableHead><TableHead>使用者</TableHead><TableHead>{dynamic?'实际 IPv4':'类型 / 网关'}</TableHead><TableHead>地址位置</TableHead></TableRow></TableHeader>
        <TableBody>{filtered.map(a=>{
          const inPool = ipNumber(a.ip)>=ipNumber(pool.start)&&ipNumber(a.ip)<=ipNumber(pool.end)
          return <TableRow key={a.ip}>
            <TableCell data-kind="title" data-label={dynamic?'预留 IPv4':'虚拟 IP'}><strong className="mono">{a.ip}</strong></TableCell>
            <TableCell data-label="使用者">{a.name}</TableCell>
            <TableCell data-label={dynamic?'实际 IPv4':'类型 / 网关'} className={'whitespace-normal wrap-anywhere'+(dynamic?' mono':'')}>{a.kind}</TableCell>
            <TableCell data-label="地址位置"><span className={'pill '+(inPool?'green':'orange')}>{inPool?'池内':'池外'}</span></TableCell>
          </TableRow>
        })}</TableBody>
      </Table>
    </div> : <p className="hint" role="status">{search.trim()?'没有匹配的地址记录。':'还没有已分配的地址。'}</p>}
    {edit&&<Publish scope={scope} title="编辑地址池" fast
      description={(followRange?'跟随网络地址范围自动分配':edit.automatic?'自动分配':'仅手动分配，保留地址池')+' · '+edit.start+' 至 '+edit.end+'。现有节点地址不变。'}
      draft={{...scope.policy,ipv4_pool:followRange?undefined:edit}} onClose={()=>setEdit(undefined)}
      disabled={!!startError||!!endError||!changed}>
      <div className="split-line">
        <div className="help-caption"><h3>节点地址分配</h3>
          <HelpTip label="节点地址分配" descriptionId="pool-policy">手动指定的地址可以在池外。调整地址池时保留现有地址。</HelpTip>
        </div>
        <Button type="button" variant="link" disabled={followRange} onClick={()=>change(limits,true)}>恢复全网段自动分配</Button>
      </div>
      <Label className="flex items-center gap-2"><Checkbox checked={edit.automatic} onCheckedChange={automatic=>change({...edit,automatic})}/>自动分配新节点地址</Label>
      <Field data-invalid={!!startError}><FieldLabel><span>起始地址</span>
        <Input required value={edit.start} aria-invalid={!!startError} aria-describedby={startError?'pool-start-error':'pool-policy pool-help'}
          onChange={e=>change({...edit,start:e.target.value.trim()})}/></FieldLabel>
        {startError && <FieldError id="pool-start-error">{startError}</FieldError>}</Field>
      <Field data-invalid={!!endError}><FieldLabel><span>结束地址</span>
        <Input required value={edit.end} aria-invalid={!!endError} aria-describedby={endError?'pool-end-error':'pool-policy pool-help'}
          onChange={e=>change({...edit,end:e.target.value.trim()})}/></FieldLabel>
        {endError && <FieldError id="pool-end-error">{endError}</FieldError>}
        <FieldDescription id="pool-help">可用范围 {limits.start} – {limits.end}</FieldDescription></Field>
      {proposed && edit.automatic && <p role="status" className={proposed.next?'notice-row':'notice'}>
        {proposed.next?'调整后剩余 '+proposed.remaining+' 个地址，下一可分配地址为 '+proposed.next+'。':'所选范围已满，新节点无法自动分配地址。'}
      </p>}
    </Publish>}
  </section>
}

function NetworkReviewSheet({network,config,draft,changes,newRange,mtuChanged,unavailable,onClose,onPublished}:{
  network:Network
  config?:Configuration
  draft:Policy
  changes:string[]
  newRange?:boolean
  mtuChanged?:boolean
  unavailable?:string
  onClose:()=>void
  onPublished:()=>void
}) {
  const [base] = useState(network)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const errorId = useId()
  const {rootProps, close} = useOverlay(onClose, pending)
  const {canConfirm, titleRef} = useReviewStep(true)
  const stale = network.id !== base.id || network.revision !== base.revision
  const blocked = !rootProps.open || pending || stale || !!unavailable
  const review = useQuery({
    queryKey:['preview', base.id, base.revision, config ?? null, draft],
    queryFn:()=>policyApi.preview(base, draft, config),
    enabled:!blocked,
    gcTime:0,
    retry:false,
    refetchOnWindowFocus:false,
  })
  const checking = review.fetchStatus !== 'idle'
  const confirmable = canConfirm && !blocked && !checking && review.isSuccess && !review.error

  async function confirm() {
    if (!confirmable) return
    setPending(true)
    setError('')
    try {
      if (config) await api.updateConfig(base, config, draft)
      else await policyApi.save(base, draft)
      onPublished()
      close()
    } catch (e) {
      setError(message(e))
      setPending(false)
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
          <h3>本次变更 <small>{changes.length} 项</small></h3>
          {changes.map((text,i)=><p className="sub wrap-anywhere" key={i}>{text}</p>)}
          {newRange && <p className="notice">请确认手动填写的转发目标和防火墙网段仍然有效。</p>}
        </section>
        {!stale && !unavailable && (checking ?
          <p role="status" className="muted">{review.isPaused ? '网络连接中断，正在等待恢复…' : '正在检查配置和受影响的节点…'}</p>
          : review.error ? <Alert variant="destructive"><CircleAlert/><AlertDescription>
            {message(review.error)} <Button type="button" variant="link" disabled={blocked} onClick={()=>void review.refetch()}>重新检查</Button>
          </AlertDescription></Alert>
          : review.data && <section className="config-section">
            {review.data.warnings.map((text,index)=><p className="notice mb-3" key={index}>{text}</p>)}
            <AffectedNodes network={network} ids={review.data.affected} impacts={review.data.impacts}/>
            {mtuChanged && <p className="hint">{network.nodes.filter(n=>n.mtu_override!==null).length} 个节点保留独立 MTU。新节点将继承更新后的默认值。</p>}
          </section>)}
        {stale && !pending && <Alert variant="destructive"><CircleAlert/><AlertDescription>网络配置已更新至 v{network.revision}，请关闭后重新核对。</AlertDescription></Alert>}
        {error && <Alert id={errorId} variant="destructive"><CircleAlert/><AlertDescription>{error}</AlertDescription></Alert>}
      </ScrollPanel>
      <SheetFooter>
        <Button type="button" variant="ghost" disabled={pending} onClick={close}>返回修改</Button>
        <Button type="button" disabled={!confirmable} onClick={()=>void confirm()}>
          {!pending && <ArrowUpRight/>}{pending ? '提交中…' : '确认发布'}
        </Button>
      </SheetFooter>
    </SheetContent>
  </Sheet>
}

export function SettingsPage({scope, coordinator, configure, showDetail, section, openSection}: {
  showDetail:(id:string)=>void
  scope:Scope
  coordinator?:Coordinator
  configure:(id?:string)=>void
  section:string
  openSection?:(section:string)=>void
}) {
  if (section==='mesh' || section==='derp')
    return <NetworkMesh scope={scope} coordinator={coordinator} configure={configure} openSection={openSection}/>
  if (section==='dns') return <NetworkDns scope={scope} configure={configure}/>
  if (section==='security')
    return <NetworkSecurity scope={scope} showDetail={showDetail} openMesh={openSection ? ()=>openSection('mesh') : undefined}/>
  if (section==='engine') return <NetworkEngine scope={scope} configure={configure}/>
  return <NetworkGeneral scope={scope} configure={configure}/>
}

function NetworkGeneral({scope, configure}: {scope:Scope; configure:(id?:string)=>void}) {
  const {network, policy, unavailable, onSuccess} = scope
  const id = useId()
  const formId = id+'-form'
  const [edit, setEdit] = useState<{baseRevision:number; name?:string; cidr?:string; mtu?:string} | null>(null)
  const [checked, setChecked] = useState(false)
  const [reviewing, setReviewing] = useState(false)

  const stale = !!edit && edit.baseRevision !== network.revision
  const locked = stale || !!unavailable
  const patch = (next:{name?:string; cidr?:string; mtu?:string}) =>
    setEdit(prev => ({baseRevision: prev?.baseRevision ?? network.revision, ...prev, ...next}))

  const name = edit?.name ?? network.name
  const cidr = edit?.cidr ?? network.cidr
  const mtuText = edit?.mtu ?? String(network.mtu)
  const targetMtu = Number(mtuText)
  const newRange = cidr.trim() !== network.cidr
  const mtuChanged = targetMtu !== network.mtu
  const invalidName = nameError(name)
  const invalidRange = newRange ? subnetError(cidr.trim(), network, policy) : ''
  const invalidMtu = !Number.isInteger(targetMtu) || targetMtu < mtuLimits.min || targetMtu > mtuLimits.max

  const changes: string[] = []
  if (name.trim() !== network.name) changes.push('网络名称 · '+network.name+' → '+name.trim())
  if (newRange) changes.push('IPv4 地址范围 · '+network.cidr+' → '+cidr.trim())
  if (mtuChanged) changes.push('默认 MTU · '+network.mtu+' B → '+targetMtu+' B')

  const dirty = changes.length > 0
  const canReview = !locked && dirty
  const config: Configuration = {network:{name:name.trim(), cidr:cidr.trim(), mtu:targetMtu}}
  const mtuOverrides = network.nodes.filter(n=>n.mtu_override!==null)

  const resetDraft = () => { setEdit(null); setChecked(false) }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!canReview) return
    setChecked(true)
    const invalid = invalidName ? 'name' : invalidRange ? 'cidr' : invalidMtu ? 'mtu' : undefined
    if (invalid) {
      const field = event.currentTarget.elements.namedItem(invalid)
      if (field instanceof HTMLInputElement) field.focus()
      return
    }
    setReviewing(true)
  }

  return <>
    <Header title="常规与地址" note={network.name+' · '+network.nodes.length+' 个节点 · v'+network.revision}/>

    {stale && <Alert variant="destructive" className="mb-4"><CircleAlert/><AlertDescription>
      网络配置已更新至 v{network.revision}，当前未保存的修改基于旧版本。
      <Button type="button" variant="link" onClick={resetDraft}>重新加载最新配置</Button>
    </AlertDescription></Alert>}

    <form id={formId} className="network-editor" noValidate autoComplete="off" onSubmit={submit} onKeyDownCapture={preventRepeat}>
      <section className="network-editor-section">
        <h3>基础信息</h3>
        <div className="network-basic-grid">
          <Field data-invalid={checked && !!invalidName}>
            <FieldLabel><span>网络名称</span>
              <Input name="name" value={name} maxLength={48} required spellCheck={false} disabled={locked}
                aria-invalid={checked && !!invalidName}
                aria-describedby={checked && invalidName ? id+'-name-error' : undefined}
                onChange={e=>patch({name:e.target.value})}/>
            </FieldLabel>
            {checked && <FieldError id={id+'-name-error'}>{invalidName}</FieldError>}
          </Field>
          <Field data-invalid={checked && !!invalidRange}>
            <HelpLabel htmlFor={id+'-cidr'} label="IPv4 地址范围" descriptionId={id+'-range'}
              help="使用前缀为 /16 至 /30 的私有网段。调整范围时须保留已分配地址，不能与独立 VPN 地址池重叠。"/>
            <Input id={id+'-cidr'} name="cidr" value={cidr} required spellCheck={false} disabled={locked}
                aria-invalid={checked && !!invalidRange}
                aria-describedby={id+'-range'+(checked && invalidRange ? ' '+id+'-range-error' : '')}
                onChange={e=>patch({cidr:e.target.value})}/>
            {checked && <FieldError id={id+'-range-error'}>{invalidRange}</FieldError>}
          </Field>
          <Field data-invalid={checked && invalidMtu}>
            <HelpLabel htmlFor={id+'-mtu-input'} label="默认 MTU（字节）" descriptionId={id+'-mtu'}
              help={'范围 '+mtuLimits.min+' 至 '+mtuLimits.max+' 字节。新节点和继承默认值的节点使用此设置。'}/>
            <Input id={id+'-mtu-input'} name="mtu" value={mtuText} {...mtuLimits} required disabled={locked}
                aria-invalid={checked && invalidMtu}
                aria-describedby={id+'-mtu'+(mtuOverrides.length?' '+id+'-overrides':'')+(checked && invalidMtu ? ' '+id+'-mtu-error' : '')}
                onChange={e=>patch({mtu:e.target.value})}/>
            {!!mtuOverrides.length && <FieldDescription id={id+'-overrides'}>
              <span className="override-inline">
                独立配置：
                {mtuOverrides.map(n=><Button key={n.id} type="button" variant="link" onClick={()=>configure(n.id)}>{n.name}（{n.mtu_override}）</Button>)}
              </span>
            </FieldDescription>}
            {checked && <FieldError id={id+'-mtu-error'}>{invalidMtu && mtuError}</FieldError>}
          </Field>
        </div>
      </section>

      {(dirty || !!edit) && <div className="floating-bar" role="status">
        <span className="floating-bar-status">
          <Circle aria-hidden className={'dot '+(dirty?'blue':'muted')}/>
          <span className="min-w-0">
            {dirty
              ? <>有 <strong>{changes.length}</strong> 项未发布修改：{changes.slice(0,2).join('；')}{changes.length>2?' 等':''}</>
              : '未检测到有效变更'}
          </span>
        </span>
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <Button type="button" variant="ghost" onClick={resetDraft}><RotateCcw/>放弃更改</Button>
          <Button type="submit" disabled={!canReview}>{dirty ? '预览变更（'+changes.length+'）' : '预览变更'}</Button>
        </div>
      </div>}
    </form>

    <AllocationSection scope={scope}/>

    {reviewing && <NetworkReviewSheet network={network} config={config} draft={policy} changes={changes}
      newRange={newRange} mtuChanged={mtuChanged} unavailable={unavailable}
      onClose={()=>setReviewing(false)}
      onPublished={()=>{
        resetDraft()
        onSuccess('已保存常规配置，正在同步受影响节点。')
      }}/>}
  </>
}

function NetworkMesh({scope, coordinator, configure, openSection}: {
  scope:Scope
  coordinator?:Coordinator
  configure:(id?:string)=>void
  openSection?:(section:string)=>void
}) {
  const {network, policy, unavailable, onSuccess} = scope
  const id = useId()
  const formId = id+'-form'
  const [edit, setEdit] = useState<{baseRevision:number; flags?:Flags; listen?:string; peers?:PeerRow[]} | null>(null)
  const [reviewing, setReviewing] = useState(false)

  const stale = !!edit && edit.baseRevision !== network.revision
  const locked = stale || !!unavailable
  const patch = (next:{flags?:Flags; listen?:string; peers?:PeerRow[]}) =>
    setEdit(prev => ({baseRevision: prev?.baseRevision ?? network.revision, ...prev, ...next}))

  const savedFlags: Flags = policy.defaults
  const inputs: Flags = edit?.flags ?? savedFlags
  const values = normalizeSettings({...inputs, magic_dns: policy.defaults.magic_dns, advanced: policy.defaults.advanced})
  const initialPort = policy.listen_port ?? 11010
  const listenText = edit?.listen ?? String(initialPort)
  const port = Number(listenText)
  const rows = edit?.peers ?? peerRows(policy)
  const plan = peerPlan(policy, rows, network.nodes)
  const listenError = !!plan && (!Number.isInteger(port) || port < 1 || port > 65535)
  const draft = policyDraft(plan?.policy ?? policy, undefined, values, port)

  const changes: string[] = []
  for (const option of meshOptions) {
    const key = option.id
    if (savedFlags[key] === values[key]) continue
    changes.push(option.name+' · '+flagText(!!savedFlags[key])+' → '+flagText(!!values[key]))
  }
  if (port !== initialPort) changes.push('组网监听端口 · '+initialPort+' → '+port)
  if (plan) changes.push(...peerChanges(policy, draft, network.nodes))

  const dirty = changes.length > 0
  const canReview = !locked && dirty && !plan?.error && !listenError

  const coordination = coordinator && gatewaySummary(network.nodes, policy, scope.stats)

  const coreOverrides = useMemo(()=>{
    const map: Partial<Record<Exclude<keyof typeof policy.defaults,'advanced'>, NetworkNode[]>> = {}
    for (const option of meshOptions) {
      map[option.id] = network.nodes.filter(n=>policy.overrides[n.id]?.[option.id]!==undefined)
    }
    return map
  }, [network.nodes, policy.overrides])

  const resetDraft = () => setEdit(null)

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!canReview) return
    setReviewing(true)
  }

  return <>
    <Header title="组网与中继"/>

    {stale && <Alert variant="destructive" className="mb-4"><CircleAlert/><AlertDescription>
      网络配置已更新至 v{network.revision}，当前未保存的修改基于旧版本。
      <Button type="button" variant="link" onClick={resetDraft}>重新加载最新配置</Button>
    </AlertDescription></Alert>}

    <form id={formId} className="network-editor" noValidate autoComplete="off" onSubmit={submit} onKeyDownCapture={preventRepeat}>
      <section className="network-editor-section">
        <div className="help-caption"><h3>默认连接策略</h3>
          <HelpTip label="默认连接策略">仅影响继承默认值的节点。Magic DNS 在「DNS 管理」中设置。</HelpTip>
        </div>
        <ConfigFlags defaults={policy.defaults} values={inputs} member={false} items={meshOptions}
          disabled={locked} change={next=>patch({flags:next})} overrides={coreOverrides} onConfigureNode={configure}/>
        {coordinator && coordination && <div className="network-runtime-strip">
          <span className="hint">
            Gateway · 仅限正式节点 · {coordinator.relay_data?'允许中继业务流量':'仅转发信令'}
            {coordination.label && <span className={coordination.failed?'notice':undefined}> · {scope.statsPending?'正在读取…':coordination.label}</span>}
            {!!coordination.disabled && <> · {coordination.disabled} 台未开启打洞</>}
          </span>
        </div>}
        {!coordinator && !rows.length && !policy.network_options?.derp?.enabled && <p className="notice mt-3" role="status">
          尚未配置组网入口。请在「系统 → Gateway」启用 Gateway，或在高级设置中添加手动对端。
        </p>}
      </section>

      {plan && <section className="network-editor-section">
        <h3>监听与对端</h3>
        <div className="config-fields">
          <Field className="network-port-field" data-invalid={listenError}>
            <HelpLabel htmlFor={id+'-port'} label="组网监听端口" descriptionId={id+'-protocols'}
              help="同时监听 TCP 和 UDP。单独设置监听地址的节点不使用此端口。"/>
            <Input id={id+'-port'} name="listen" type="number" min={1} max={65535} step={1} required value={listenText}
                disabled={locked} onChange={e=>patch({listen:e.target.value})}
                aria-invalid={listenError} aria-describedby={id+'-protocols'+(policy.defaults.advanced?.listener_urls!==undefined?' '+id+'-listen':'')+(listenError?' '+id+'-listen-error':'')}/>
            {policy.defaults.advanced?.listener_urls!==undefined && <FieldDescription id={id+'-listen'}>
              已自定义监听地址。恢复默认监听后才会使用此端口。
            </FieldDescription>}
            <FieldError id={id+'-listen-error'}>{listenError && '端口须为 1 至 65535 的整数。'}</FieldError>
          </Field>
          <PeerSettings focus={scope.focus} secure={policy.network_options?.secure_mode} nodes={network.nodes} rows={rows}
            error={plan.error} busy={locked} change={next=>patch({peers:next})}/>
        </div>
      </section>}

      {(dirty || !!edit) && <div className="floating-bar" role="status">
        <span className="floating-bar-status">
          <Circle aria-hidden className={'dot '+(plan?.error || listenError ? 'red' : dirty ? 'blue' : 'muted')}/>
          <span className="min-w-0">
            {plan?.error || listenError ? '请先修正上方错误项'
              : dirty ? <>有 <strong>{changes.length}</strong> 项未发布修改：{changes.slice(0,2).join('；')}{changes.length>2?' 等':''}</>
              : '未检测到有效变更'}
          </span>
        </span>
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <Button type="button" variant="ghost" onClick={resetDraft}><RotateCcw/>放弃更改</Button>
          <Button type="submit" disabled={!canReview}>{dirty ? '预览变更（'+changes.length+'）' : '预览变更'}</Button>
        </div>
      </div>}
    </form>

    <DerpPage scope={scope} embedded openSecurity={openSection ? ()=>openSection('security') : undefined}/>

    {reviewing && <NetworkReviewSheet network={network} draft={draft} changes={changes}
      unavailable={unavailable} onClose={()=>setReviewing(false)}
      onPublished={()=>{
        resetDraft()
        onSuccess('已保存组网配置，正在同步受影响节点。')
      }}/>}
  </>
}

function NetworkEngine({scope, configure}: {scope:Scope; configure:(id?:string)=>void}) {
  const {network, policy, unavailable, onSuccess} = scope
  const id = useId()
  const formId = id+'-form'
  const [edit, setEdit] = useState<{baseRevision:number; flags:Flags} | null>(null)
  const [reviewing, setReviewing] = useState(false)

  const stale = !!edit && edit.baseRevision !== network.revision
  const locked = stale || !!unavailable

  const savedFlags: Flags = policy.defaults
  const inputs: Flags = edit?.flags ?? savedFlags
  const values = normalizeSettings({...policy.defaults, advanced: inputs.advanced})
  const errors = advancedErrors(values)
  const port = policy.listen_port ?? 11010
  const draft = policyDraft(policy, undefined, values, port)
  const changes = advancedChanges(savedFlags, values, policy.defaults, false, port, port)
  const dirty = changes.length > 0
  const canReview = !locked && dirty && !Object.keys(errors).length

  const advOverrides = useMemo(()=>{
    const map = new Map<string, NetworkNode[]>()
    for (const option of advancedOptions) {
      const matched = network.nodes.filter(n=>policy.overrides[n.id]?.advanced?.[option.id]!==undefined)
      if (matched.length) map.set(option.id, matched)
    }
    return map
  }, [network.nodes, policy.overrides])

  const infoMap = useMemo(()=>nodeInfo(network.nodes, policy), [network.nodes, policy])
  const customNodes = network.nodes.filter(n=>infoMap.get(n.id)?.custom.length)

  const resetDraft = () => setEdit(null)

  return <>
    <Header title="引擎默认" count={advancedOptions.length} help="未自定义的参数沿用 EasyTier 客户端默认值。节点独立配置优先。"/>

    {stale && <Alert variant="destructive" className="mb-4"><CircleAlert/><AlertDescription>
      网络配置已更新至 v{network.revision}，当前未保存的修改基于旧版本。
      <Button type="button" variant="link" onClick={resetDraft}>重新加载最新配置</Button>
    </AlertDescription></Alert>}

    <form id={formId} className="network-editor" noValidate autoComplete="off"
      onSubmit={e=>{e.preventDefault(); if (canReview) setReviewing(true)}} onKeyDownCapture={preventRepeat}>
      <section className="network-editor-section">
        <AdvancedSettings defaults={policy.defaults} values={inputs} member={false}
          errors={errors} port={port} disabled={locked}
          change={next=>setEdit({baseRevision: edit?.baseRevision ?? network.revision, flags: next})}
          overrideNodes={advOverrides} onConfigureNode={configure}/>
      </section>

      {(dirty || !!edit) && <div className="floating-bar" role="status">
        <span className="floating-bar-status">
          <Circle aria-hidden className={'dot '+(Object.keys(errors).length ? 'red' : dirty ? 'blue' : 'muted')}/>
          <span className="min-w-0">
            {Object.keys(errors).length ? '请先修正标红的配置项'
              : dirty ? <>有 <strong>{changes.length}</strong> 项未发布修改：{changes.slice(0,2).join('；')}{changes.length>2?' 等':''}</>
              : '未检测到有效变更'}
          </span>
        </span>
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <Button type="button" variant="ghost" onClick={resetDraft}><RotateCcw/>放弃更改</Button>
          <Button type="submit" disabled={!canReview}>{dirty ? '预览变更（'+changes.length+'）' : '预览变更'}</Button>
        </div>
      </div>}
    </form>

    <section className="network-defaults">
      <div className="heading wrap">
        <h3>节点独立配置汇总</h3>
        <span className="subtle">{network.nodes.length
          ? (network.nodes.length-customNodes.length)+' 台全部继承 · '+customNodes.length+' 台有独立配置'
          : '新节点接入后默认继承以上配置'}</span>
      </div>
      {customNodes.length ? <div className="table-wrap">
        <Table aria-label="节点独立配置">
          <TableHeader><TableRow>
            <TableHead>节点</TableHead><TableHead>节点配置覆盖</TableHead>
            <TableHead>操作</TableHead>
          </TableRow></TableHeader>
          <TableBody>{customNodes.map(node=>{
            const info = infoMap.get(node.id)!
            return <TableRow key={node.id}>
              <TableCell data-label="节点" data-kind="title"><strong>{node.name}</strong><small className="micro mono">{node.ip}</small></TableCell>
              <TableCell data-label="节点配置覆盖" className="ln-wrap">{info.custom.join('、')}</TableCell>
              <TableCell data-label="操作" data-kind="actions">
                <Button type="button" variant="link" onClick={()=>configure(node.id)}><Settings2/>节点配置</Button>
              </TableCell>
            </TableRow>
          })}</TableBody>
        </Table>
      </div> : <p className="hint">{network.nodes.length ? '当前所有节点均完全继承网络默认配置。' : '接入节点后，可在此集中查看各节点的覆盖项。'}</p>}
    </section>

    {reviewing && <NetworkReviewSheet network={network} draft={draft} changes={changes}
      unavailable={unavailable} onClose={()=>setReviewing(false)}
      onPublished={()=>{
        resetDraft()
        onSuccess('已保存引擎默认参数，正在同步受影响节点。')
      }}/>}
  </>
}
