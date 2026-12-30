import {useId, useState} from 'react'
import {ArrowDown, ArrowUp, X} from 'lucide-react'
import type {NetworkNode} from '@/api'
import {setAdvanced, type Policy} from '@/policy'
import {PolicyTarget, type PolicyEditorProps} from './route-assignment'
import {exitOrder} from '@/lib/route-selection'
import {
  Button, Combobox, ComboboxContent, ComboboxEmpty, ComboboxInput, ComboboxItem, ComboboxList,
  ComboboxTrigger, ComboboxValue, Field, FieldDescription, FieldError, FieldLabel, HelpLabel,
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue, ScrollArea, Switch,
} from '@/components/ui'
import {Publish} from '@/components/publish'
import {nodeChoices, nodeLabel} from '@/components/resource-fields'
import {available, summary} from './exit-order'
import {providerImpact, CleanupChoice} from './exit-impact'

const consumerLabels = {inherit:'继承网络默认',selected:'指定出口',none:'不使用'}
type ConsumerMode = keyof typeof consumerLabels

function exitPreferences(policy:Policy,node?:NetworkNode) {
  const current=exitOrder(policy,node)
  const inherit=node && policy.overrides[node.id]?.advanced?.exit_nodes===undefined
  const initialMode:ConsumerMode=inherit?'inherit':current.length?'selected':'none'
  return {current,initialMode}
}

