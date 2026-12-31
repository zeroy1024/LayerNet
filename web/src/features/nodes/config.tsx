import {ConfigConflict} from './config-conflict'
import {deployment,type ChangeNotice} from '@/lib/policy/deployment'
import {retryNotice} from './node-types'
import {nodeActions} from '@/lib/engine/admission'
import {nodeApi} from '@/api/nodes'
import {useSubmission} from '@/hooks/use-submission'
import {useConfigPreview} from '@/hooks/use-config-preview'
import {draftStatus,staleTarget} from '@/lib/policy/publication'
import {ConfigImpact} from '@/components/configuration/config-impact'
import {policyOptions} from '@/queries/policy'
import { useId, useRef, useState, type FormEvent } from 'react'
import { useQuery } from '@tanstack/react-query'
import { CircleAlert, ArrowUpRight, RotateCcw } from 'lucide-react'
import { api, message, type Configuration, type Network, type NetworkNode } from '@/api'
import {
  Alert, AlertDescription, Button, Field, FieldLabel, HelpLabel, FieldDescription, FieldError, Input,
  Sheet, SheetContent, SheetHeader, SheetTitle, SheetDescription, SheetFooter,
  ScrollPanel,
} from '@/components/ui'
import { State, OverviewNotice, type OverviewStatus } from '@/components/status'
import { addressError, nameError, mtuLimits, mtuError, networkHints, portLimits } from '@/lib/network-fields'
import {ReviewChanges} from '@/components/review'
import { Readback } from './node-readback'
import { advancedChanges, advancedErrors, customNames, groups, flagText, normalizeSettings, options, restoreInherited } from '@/lib/engine/index'
import {AdvancedSettings} from '@/components/configuration/advanced-settings'
import {ConfigTabs} from './config-tabs'
import {SettingsGroup} from '@/components/settings-controls'
import {settingsSections,type SettingsSection} from '@/lib/navigation'
import {policyDraft,subnetError,type Flags} from '@/lib/policy/configuration'
import {PeerEditor} from '@/components/configuration/peer-settings'
import {peerChanges,peerPlan,peerRows,type PeerRow} from '@/lib/policy/peers'
import {useDraftOverlay} from '@/components/draft-guard'
import { preventRepeat, useReviewStep } from '@/hooks/use-review-step'

interface Props extends OverviewStatus {
  network: Network
  node?: NetworkNode
  onClose: () => void
  onSuccess:ChangeNotice
}

export function EditConfig(props:Props) {
  const [attempt,setAttempt]=useState(0)
  return <ConfigEditor key={attempt} {...props} restart={()=>setAttempt(n=>n+1)}/>
}

