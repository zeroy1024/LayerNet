import {useEffect, useId, useRef, useState, type FormEvent, type RefObject} from 'react'
import {addressNumber} from '@/lib/network-fields'
import {transport, virtualEntrance, type AddressLookup as Lookup} from '@/lib/firewall'
import {preventRepeat} from '@/hooks/use-review-step'
import {CircleAlert, ListChecks} from 'lucide-react'
import {useSubmission} from '@/hooks/use-submission'
import {policyApi, type Action, type AddressObject, type Decision, type TestFlow} from '@/policy'
import type {Scope} from '@/components/policy-scope'
import {useOverlay} from '@/hooks/use-overlay'
import {PortField} from '@/components/resource-fields'
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter, ScrollPanel, HelpTip,
  Alert, AlertDescription, Button, Field, FieldLabel, FieldDescription, FieldError, FieldSet, Input,
  Select, SelectTrigger, SelectValue, SelectContent, SelectItem,
} from '@/components/ui'
import {describe, formatRefList} from './rule-presentation'

const flowProtocols = {tcp: 'TCP', udp: 'UDP', icmp: 'ICMP'}
function HostAddressField({label, example, text, change, lookup}: {
  label: string; example: string; text: string; change: (value: string) => void; lookup: Lookup
}) {
  const id = useId()
  const value = text.trim()
  const error = !text ? '' : (addressNumber(value) === undefined ? '检查需要一个具体的 IPv4 地址。' : '')
  const hint = error || !text ? '' : lookup(value)
  return <Field data-invalid={!!error}>
    <FieldLabel htmlFor={id}>{label}</FieldLabel>
    <Input id={id} required autoCapitalize="none" spellCheck={false}
      placeholder={'例如 '+example}
      value={text} onChange={e => change(e.target.value)} aria-invalid={!!error}
      aria-describedby={(error || hint) ? id + '-note' : undefined}/>
    {error ? <FieldError id={id + '-note'}>{error}</FieldError> :
      hint && <FieldDescription id={id + '-note'} className="wrap-anywhere">{hint}</FieldDescription>}
  </Field>
}

const emptyFlow: TestFlow = {source: '', destination: '', protocol: 'tcp', source_port: 0, port: 443}

function serviceEntrance({network,policy,focus}:Scope) {
  if (!focus) return
  const service=policy.services.find(s=>s.enabled && s.id===focus)
  if (!service) return
  const node=network.nodes.find(n=>n.id===service.node_id)
  const fields=virtualEntrance(policy,service,node?.ip)
  if (fields) return {name:service.name,nodeId:service.node_id,fields}
}

export type CheckSession={resume?:{flow:TestFlow;origin:ReturnType<typeof serviceEntrance>}}