export function ExitPolicyEditor({scope,node,onTarget,onClose}:PolicyEditorProps) {
  const {policy,network} = scope
  const id = useId()
  const defaults = exitOrder(policy)
  const {current,initialMode}=exitPreferences(policy,node)
  const [mode,setMode] = useState<ConsumerMode>(initialMode)
  const [order,setOrder] = useState(current)
  const choices = (Object.keys(consumerLabels) as ConsumerMode[]).filter(k=>node || k!=='inherit')
    .map(value=>({value,label:consumerLabels[value]}))
  const names = new Map(network.nodes.map(n=>[n.ip,n]))
  const defaultOn=!!policy.defaults.advanced?.enable_exit_node
  const [provide,setProvide]=useState(defaultOn)
  const [cleanup,setCleanup]=useState(false)
  function selectTarget(target?:NetworkNode) {
    const values=exitPreferences(policy,target)
    onTarget(target?.id??'defaults')
    setMode(values.initialMode)
    setOrder(values.current)
    setProvide(defaultOn)
    setCleanup(false)
  }
  const providerChanged=!node && provide!==defaultOn
  const base=providerChanged ? setAdvanced(policy,undefined,{enable_exit_node:provide}) : policy
  const candidates = network.nodes.filter(n=>available(base,n) && n.id!==node?.id && !order.includes(n.ip))
  const choicesByIp = nodeChoices(candidates,undefined)
  const patch = mode==='inherit' ? undefined : mode==='none' ? [] : order
  const orderChanged=mode!==initialMode || (mode==='selected' && JSON.stringify(order)!==JSON.stringify(current))
  const proposal=orderChanged ? setAdvanced(base,node?.id,{exit_nodes:patch}) : base
  const {draft,detail}=providerChanged ? providerImpact(scope,proposal,cleanup) : {draft:proposal,detail:null}
  const next = exitOrder(draft,node)
  const bad = next.filter(ip=>{const target = names.get(ip); return !target || !available(draft,target)})
  const error = mode!=='selected' ? '' : !order.length ? '请选择至少一个出口，或改为「不使用」。' :
    order.some(ip=>!names.has(ip)) ? '存在已移除的出口节点，请先从列表中删除。' :
    order.length>128 ? '最多指定 128 个出口。' : ''
  function move(index:number,delta:number) {
    const reordered = [...order]
    const [entry] = reordered.splice(index,1)
    reordered.splice(index+delta,0,entry)
    setOrder(reordered)
  }
  const before = (initialMode==='inherit'?'继承 · ':'')+summary(current,names)
  const after = (mode==='inherit'?'继承 · ':'')+summary(next,names)
  const warning = bad.length>0 && <p className="notice">以下出口当前不可用，流量可能中断。{summary(bad,names)}</p>
  const changed=providerChanged || orderChanged
  const disabled=!changed || !!error
  return <Publish scope={scope} title="出口网关 · 策略设置" subject={node?nodeLabel(node):'网络默认'} description=""
    facts={[
      ['默认提供出口',providerChanged?(provide?'允许':'不允许'):undefined,defaultOn?'允许':'不允许'],
      ['当前出口',before],['变更后',after],
    ]}
    draft={draft} onClose={onClose} disabled={disabled} stop={providerChanged && !provide}
    confirmLabel="确认发布" reviewDetails={<>{detail}{warning}</>}>
    <PolicyTarget scope={scope} node={node} exit dirty={changed} change={selectTarget}/>
    {!node && <Field>
      <div className="split-line">
        <HelpLabel htmlFor={id+'-provide'} label="默认允许节点提供出口" descriptionId={id+'-provide-help'}
          help="适用于新节点和继承此设置的节点。单独配置的网关保持原设置。"/>
        <Switch id={id+'-provide'} aria-label="默认允许节点提供出口" aria-describedby={id+'-provide-help'}
          checked={provide} onCheckedChange={value=>{setProvide(value);setCleanup(false)}}/>
      </div>
      {detail && <>{detail}<CleanupChoice checked={cleanup} change={setCleanup}/></>}
    </Field>}
    <Field>
      <HelpLabel htmlFor={id} label="使用策略" descriptionId={id+'-scope'}
        help={(node?'':'新节点和继承默认值的节点按此顺序尝试出口。')+'自动排除节点自身。仅处理已进入 EasyTier 且未匹配路由的流量。接管系统流量还需配置接收网段或主机路由。'}/>
      <Select items={choices} value={mode} onValueChange={v=>{if(v) setMode(v)}}>
        <SelectTrigger id={id} aria-label="使用策略" aria-describedby={id+'-scope'+(node?' '+id+'-help':'')}><SelectValue/></SelectTrigger>
        <SelectContent>{choices.map(c=><SelectItem key={c.value} value={c.value}>{c.label}</SelectItem>)}</SelectContent>
      </Select>
      {node && <FieldDescription id={id+'-help'}>网络默认 · {summary(defaults,names)}</FieldDescription>}
    </Field>
    {mode==='selected' && <>
      <Field data-invalid={!!error}>
        <FieldLabel htmlFor={id+'-add'}>添加出口节点</FieldLabel>
        <Combobox {...choicesByIp} disabled={!candidates.length} onValueChange={n=>{
          if(n && !order.includes(n.ip)) setOrder([...order,n.ip])
        }}>
          <ComboboxTrigger id={id+'-add'} render={<Button variant="outline" type="button"/>} aria-label="添加出口节点"
            aria-describedby={error?id+'-error':undefined}>
            <ComboboxValue placeholder={candidates.length?'请选择出口节点':'没有可添加的出口'}/>
          </ComboboxTrigger>
          <ComboboxContent>
            <ComboboxInput showTrigger={false} aria-label="搜索出口节点" placeholder="搜索名称或虚拟 IP"/>
            <ComboboxEmpty>没有匹配的出口节点</ComboboxEmpty>
            <ComboboxList>{(n:NetworkNode)=><ComboboxItem key={n.id} value={n}>
              {nodeLabel(n)}{n.online?'':' · 离线'}
            </ComboboxItem>}</ComboboxList>
          </ComboboxContent>
        </Combobox>
        {error && <FieldError id={id+'-error'}>{error}</FieldError>}
      </Field>
      {!!order.length && <ScrollArea className="route-selection"><ol>
        {order.map((ip,index)=>{
          const gateway = names.get(ip)
          const label = gateway?.name ?? ip
          return <li key={ip} className="route-exit-row">
            <div className="min-w-0 wrap-anywhere"><strong>{label}</strong>
              <small className="micro mono">{index?'备用 '+index:'首选'} · {ip}</small></div>
            <div className="entity-actions">
              <Button type="button" variant="ghost" size="icon" disabled={!index}
                aria-label={'上移 '+label} onClick={()=>move(index,-1)}><ArrowUp/></Button>
              <Button type="button" variant="ghost" size="icon" disabled={index===order.length-1}
                aria-label={'下移 '+label} onClick={()=>move(index,1)}><ArrowDown/></Button>
              <Button type="button" variant="destructive" size="icon"
                aria-label={'移除 '+label} onClick={()=>setOrder(order.filter(v=>v!==ip))}><X/></Button>
            </div>
          </li>
        })}
      </ol></ScrollArea>}
    </>}
    {warning}
  </Publish>
}
