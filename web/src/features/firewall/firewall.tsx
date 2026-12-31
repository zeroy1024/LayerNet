import {ReviewChanges} from '@/components/review'
import {DraftGuard} from '@/components/draft-guard'
import {useRef, useState} from 'react'
import {addressLookup, transport} from '@/lib/firewall'
import {newResourceId} from '@/lib/policy/resources'
import {Circle, ListChecks, Plus, RotateCcw, Search} from 'lucide-react'
import type {Action, Rule, TestFlow} from '@/policy'
import type {Scope} from '@/components/policy-scope'
import {Header} from '@/components/feature-header'
import {Publish, type Change} from '@/components/publish'
import {FirewallObjects} from './firewall-objects'
import {
  Button, Label, Select, SelectTrigger, SelectValue, SelectContent, SelectItem, Combobox,
  ComboboxInput, ComboboxContent, ComboboxEmpty, ComboboxList, ComboboxItem, ComboboxTrigger,
} from '@/components/ui'
import '@/components/resources.css'
import {describe, formatRefList, actions, ruleFacts} from './rule-presentation'
import {editRule, saveRules, type RuleInput} from './rule-draft'
import {RuleEditor} from './rule-editor'
import {FlowTester,type CheckSession} from './flow-tester'
import {useRuleOrder} from './use-rule-order'
import {RuleTable} from './rule-table'

function RuleChanges({before,after}:{before:Rule[];after:Rule[]}) {
  const original=new Map(before.map((rule,index)=>[rule.id,{index,enabled:rule.enabled}]))
  const changes=after.flatMap((rule,index)=>{
    const old=original.get(rule.id)
    if (!old) return []
    const updates=[]
    if (old.index!==index) updates.push('第 '+(old.index+1)+' 条 → 第 '+(index+1)+' 条')
    if (old.enabled!==rule.enabled) updates.push(rule.enabled?'停用 → 启用':'启用 → 停用')
    return updates.length ? [rule.name+' · '+updates.join(' · ')] : []
  })
  return <ReviewChanges changes={changes}/>
}

