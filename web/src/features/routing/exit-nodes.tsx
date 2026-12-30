import {TableAction} from '@/components/table-action'
import {useState, type ReactNode} from 'react'
import {ChevronRight, LogOut, Plus} from 'lucide-react'
import type {NetworkNode} from '@/api'
import {
  Button, Collapsible, CollapsibleContent, CollapsibleTrigger, Empty, EmptyDescription, EmptyHeader,
  EmptyMedia, EmptyTitle, Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from '@/components/ui'
import type {Scope} from '@/components/policy-scope'
import {Header} from '@/components/feature-header'
import {State} from '@/components/status'
import '@/components/route-options.css'
import {available, exitUsage} from './exit-order'
import {GatewayEditor, ProviderEditor, type ProviderChange} from './exit-gateway'

type Props = {scope:Scope}
type Editor = ProviderChange | {kind:'add'} | {kind:'edit';node:NetworkNode}

function UsageCount({title,users}:{title:string;users:NetworkNode[]}) {
  return users.length ? <Collapsible className="policy-details">
    <CollapsibleTrigger render={<Button variant="link"/>} aria-label={title}>
      {users.length} 台<ChevronRight/>
    </CollapsibleTrigger>
    <CollapsibleContent>{users.map(n=><div key={n.id} className="policy-object">{n.name}
      <small className="micro mono">{n.ip}</small>
    </div>)}</CollapsibleContent>
  </Collapsible> : <>0 台</>
}

export function ExitNodes({scope,settings}:Props & {settings:ReactNode}) {
  const {network,policy} = scope
  const [editor,setEditor] = useState<Editor>()
  const {providers,candidates,users}=exitUsage(network,policy)
  const defaultOn = !!policy.defaults.advanced?.enable_exit_node
  return <>
    <Header title="出口网关" count={providers.length}
      help="首选和备用按使用节点各自的出口顺序统计。仅转发进入 EasyTier 且未匹配路由的流量。"
      note={'网络默认 · '+(defaultOn?'允许提供出口':'不提供出口')}>
      {settings}
      {network.nodes.length>0 && <Button disabled={!candidates.length} onClick={()=>setEditor({kind:'add'})}><Plus/>添加出口</Button>}
    </Header>
    {providers.length ? <div className="table-wrap features-table">
      <Table className="policy-list" aria-label="出口网关">
        <TableHeader><TableRow>{['出口节点','虚拟 IP','首选使用','备用使用','配置来源','节点同步','操作'].map(t=>
          <TableHead key={t}>{t}</TableHead>)}</TableRow></TableHeader>
        <TableBody>{providers.map(node=>{
          const consumers = users.get(node.ip)
          const custom = policy.overrides[node.id]?.advanced?.enable_exit_node!==undefined
          return <TableRow key={node.id} data-result={scope.focus===node.id || undefined}>
            <TableCell data-label="出口节点" data-kind="title"><strong className="resource-name">{node.name}</strong></TableCell>
            <TableCell data-label="虚拟 IP" className="mono">{node.ip}</TableCell>
            <TableCell data-label="首选使用"><UsageCount title={'查看首选 '+node.name+' 的节点'} users={consumers?.first??[]}/></TableCell>
            <TableCell data-label="备用使用"><UsageCount title={'查看备用 '+node.name+' 的节点'} users={consumers?.backup??[]}/></TableCell>
            <TableCell data-label="配置来源" className={custom?'blue':'sub'}>{custom?'单独设置':'继承'}</TableCell>
            <TableCell data-label="节点同步"><State node={node}/></TableCell>
            <TableCell data-label="操作" data-kind="actions"><div className="entity-actions">
              <TableAction action="edit" target={node.name+' 出口'} disabled={!available(policy,node)}
                onClick={()=>setEditor({kind:'edit',node})}/>
              {custom && defaultOn && <TableAction action="inherit" aria-label={'恢复 '+node.name+' 的出口继承'}
                onClick={()=>setEditor({kind:'inherit',node})}/>}
              <TableAction action="disable" aria-label={'停用 '+node.name+' 出口'} onClick={()=>setEditor({kind:'stop',node})}/>
            </div></TableCell>
          </TableRow>
        })}</TableBody>
      </Table>
    </div> : <Empty>
      <EmptyHeader><EmptyMedia variant="icon"><LogOut/></EmptyMedia>
        <EmptyTitle>尚未提供出口</EmptyTitle>
        <EmptyDescription>{!network.nodes.length?'请先接入节点。':'选择能够转发流量的节点，并指定使用该出口的节点。'}</EmptyDescription>
      </EmptyHeader>
      {!network.nodes.length && <Button variant="secondary" onClick={scope.enroll}><Plus/>接入节点</Button>}
    </Empty>}
    {!!network.nodes.length && !candidates.length && <p className="hint interaction-hint">没有其他可添加的托管节点。</p>}
    {editor && (editor.kind==='add' || editor.kind==='edit' ?
      <GatewayEditor scope={scope} gateway={editor.kind==='edit'?editor.node:undefined} candidates={candidates} onClose={()=>setEditor(undefined)}/> :
      <ProviderEditor scope={scope} editor={editor} onClose={()=>setEditor(undefined)}/>)}
  </>
}