export function FlowTester({scope,lookup,objects,create,manual,dismiss,draft,session,trigger}: {
  manual:()=>void; dismiss:(id?:string)=>void; draft:boolean; session:CheckSession
  trigger:RefObject<HTMLButtonElement|null>
  scope:Scope; lookup:Lookup; objects:AddressObject[]
  create:(session:CheckSession,flow:TestFlow,before:string|null,action?:Action)=>void
}) {
  const linked=serviceEntrance(scope)
  const [origin,setOrigin]=useState(session.resume?session.resume.origin:linked)
  const [flow,setFlow]=useState<TestFlow>(()=>session.resume?.flow??{...emptyFlow,...origin?.fields})
  const sameEndpoint=(value:Pick<TestFlow,'protocol'|'destination'|'port'>)=>linked &&
    value.destination===linked.fields.destination && value.port===linked.fields.port && value.protocol===linked.fields.protocol
  const changed=scope.focus && (!origin || origin.nodeId!==linked?.nodeId || !sameEndpoint(origin.fields))
  const [result, setResult] = useState<Decision>()
  const {pending,error,setError,begin,release,fail}=useSubmission<'check'>()
  const formId=useId()
  const feedback=useRef<HTMLDivElement>(null)
  // Let the dialog finish closing before focusing a row or mounting an editor.
  // A revision change during that transition invalidates the match.
  const next=useRef<{revision:number;run:()=>void}|undefined>(undefined)
  const {rootProps,close}=useOverlay(()=>{
    const task=next.current
    if(task && !scope.unavailable && task.revision===scope.network.revision)task.run()
    else dismiss()
  })
  function leave(run:()=>void) {
    next.current={revision:scope.network.revision,run}
    close()
  }
  function add(input:TestFlow,before:string|null,action?:Action) {
    if(!draft && current)leave(()=>create({resume:{flow,origin}},input,before,action))
  }
  useEffect(()=>{
    if(result || error)feedback.current?.scrollIntoView({block:'nearest'})
  },[result,error])
  const invalid = [flow.source, flow.destination].some(value => !!value && addressNumber(value.trim()) === undefined)
  const match = scope.policy.firewall.rules.find(r => r.id === result?.rule_id)
  const current = result?.revision === scope.network.revision && !scope.unavailable && (!result.rule_id || !!match)
  const update = (patch: Partial<TestFlow>) => {
    setResult(undefined)
    setError('')
    setFlow({...flow, ...patch})
  }
  async function run(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (invalid || changed || scope.unavailable || !begin('check')) return
    setResult(undefined)
    try {
      const decision = await policyApi.check(scope.network, {...flow, source: flow.source.trim(), destination: flow.destination.trim()})
      setResult(decision)
      release()
    } catch (e) { fail(e) }
  }
  return <Dialog {...rootProps}>
    <DialogContent className="flow-test" finalFocus={trigger}>
      <DialogHeader>
        <div className="help-caption">
          <DialogTitle>访问检查</DialogTitle>
          <HelpTip label="访问检查" descriptionId="flow-help">
            {'按已发布规则的顺序推演新连接，不向目标发包。'+(flow.protocol==='icmp'?'':'源端口填写发起连接时使用的端口。')}
          </HelpTip>
        </div>
        <DialogDescription>已发布 v{scope.network.revision} · 默认{describe(scope.policy.firewall.default_action)}</DialogDescription>
      </DialogHeader>
      <ScrollPanel className="body-fields">
        {draft && <p role="status" className="notice">仅检查已发布规则，不包含待发布调整。发布或撤销调整后可添加规则。</p>}
        {scope.focus && <div className="related-scope">
          <span role="status">{!linked?'所选服务已移除、停用或没有虚拟网入口。':changed?'服务入口已变更，请重新载入。':
            sameEndpoint(flow)?'虚拟网入口 · '+linked.name:'已修改检查目标，当前值与服务入口不同。'}</span>
          {linked && (changed || !sameEndpoint(flow)) &&
            <Button variant="link" disabled={pending} onClick={()=>{setOrigin(linked);update(linked.fields)}}>载入服务入口</Button>}
          <Button variant="link" disabled={pending} onClick={manual}>手动检查</Button>
        </div>}
        {!changed && <form id={formId} autoComplete="off" onSubmit={run} onKeyDown={preventRepeat} aria-busy={pending}
          aria-describedby={error && !scope.unavailable ? 'flow-error' : undefined}>
          <div className="flow-fields">
            <FieldSet className="note-stack" disabled={pending || !!scope.unavailable} aria-describedby="flow-help">
              <Field><FieldLabel htmlFor="flow-protocol">协议</FieldLabel>
                <Select items={flowProtocols} value={flow.protocol} disabled={pending || !!scope.unavailable}
                  onValueChange={protocol => {
                    if (protocol) update({protocol, source_port: protocol === 'icmp' ? 0 : flow.source_port, port: protocol === 'icmp' ? 0 : flow.port || 443})
                  }}>
                  <SelectTrigger id="flow-protocol"><SelectValue/></SelectTrigger>
                  <SelectContent>{Object.entries(flowProtocols).map(([id, name]) =>
                    <SelectItem value={id} key={id}>{name}</SelectItem>)}</SelectContent>
                </Select>
              </Field>
              <div className="acl-endpoint">
                <HostAddressField label="源 IP" example="10.42.0.2" text={flow.source} change={source => update({source})} lookup={lookup}/>
                {flow.protocol !== 'icmp' && <PortField label="源端口" value={flow.source_port}
                  change={source_port => update({source_port})}/>}
              </div>
              <div className="acl-endpoint">
                <HostAddressField label="目标 IP" example="10.42.0.3" text={flow.destination} change={destination => update({destination})} lookup={lookup}/>
                {flow.protocol !== 'icmp' && <PortField label="目标端口" value={flow.port} change={port => update({port})}/>}
              </div>
            </FieldSet>
            <div ref={feedback} hidden={!scope.unavailable && !error && !result}>
              {scope.unavailable ? (scope.retryPolicy ? <Alert variant="destructive"><CircleAlert/><AlertDescription>{scope.unavailable}
                <Button variant="link" type="button" disabled={pending} onClick={scope.retryPolicy}>重试</Button>
              </AlertDescription></Alert> : <p className="muted" role="status">{scope.unavailable}</p>) :
                error ? <Alert id="flow-error" variant="destructive"><CircleAlert/><AlertDescription>{error}</AlertDescription></Alert> :
                result && !current && <p className="notice" role="status">网络配置已更新，请重新检查。</p>}
              {result && current && !pending && <div role="status" className="notice-row">
                <div className="split-line">
                  <strong className={result.action === 'allow' ? 'green' : 'red'}>{result.forwarding && '所填地址的 ET 规则 · '}{describe(result.action)}</strong>
                  <span>{match ? '命中第 ' + (scope.policy.firewall.rules.indexOf(match) + 1) + ' 条 · ' + match.name : result.reason}</span>
                </div>
                {match && <p className="hint wrap-anywhere">{formatRefList(match.sources, objects)} → {formatRefList(match.destinations, objects)} · {transport(match)}</p>}
                {result.forwarding?.map(({service_id, matched, entry}) => {
                  const service = scope.policy.services.find(s => s.id === service_id)
                  if (!service) return null
                  const rule = scope.policy.firewall.rules.find(r => r.id === entry?.rule_id)
                  return <div key={service_id} className="notice-row wrap-anywhere">
                    <strong>{service.name} · {service.bind_ip}:{service.bind_port} → {service.target_ip}:{service.target_port}</strong>
                    {matched === 'target' && <p>目标规则不会自动限制转发入口。</p>}
                    {entry ? <>
                      <p>虚拟网入口 {entry.ip}:{service.bind_port} · <strong>{describe(entry.action)}</strong> · {rule?.name ?? '默认策略'}</p>
                      {entry.action === 'allow' && !draft && <Button variant="link" type="button"
                        onClick={() => add({...flow, destination: entry.ip, port: service.bind_port, source_port: 0}, entry.rule_id, 'deny')}>
                        为该源 IP 添加入口拒绝规则
                      </Button>}
                    </> : service.bind_ip === '0.0.0.0' && <p>无法确定固定虚拟网入口，未推演入口规则。</p>}
                    {(!entry || service.bind_ip === '0.0.0.0') && <p>宿主机接口不受 ET 入站规则保护，请在宿主机限制来源。</p>}
                    <p className="hint">转发节点到后端的连接需单独核对，宿主机直连流量不经过 ET 防火墙。</p>
                  </div>
                })}
                {(match || !draft) && <div className="flex flex-wrap gap-2">
                  {match && <Button type="button" variant="link" onClick={()=>leave(()=>dismiss(match.id))}>查看命中规则</Button>}
                  {!draft && <Button variant="link" type="button" onClick={()=>add(flow,result.rule_id)}>从检查结果添加规则</Button>}
                </div>}
              </div>}
            </div>
          </div>
        </form>}
      </ScrollPanel>
      {!changed && <DialogFooter>
        <Button variant="ghost" type="button" disabled={pending} onClick={()=>update({...emptyFlow,...origin?.fields})}>重置</Button>
        <Button type="submit" form={formId} disabled={invalid || pending || !!scope.unavailable}>
          <ListChecks/>{pending?'正在检查…':'检查匹配'}
        </Button>
      </DialogFooter>}
    </DialogContent>
  </Dialog>
}
