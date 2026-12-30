import {TableAction} from '@/components/table-action'
import {useId, useState} from 'react'
import {Plus, RotateCcw, Settings2} from 'lucide-react'
import type {NetworkNode} from '@/api'
import {effectiveSettings, setAdvanced, type Advanced, type Policy} from '@/policy'
import {forwardingPatch, forwardingSource, forwardingValues} from '@/lib/forwarding'
import {
  Button,
  Empty, EmptyHeader, EmptyTitle, Field, HelpLabel,
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from '@/components/ui'
import type {Scope} from '@/components/policy-scope'
import {Header} from '@/components/feature-header'
import {Publish} from '@/components/publish'
import {PortField} from '@/components/resource-fields'
import {State} from '@/components/status'

const pages = {
  socks5: {
    title:'SOCKS5 代理', flag:'启用 SOCKS5 代理', active:'开启', inactive:'关闭', column:'代理状态', detail:'监听地址',
    help:'为本机或其他获准访问此端口的应用提供 SOCKS5 代理。',
  },
}

type Props = {scope:Scope; section:'socks5'}
type Values = ReturnType<typeof forwardingValues>

function effective(policy:Policy, node?:NetworkNode) {
  return node ? effectiveSettings(policy,node.id).advanced : policy.defaults.advanced
}

function summary({enabled,port}:Values) {
  return enabled ? '监听 0.0.0.0:'+port : '关闭'
}

export function ForwardingOptions({scope,section}:Props) {
  const {network,policy} = scope
  const {title,column,detail:heading,active,inactive} = pages[section]
  const [editor,setEditor] = useState<{node?:NetworkNode}>()
  return <>
    <Header title={title} count={network.nodes.length}
      note={'网络默认 · '+summary(forwardingValues(section,policy.defaults.advanced))}>
      <Button onClick={()=>setEditor({})}><Settings2/>编辑网络默认</Button>
    </Header>
    {!network.nodes.length ? <Empty>
      <EmptyHeader><EmptyTitle>尚无节点</EmptyTitle></EmptyHeader>
      <p>可以先设定网络默认值，新节点接入时自动继承。</p>
      <Button variant="secondary" onClick={scope.enroll}><Plus/>接入节点</Button>
    </Empty> : <div className="table-wrap features-table">
      <Table className="policy-list" aria-label={title}>
        <TableHeader><TableRow>{['节点',column,heading,'配置来源','节点同步','操作'].map(name=>
          <TableHead key={name}>{name}</TableHead>)}</TableRow></TableHeader>
        <TableBody>{network.nodes.map(node=>{
          const values = forwardingValues(section,effective(policy,node),node.ip)
          const source = forwardingSource(section,policy.overrides[node.id]?.advanced)
          return <TableRow key={node.id} data-result={scope.focus===node.id || undefined}>
            <TableCell data-kind="title" data-label="节点">
              <strong className="resource-name">{node.name}</strong><small className="micro mono">{node.ip}</small>
            </TableCell>
            <TableCell data-label={column}><span className={values.enabled?'green':'sub'}>{values.enabled?active:inactive}</span></TableCell>
            <TableCell data-label={heading}><span className="policy-object mono">{values.enabled ? '0.0.0.0:'+values.port : '—'}</span></TableCell>
            <TableCell data-label="配置来源"><span className={source==='继承'?'sub':'blue'}>{source}</span></TableCell>
            <TableCell data-label="节点同步"><State node={node}/></TableCell>
            <TableCell data-label="操作" data-kind="actions">
              <TableAction action="edit" target={node.name+' '+title} onClick={()=>setEditor({node})}/>
            </TableCell>
          </TableRow>
        })}</TableBody>
      </Table>
    </div>}
    <p className="notice interaction-hint">启用后会监听所有 IPv4 接口。请先在宿主机限制可访问该端口的来源。</p>
    {editor && <OptionEditor scope={scope} section={section} node={editor.node} onClose={()=>setEditor(undefined)}/>}
  </>
}

function OptionEditor({scope,section,node,onClose}:Props & {node?:NetworkNode; onClose:()=>void}) {
  const {policy} = scope
  const {title,flag,help} = pages[section]
  const id = useId()
  const own = node ? policy.overrides[node.id]?.advanced : policy.defaults.advanced
  const original = forwardingValues(section,own,node?.ip)
  const defaults = forwardingValues(section,policy.defaults.advanced,node?.ip)
  const [enabled,setEnabled] = useState(original.enabled)
  const [port,setPort] = useState(original.port || defaults.port || 1080)
  // For network defaults, treat an unset field returning to its implicit off/empty
  // state as unset so toggling on->off never creates a spurious no-op publish.
  const effectiveEnabled = !node && original.enabled===undefined && enabled===false ? undefined : enabled
  const patch = forwardingPatch(section,effectiveEnabled,undefined,port)
  const draft = setAdvanced(policy,node?.id,patch)
  const next = forwardingValues(section,effective(draft,node),node?.ip)
  const current = forwardingValues(section,effective(policy,node),node?.ip)
  const changed = JSON.stringify(original)!==JSON.stringify(forwardingValues(section,patch,node?.ip))
  const hasExplicitDefault = !node && effectiveEnabled!==undefined
  const choices = [{value:'true',label:'开启'},{value:'false',label:'关闭'}]
  if (node) choices.unshift({value:'inherit',label:'继承 · '+(defaults.enabled?'开启':'关闭')})
  const source = (values?:Advanced)=>node ? '（'+forwardingSource(section,values)+'）' : ''
  const description = next.enabled ? '将监听所有 IPv4 接口，请确认宿主机已限制访问来源。' : ''

  return <Publish scope={scope} title={(node?.name ?? '网络默认')+' · '+title} description={description}
    facts={[['当前配置',summary(current)+source(own)],['变更后',summary(next)+source(patch)]]}
    stop={!!current.enabled && !next.enabled} disabled={!changed} draft={draft} onClose={onClose}>
    {node ? <div className="split-line">
      <p className="hint">网络默认 · {summary(defaults)}</p>
    </div> : hasExplicitDefault && <div className="split-line">
      <Button type="button" variant="link"
        onClick={()=>{setEnabled(undefined)}}><RotateCcw/>恢复系统默认</Button>
    </div>}
    <Field className="setting-line" orientation="horizontal">
      <HelpLabel htmlFor={id} label={flag} descriptionId={id+'-help'}
        help={help+(node?'':'新节点和未独立配置的节点继承此默认值。')}/>
      <Select items={choices} value={String(enabled ?? (node?'inherit':false))}
        onValueChange={value=>{if (value) setEnabled(value==='inherit'?undefined:value==='true')}}>
        <SelectTrigger id={id} aria-describedby={id+'-help'} className={node && enabled!==undefined?'flag-select':undefined}><SelectValue/></SelectTrigger>
        <SelectContent>{choices.map(choice=><SelectItem key={choice.value} value={choice.value}>{choice.label}</SelectItem>)}</SelectContent>
      </Select>
    </Field>
    {enabled && <PortField label="监听端口" value={port} change={setPort}/>}
    {next.enabled && <p className="notice">代理将监听所有 IPv4 接口（0.0.0.0）。请先通过宿主机防火墙限制访问来源，避免向公网开放代理。</p>}
  </Publish>
}