export function Firewall({scope, section, openSection, closeCheck}: {
  closeCheck:(focus?:string)=>void; scope: Scope; section: string; openSection: (section: string) => void
}) {
  const {policy} = scope
  const {rules, default_action} = policy.firewall
  const objects = policy.firewall.objects ?? []
  const lookup = addressLookup(scope.network, policy)
  const order=useRuleOrder(scope)
  const {draft,discard,staleDraft,activeRules,locked,editingDisabled,draftSummary}=order
  const [action,setAction]=useState<Change>()
  const [editor,setEditor]=useState<{initial:RuleInput;before:string|null}>()
  const linked=section==='check'
  const [check,setCheck]=useState<CheckSession|undefined>(()=>linked?{}:undefined)
  const [marked,setMarked]=useState<string>()
  const checkButton=useRef<HTMLButtonElement>(null)
  function dismissCheck(id?:string) {
    setCheck(undefined)
    if(linked) { closeCheck(id); return }
    if(!id)return
    setMarked(id)
    const target=document.getElementById('rule-'+id)
    target?.scrollIntoView({block:'center'})
    target?.focus({preventScroll:true})
  }
  const destination = useRef<HTMLElement | null>(null)

  if (section === 'objects') {
    return <FirewallObjects scope={scope} openSection={openSection}/>
  }

  function newRule(flow?: TestFlow, before: string | null = null, action: Action = 'allow') {
    if (editingDisabled) return
    setEditor({before,initial:{
      id: newResourceId(), enabled: true, name: '', action,
      sourceObjects: [], sourceText: flow?.source.trim() ?? '',
      destObjects: [], destText: flow?.destination.trim() ?? '',
      protocols: [flow?.protocol ?? 'tcp'],
      source_ports: flow?.source_port ? String(flow.source_port) : '',
      ports: flow?.port ? String(flow.port) : '',
    }})
  }
  function removeRule(r: Rule) {
    if (editingDisabled) return
    setAction({
      title: '删除规则',
      subject:r.name, facts:ruleFacts(r,objects,activeRules.indexOf(r)+1),
      description:'删除后此规则将不再参与匹配。',
      danger: true,
      draft: saveRules(policy,rules.filter(x => x.id !== r.id)),
    })
  }
  function publishDraft() {
    if (!draft || locked) return
    setAction({
      batch: true,
      title: '发布规则调整',
      description:'新连接按顺序匹配，首条命中即生效。',
      draft: saveRules(policy,draft.rules),
    })
  }

  return <>
    <Header title="访问规则" count={activeRules.length}
      note={'已启用 ' + rules.filter(r=>r.enabled).length + (order.published?' · 调整后 '+activeRules.filter(r=>r.enabled).length:'')}
      help="新连接按顺序匹配，首条命中即生效。未命中时使用默认策略。启停与排序先暂存，预览并发布后生效。">
      {activeRules.length > 6 && <Combobox<Rule> items={activeRules} value={null} autoHighlight
        itemToStringLabel={r => r.name} itemToStringValue={r => r.id}
        filter={(r, q) => [r.name, describe(r.action), transport(r),
          formatRefList(r.sources, objects), formatRefList(r.destinations, objects),
          ...[...r.sources, ...r.destinations].map(value => value === '*' ? '任意' : value + ' ' + lookup(value)),
        ].join(' ').toLowerCase().includes(q.trim().toLowerCase())}
        onOpenChange={open => { if (open) destination.current = null }}
        onValueChange={r => { if (r) destination.current = document.getElementById('rule-' + r.id) }}>
        <ComboboxTrigger render={<Button variant="outline" className="rule-locate"/>}><Search/>定位规则</ComboboxTrigger>
        <ComboboxContent className="rule-options" finalFocus={() => {
          const button = destination.current
          if (!button?.isConnected) return true
          button.scrollIntoView({block: 'center'})
          return button
        }}>
          <ComboboxInput showTrigger={false} aria-label="搜索规则" placeholder="搜索规则、地址、协议或端口"/>
          <ComboboxEmpty>未找到匹配规则</ComboboxEmpty>
          <ComboboxList>{(r: Rule) => <ComboboxItem key={r.id} value={r}>
            <span className="min-w-0 wrap-anywhere">{activeRules.indexOf(r) + 1}. {r.name}
              <small className="micro">{r.enabled ? describe(r.action) : '停用'} · {transport(r)}</small></span>
          </ComboboxItem>}</ComboboxList>
        </ComboboxContent>
      </Combobox>}
      <div className="flex items-center gap-2">
        <Label className="shrink-0" htmlFor="default-action">默认策略</Label>
        <Select<Action> items={actions} value={default_action} disabled={editingDisabled} onValueChange={next => {
          if (!editingDisabled && next && next !== default_action) setAction({
            title: '修改默认策略',
            description:'影响未匹配规则的节点入站与子网转发流量，请检查管理所需的访问规则。',
            facts:[['默认策略',describe(next),describe(default_action)]],
            draft: {...policy, firewall: {...policy.firewall, rules, default_action: next}},
          })
        }}>
          <SelectTrigger id="default-action"><SelectValue/></SelectTrigger>
          <SelectContent>{Object.entries(actions).map(([id, name]) =>
            <SelectItem key={id} value={id}>{name}</SelectItem>)}</SelectContent>
        </Select>
      </div>
      <Button variant="outline" ref={checkButton} aria-haspopup="dialog" onClick={()=>setCheck({})}>
        <ListChecks/>访问检查
      </Button>
      <Button variant="default" disabled={editingDisabled} onClick={() => newRule()}><Plus/>添加规则</Button>
    </Header>
    <RuleTable scope={{...scope,focus:linked?undefined:marked??scope.focus}} lookup={lookup} order={order} removeRule={removeRule}
      startEdit={(rule,before)=>setEditor({initial:editRule(rule),before})}/>
    {draft && !staleDraft && <DraftGuard reset={discard}/>}
    {draft && <div className="draft-bar floating-bar" role="status">
      <span className="floating-bar-status">
        <Circle aria-hidden className={'dot ' + (staleDraft ? 'red' : 'blue')}/>
        <span className="min-w-0">
          {staleDraft
            ? '规则已在其他处更新至 v' + scope.network.revision + '，请撤销本地调整后重新排序或启停。'
            : <>待发布 · <strong>{draftSummary}</strong>。发布或撤销后可编辑规则和默认策略。</>}
        </span>
      </span>
      <div className="flex flex-wrap items-center gap-2 shrink-0">
        <Button type="button" variant="ghost" onClick={discard}><RotateCcw/>撤销调整</Button>
        <Button type="button" disabled={locked} onClick={publishDraft}>预览并发布</Button>
      </div>
    </div>}
    {check && !editor && <FlowTester scope={{...scope,focus:linked?scope.focus:undefined}} lookup={lookup}
      session={check} objects={objects} draft={!!draft} trigger={checkButton}
      manual={()=>openSection('check')} dismiss={dismissCheck}
      create={(session,flow,before,action)=>{
        setCheck(session)
        newRule(flow,before,action)
      }}/>}
    {action && <Publish scope={scope} {...action} disabled={locked}
      reviewDetails={action.batch && <RuleChanges before={rules} after={action.draft.firewall.rules}/>}
      onPublished={discard} onClose={() => setAction(undefined)}/>}
    {editor && <RuleEditor key={editor.initial.id} scope={scope} activeRules={activeRules}
      objects={objects} lookup={lookup} initial={editor.initial} position={editor.before}
      editingDisabled={editingDisabled} onClose={()=>setEditor(undefined)}/>}
  </>
}
