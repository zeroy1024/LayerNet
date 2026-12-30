import {useId, useRef, useState} from 'react'
import {allowsPorts, PROTOCOL_LABELS, protocolLabel, type AddressLookup as Lookup} from '@/lib/firewall'
import {X} from 'lucide-react'
import type {Action, AddressObject, Protocol, Rule} from '@/policy'
import type {Scope} from '@/components/policy-scope'
import {Publish} from '@/components/publish'
import {
  Badge, Button, Checkbox, Field, FieldLabel, FieldError, HelpLabel, Input, Label, Select,
  SelectTrigger, SelectValue, SelectContent, SelectItem, Combobox, ComboboxInput, ComboboxContent,
  ComboboxEmpty, ComboboxList, ComboboxItem, ComboboxTrigger, ComboboxValue,
} from '@/components/ui'
import {actions, ruleFacts} from './rule-presentation'
import {ruleDraft, saveRules, type RuleInput} from './rule-draft'
import {RuleEndpointField, RulePorts} from './rule-fields'

export function RuleEditor({scope,activeRules,objects,lookup,initial,position,editingDisabled,onClose}:{
  scope:Scope; activeRules:Rule[]; objects:AddressObject[]; lookup:Lookup
  initial:RuleInput; position:string|null; editingDisabled:boolean; onClose:()=>void
}){
  const {policy}=scope
  const [editor,setEditor]=useState(initial)
  const [before,setBefore]=useState(position)
  const protocolTrigger = useRef<HTMLButtonElement>(null)
  const protocolHelpId = useId()
  function updateProtocols(next: Protocol[]) {
    if (!next.length) return
    const addedAny = next.includes('any') && !editor.protocols.includes('any')
    const protocols: Protocol[] = addedAny ? ['any'] : next.filter(p => p !== 'any')
    setEditor({
      ...editor,
      protocols,
      ...(allowsPorts(protocols) ? {} : {source_ports: '', ports: ''}),
    })
  }
  const {
    candidate,showPorts,protoError,sourcePortError,portError,invalid,others,
    positions,original,proposed,proposedIndex,renameOnly,shadow,uncovered,
  }=ruleDraft(scope.network,policy,activeRules,objects,editor,before)
  return <Publish scope={scope}
    direct={renameOnly || (!candidate.enabled && !original?.enabled)}
    title={original ? '编辑规则' : '添加规则'}
    description="" subject={candidate.name} facts={ruleFacts(candidate,objects,proposedIndex+1,original)}
    disabled={editingDisabled || proposedIndex < 0 || invalid}
    onClose={onClose} draft={saveRules(policy,proposed)}>
    <Field><FieldLabel><span>规则名称</span>
      <Input value={editor.name} required pattern=".*\S.*" maxLength={48} placeholder="例如 允许访问内网服务"
        onChange={e => setEditor({...editor, name: e.target.value})}/></FieldLabel></Field>
    {!!others.length && <Field>
      <FieldLabel htmlFor="rule-position">匹配顺序</FieldLabel>
      <Combobox<string> items={[...positions.keys()]} value={before ?? 'last'} autoHighlight
        itemToStringLabel={id => positions.get(id) ?? '位置已变更'}
        onValueChange={id => { if (id) setBefore(id === 'last' ? null : id) }}>
        <ComboboxTrigger id="rule-position" render={<Button variant="outline"/>}>
          <span className="min-w-0 truncate"><ComboboxValue/></span>
        </ComboboxTrigger>
        <ComboboxContent>
          <ComboboxInput showTrigger={false} aria-label="查找匹配位置" placeholder="搜索序号或规则名"/>
          <ComboboxEmpty>未找到匹配位置</ComboboxEmpty>
          <ComboboxList>{(id: string) => <ComboboxItem key={id} value={id}>
            {positions.get(id)}
          </ComboboxItem>}</ComboboxList>
        </ComboboxContent>
      </Combobox>
    </Field>}
    <div className="acl-endpoint">
      <Field data-invalid={!!protoError}>
        <HelpLabel htmlFor="rule-protocol" label="协议" descriptionId={protocolHelpId}
          help="可多选，匹配其中任一协议即可。「任意」与其他协议互斥。选中「任意」或 ICMP 会清空源端口和目标端口。"/>
        <Select<Protocol, true> multiple items={PROTOCOL_LABELS} value={editor.protocols} onValueChange={updateProtocols}>
          <div className="tag-select acl-protocols">
            <SelectTrigger ref={protocolTrigger} id="rule-protocol" aria-invalid={!!protoError}
              aria-describedby={protoError ? protocolHelpId + ' rule-protocol-error' : protocolHelpId}>
              <SelectValue className="sr-only">{protocolLabel(editor.protocols)}</SelectValue>
            </SelectTrigger>
            <div className="tag-select-values acl-protocol-tags">
              {candidate.protocols.map(protocol => <Badge key={protocol} variant="outline">
                <span aria-hidden>{PROTOCOL_LABELS[protocol]}</span>
                {candidate.protocols.length > 1 && <Button type="button" variant="ghost" size="icon-xs"
                  aria-label={'移除协议 ' + PROTOCOL_LABELS[protocol]} onClick={() => {
                    updateProtocols(editor.protocols.filter(p => p !== protocol))
                    protocolTrigger.current?.focus({preventScroll: true})
                  }}><X/></Button>}
              </Badge>)}
            </div>
          </div>
          <SelectContent>
            {Object.entries(PROTOCOL_LABELS).map(([value, label]) =>
              <SelectItem key={value} value={value}>{label}</SelectItem>)}
          </SelectContent>
        </Select>
        {protoError && <FieldError id="rule-protocol-error">{protoError}</FieldError>}
      </Field>
      <Field><FieldLabel htmlFor="rule-action">动作</FieldLabel>
        <Select<Action> items={actions} value={editor.action} onValueChange={action => { if (action) setEditor({...editor, action}) }}>
          <SelectTrigger id="rule-action"><SelectValue/></SelectTrigger>
          <SelectContent>{Object.entries(actions).map(([id, name]) =>
            <SelectItem value={id} key={id}>{name}</SelectItem>)}</SelectContent>
        </Select>
      </Field>
    </div>
    <div className="acl-endpoint">
      <RuleEndpointField label="源地址" objectIds={editor.sourceObjects} text={editor.sourceText}
        objects={objects} lookup={lookup}
        changeObjects={sourceObjects => setEditor({...editor, sourceObjects})}
        changeText={sourceText => setEditor({...editor, sourceText})}/>
      {showPorts && <RulePorts label="源端口" value={editor.source_ports ?? ''} error={sourcePortError}
        change={source_ports => setEditor({...editor, source_ports})}/>}
    </div>
    <div className="acl-endpoint">
      <RuleEndpointField label="目标地址" objectIds={editor.destObjects} text={editor.destText}
        objects={objects} lookup={lookup}
        changeObjects={destObjects => setEditor({...editor, destObjects})}
        changeText={destText => setEditor({...editor, destText})}/>
      {showPorts && <RulePorts label="目标端口" value={editor.ports} error={portError}
        change={ports => setEditor({...editor, ports})}/>}
    </div>
    <Label><Checkbox checked={editor.enabled} onCheckedChange={enabled => setEditor({...editor, enabled})}/>启用</Label>
    {uncovered.length > 0 && <p className="notice wrap-anywhere" role="status">
      这条拒绝规则匹配了 {uncovered.length} 个转发目标。请另行核对入口限制
      （{uncovered.slice(0, 3).map(s => s.name + ' · ' + s.bind_ip + ':' + s.bind_port).join('、')}{uncovered.length > 3 ? ' 等' : ''}）。
    </p>}
    {shadow ? <p className="notice">第 {proposed.indexOf(shadow) + 1} 条规则「{shadow.name}」会优先匹配此范围。</p> : null}
  </Publish>
}