function ConfigEditor({network,node,onClose,onSuccess,unavailable,retryOverview,restart}:Props & {restart:()=>void}) {
  const id = useId()
  const nameRef = useRef<HTMLInputElement>(null)
  const [base] = useState({network,node})
  const [cidr,setCidr] = useState(network.cidr)
  const [flags,setFlags] = useState<Flags>()
  const [peers,setPeers] = useState<PeerRow[]>()
  const [listen,setListen] = useState<string>()
  const [name, setName] = useState(node?.name ?? network.name)
  const savedIp=base.node?.ip??''
  const [ip, setIp] = useState(savedIp)
  const [inherit, setInherit] = useState(!!node && node.mtu_override === null)
  const [mtu, setMtu] = useState(String(node?.effective_mtu ?? network.mtu))
  const [section,setSection]=useState<SettingsSection>('general')
  const [confirmation, setConfirmation] = useState('')
  const [checked, setChecked] = useState(false)
  type Action='publish' | 'activate' | 'retry'
  const {action:pending,error,setError,begin,fail}=useSubmission<Action>()
  const {review:preview, startReview, back, canConfirm, titleRef} = useReviewStep()
  const stale = staleTarget(base.network,network,base.node,node)
  const policy = useQuery({
    ...policyOptions(base.network),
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
  const invalidIp = newAddress ? addressError(ip, base.network, base.node?.id) : ''
  const bound = newAddress && original?.services.some(s=>s.node_id===base.node?.id && s.bind_ip===savedIp)
  const invalidMtu = !Number.isInteger(target) || target < mtuLimits.min || target > mtuLimits.max

  const invalidSection=bound || (checked && (invalidName || invalidRange || invalidIp || invalidMtu)) ? 'general'
    : listenError || plan?.error ? 'mesh' : groups.find(g=>g.items.some(item=>errors[item.id]))?.section
  const changes:string[]=[]
  const oldName = base.node?.name??base.network.name
  if(name.trim()!==oldName) changes.push((base.node?'节点名称':'网络名称')+' · '+oldName+' → '+name.trim())
  if(newAddress) changes.push('虚拟 IPv4 · '+savedIp+' → '+ip.trim())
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
  const {blocked:locked}=draftStatus({open:rootProps.open,pending:!!pending,stale,unavailable})
  const canReview = !locked && !unchanged && ready && !bound && !plan?.error && !listenError && !Object.keys(errors).length
  const config: Configuration = base.node
    ? {node:{id:base.node.id,revision:base.node.revision,name:name.trim(),ip:ip.trim(),mtu_override:inherit?null:target}}
    : {network:{name:name.trim(),cidr:cidr.trim(),mtu:target}}

  // The same object-level change and policy snapshot are previewed and committed
  // together. Never apply remaining fields in a second, unreviewed request.
  const valid=!invalidName && !invalidIp && !invalidRange && !invalidMtu
  const review=useConfigPreview(base.network,config,draft,{
    review:preview,enabled:canReview,canConfirm:canConfirm&&valid,
  })
  const {canRetry, canActivate} = node ? nodeActions(node) : {canRetry:false, canActivate:false}

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (preview || !canReview) return
    setChecked(true)
    setError('')
    const invalid = invalidName ? 'name' : invalidIp ? 'ip' : invalidRange ? 'cidr' : invalidMtu ? 'mtu' : undefined
    if (invalid) {
      const form=event.currentTarget
      setSection('general')
      requestAnimationFrame(()=>{
        const field=form.elements.namedItem(invalid)
        if (field instanceof HTMLInputElement) field.focus()
      })
      return
    }
    if (nameOnly) void apply('publish')
    else startReview()
  }

  // All three operations share a lock. An in-flight request must outlive
  // neither the editor nor the node/version the operator confirmed.
  async function apply(action:Action) {
    if (locked || !ready || !draft) return
    const {network:net,node:member} = base
    const canRename = !preview && nameOnly && canReview && valid
    if (action === 'publish' ? !(review.confirmable || canRename) : preview || !unchanged || !member) return
    if (action === 'activate' && (!canActivate || confirmation !== member?.name)) return
    if (action === 'retry' && !canRetry) return
    if (!begin(action)) return
    try {
      if (action === 'publish') {
        const result=await api.updateConfig(net,config,draft)
        // The name-only shortcut has no preview. Require the returned
        // member to confirm that its runtime version actually advanced.
        const affected=canRename
          ? member && result?.id===member.id && result.revision===member.revision+1 ? [member.id] : []
          : review.query.data?.affected
        onSuccess('已保存'+(member?'节点配置。':'网络配置。'),deployment(net,affected))
      } else if (member && action === 'activate') {
        await nodeApi.activate(net,member,confirmation)
        onSuccess('已允许该节点接收网络配置，正在同步。',deployment(net,[member.id]))
      } else if (member) {
        await nodeApi.retry(net,member)
        onSuccess('已为 '+member.name+' 重新发起同步。',deployment(net,[member.id]))
      }
      close()
    } catch (e) {
      fail(e)
    }
  }

  if(stale && !pending)return <Sheet {...rootProps}>
    <SheetContent>
      <ConfigConflict base={base} network={network} node={node} changes={changes} error={error}
        close={close} restart={restart} unavailable={unavailable} retry={retryOverview}/>
      {guard}
    </SheetContent>
  </Sheet>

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
              {(newAddress || newRange) && <p className="notice">请确认手动填写的转发目标和防火墙网段仍然有效。</p>}
            </section>
            {!stale && !unavailable && ready &&
              <ConfigImpact network={network} preview={review} blocked={locked} mtuChanged={!node && mtuChanged}/>}
          </> : (
            <>
              {node?.error && <Alert variant="destructive"><CircleAlert/><AlertDescription>{node.error}</AlertDescription></Alert>}
              {canRetry && <section className="note-stack">
                <p className="hint" id={id+'-retry'}>{retryNotice}</p>
                <Button type="button" variant="secondary" onClick={()=>void apply('retry')} disabled={!unchanged || locked || !ready}
                  aria-describedby={id+'-retry'}>{pending==='retry' ? '重新下发中…' : '重新下发已保存的配置'}</Button>
              </section>}
              {node && original && <div className="split-line">
                <span className="subtle">{overrides ? '独立配置 '+overrides+' 项' : '全部继承网络默认值'}</span>
                <Button type="button" variant="link" disabled={locked || !ready || !overrides}
                  onClick={()=>{setInherit(true);setMtu(String(base.network.mtu));setFlags(restoreInherited(values));setError('')}}>
                  <RotateCcw/>全部恢复继承
                </Button>
              </div>}
              <ConfigTabs section={section} change={setSection} invalid={invalidSection}>
                {section==='general' && <SettingsGroup title="基础信息">
                  <Field className="settings-row" data-invalid={checked && !!invalidName}>
                    <HelpLabel htmlFor={id+'-name-input'} label={node?'节点名称':'网络名称'} descriptionId={id+'-name'}
                      help={node?'同步到客户端主机名。使用 1 至 32 个英文字母、数字或短横线，首尾须为字母或数字。':'最多 48 个字符。'}/>
                    <Input id={id+'-name-input'} ref={nameRef} name="name" placeholder={node?networkHints.node:networkHints.name}
                      value={name} onChange={event => setName(event.target.value)}
                      maxLength={node ? 32 : 48} disabled={locked} required spellCheck={false}
                      aria-invalid={checked && !!invalidName} aria-describedby={id+'-name'+(checked && invalidName ? ' '+id+'-name-error' : '')}/>
                    {checked && <FieldError id={id+'-name-error'}>{invalidName}</FieldError>}
                  </Field>
                  {node && <Field className="settings-row" data-invalid={(checked && !!invalidIp) || !!bound}>
                    <HelpLabel htmlFor={id+'-ip-input'} label="虚拟 IPv4" descriptionId={id+'-ip'}
                      help={'选择 '+network.cidr+' 内未被占用的地址。'}/>
                    <Input id={id+'-ip-input'} name="ip" required value={ip} placeholder={networkHints.address(base.network.cidr)}
                      disabled={locked} onChange={e=>setIp(e.target.value)}
                      aria-invalid={(checked && !!invalidIp) || !!bound}
                      aria-describedby={id+'-ip'+((checked && invalidIp) || bound ? ' '+id+'-ip-error' : '')}/>
                    {newAddress && !invalidIp && <p className="notice" role="status">更改 IP 会中断原地址上的连接。</p>}
                    <FieldError id={id+'-ip-error'}>{bound ? '有服务绑定了该节点的原虚拟 IP。请先修改对应服务的监听地址。' : checked && invalidIp}</FieldError>
                  </Field>}
                  {!node && <Field className="settings-row" data-invalid={checked && !!invalidRange}>
                    <HelpLabel htmlFor={id+'-cidr'} label="IPv4 地址范围" descriptionId={id+'-range'}
                      help={networkHints.editSubnet}/>
                    <Input id={id+'-cidr'} name="cidr" required spellCheck={false} value={cidr} placeholder={networkHints.cidr}
                        disabled={locked} onChange={e=>setCidr(e.target.value)}
                        aria-invalid={checked && !!invalidRange} aria-describedby={id+'-range'+(checked && invalidRange?' '+id+'-range-error':'')}/>
                    <FieldError id={id+'-range-error'}>{checked && invalidRange}</FieldError>
                  </Field>}
                </SettingsGroup>}
                {section==='mesh' && plan && <SettingsGroup title="组网入口">
                  <PeerEditor nodes={base.network.nodes} rows={rows} error={plan.error}
                    busy={locked || !ready} change={next=>{setPeers(next);setError('')}}/>
                </SettingsGroup>}
                {original && <AdvancedSettings section={section} defaults={original.defaults} values={inputs} member={!!node}
                  errors={errors} port={listenError?initialPort:port} disabled={locked || !ready}
                  change={next=>{setFlags(next);setError('')}}>
                  {section==='general' &&
                    <Field className="settings-row" data-invalid={checked && invalidMtu}>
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
                    </Field>}
                  {section==='mesh' && plan &&
                    <Field className="settings-row" data-invalid={listenError}>
                      <HelpLabel htmlFor={id+'-port'} label="组网监听端口" descriptionId={id+'-listen'}
                        help="同时监听 TCP 和 UDP。单独设置监听地址的节点不使用此端口。"/>
                      <Input id={id+'-port'} name="listen" {...portLimits} value={listen??initialPort}
                          disabled={locked || !ready} onChange={e=>setListen(e.target.value)}
                          aria-invalid={listenError} aria-describedby={id+'-listen'+(values.advanced?.listener_urls!==undefined?' '+id+'-custom':'')+(listenError?' '+id+'-listen-error':'')}/>
                      {values.advanced?.listener_urls!==undefined && <FieldDescription id={id+'-custom'}>
                        已自定义监听地址。恢复默认监听后才会使用此端口。
                      </FieldDescription>}
                      <FieldError id={id+'-listen-error'}>{listenError && '端口须为 1 至 65535 的整数。'}</FieldError>
                    </Field>}
                </AdvancedSettings>}
              </ConfigTabs>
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
          {!pending && <OverviewNotice unavailable={unavailable} retryOverview={retryOverview}/>}
        </ScrollPanel>
        <SheetFooter>
          <Button type="button" variant="ghost" disabled={!!pending} onClick={preview ? back : close}>
            {preview ? '返回修改' : unchanged ? '关闭' : '取消'}
          </Button>
          {!preview && invalidSection && invalidSection!==section && <Button type="button" variant="link"
            className="notice" onClick={()=>setSection(invalidSection)}>
            请修正{settingsSections.find(item=>item.section===invalidSection)?.title}
          </Button>}
          {preview ? <Button key="confirm" type="button" disabled={!review.confirmable} onClick={()=>void apply('publish')}>
            {!pending && <ArrowUpRight />}{pending ? '提交中…' : '确认发布'}
          </Button> : <Button key="preview" type="submit" disabled={!canReview}>{pending==='publish'?'保存中…':nameOnly?'保存修改':'预览变更'}</Button>}
        </SheetFooter>
      </form>
      {guard}
      </SheetContent>
    </Sheet>
  )
}
