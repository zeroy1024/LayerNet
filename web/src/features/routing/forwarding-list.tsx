import {useListState} from '@/hooks/use-list-history'
import {newResourceId} from '@/lib/policy/resources'
import type {WorkspaceLinks} from '@/lib/navigation'
import {ServiceDetail} from './service-detail'
import {Actions, TableAction} from '@/components/table-action'
import {EnableSwitch} from '@/components/confirm-action'
import {serverNowSec} from '@/api'
import {useMemo,useState, type ReactNode} from 'react'
import {ArrowRight, ArrowRightLeft, ChevronRight, Plus, Route as RouteIcon, Search, X} from 'lucide-react'
import {
  Button, Empty, EmptyHeader, EmptyTitle, EmptyMedia, InputGroup, InputGroupAddon, InputGroupButton,
  InputGroupInput, Table, TableHeader, TableHead, TableBody, TableRow, TableCell,
} from '@/components/ui'
import {State} from '@/components/status'
import type {Scope} from '@/components/policy-scope'
import {Header} from '@/components/feature-header'
import {Publish} from '@/components/publish'
import {RouteDetail, RoutePreview} from './route-detail'
import {VpnReturnRow} from './vpn-return-route'
import {advertisement,routeReports,routeSummary,prefixOf,recipients} from '@/lib/route-plan'
import {forwardingIndex, forwardingRows, bindScope, loopback, protocols, type Entry} from './forwarding-index'
import {entryChange, type EntryChange} from './entry-draft'
import {EntryEditor} from './entry-editor'

export type ListProps = {
  scope:Scope;kind:'routes'|'services'
  links:Pick<WorkspaceLinks,'go'|'showDetail'|'openPath'|'openVpnNetwork'>
}

export function ForwardingList({scope,kind,links,settings}:ListProps & {settings?:ReactNode}) {
  const [selected,setSelected]=useState<string>()
  const detail=scope.policy[kind].find(r=>r.id===selected)
  const {openVpnNetwork}=links
  const {network, policy, enroll} = scope
  const [entry,edit]=useState<Entry>()
  const [action,setAction]=useState<EntryChange>()
  const [search,setSearch]=useListState('query','')
  const index=forwardingIndex(network,policy)
  const {owners,serviceConflict,targetInfo}=index
  const {routing,label,total,summary,query,rows,systemRows,matched}=forwardingRows(index,kind,search,scope.matches)
  const reports=useMemo(()=>routeReports(routing?scope.stats:undefined,serverNowSec()),[routing,scope.stats])
  const requestChange=(item:Entry,remove:boolean)=>setAction(entryChange(index,item,remove))

  function create() {
    const base = {
      id: newResourceId(), name:'', enabled:true, node_id:network.nodes[0].id,
    }
    edit(routing ? {...base, cidr:''} : {
      ...base, protocol:'tcp', bind_ip:loopback, bind_port:0, target_ip:'', target_port:0,
    })
  }

  return <>
    <Header title={routing ? '子网路由' : '端口转发'} count={total}
      help={routing?'预计接收按当前策略计算。已通告和未见通告以接收端最近 30 秒的 ET 路由表为准，缺少有效上报时显示未知。业务连通性需另行验证。':undefined}
      note={query ? '匹配 '+matched+' / '+total : total ? summary : undefined}>
      {total > 0 && <InputGroup className="resource-search">
        <InputGroupAddon align="inline-start"><Search size="var(--icon-sm)" aria-hidden="true"/></InputGroupAddon>
        <InputGroupInput aria-label={'搜索'+label} value={search} onChange={e=>setSearch(e.target.value)}
          placeholder={routing ? '路由、网关、网段或目标 IP' : '服务、节点、协议、地址或端口'} />
        {search && <InputGroupAddon align="inline-end"><InputGroupButton
          size="icon-sm" aria-label="清除搜索" onClick={()=>setSearch('')}><X/></InputGroupButton></InputGroupAddon>}
      </InputGroup>}
      {settings}
      <Button disabled={!network.nodes.length} variant="default" onClick={create}>
        <Plus />{routing ? '新增路由' : '发布服务'}
      </Button>
    </Header>
    {total === 0 ? <Empty><EmptyHeader><EmptyMedia variant="icon">{routing ? <RouteIcon/> : <ArrowRightLeft/>}</EmptyMedia><EmptyTitle>{scope.matches ? '此节点没有关联'+label : '尚未配置' + label}</EmptyTitle></EmptyHeader>
      {!network.nodes.length ? <>
        <p>请先接入一个节点。</p><Button variant="secondary" onClick={enroll}><Plus/>接入节点</Button>
      </> : null}
    </Empty> : <div className="table-wrap features-table">
      <Table aria-label={label} className="policy-list">
        <TableHeader><TableRow>
          <TableHead>{label}名称</TableHead>
          {routing ? <TableHead>路由网段</TableHead> : <TableHead>监听节点</TableHead>}
          {routing ? <><TableHead>网关节点</TableHead><TableHead>预计接收</TableHead></> :
            <><TableHead>监听地址</TableHead><TableHead>转发目标</TableHead></>}
          <TableHead>{routing?'网关同步':'节点同步'}</TableHead><TableHead>状态</TableHead><TableHead>操作</TableHead>
        </TableRow></TableHeader>
        <TableBody>
          {rows.map(item => {
            const node = owners.get(item.node_id)
            const target = 'target_ip' in item ? targetInfo(item.target_ip) : undefined
            const blocked = serviceConflict(item)
            const targets='cidr' in item?recipients(network.nodes,policy,item):[]
            const count=targets.length
            const observation='cidr' in item && count>0?
              routeSummary(targets,advertisement(reports,node,item)):undefined
            const owner = <TableCell data-label={routing ? '网关节点' : '监听节点'}>
              <span className="policy-object">{node?.name ?? '节点已移除'}</span><small className="micro mono">{node?.ip}</small>
            </TableCell>
            return <TableRow key={item.id} data-result={scope.focus===item.id || undefined} className={item.enabled ? '' : 'muted-row'}>
              <TableCell data-label={label+'名称'} data-kind="title"><Button variant="ghost" className="row-label" aria-label={item.name} onClick={()=>setSelected(item.id)}>
                <span><strong className="resource-name">{item.name}</strong>
                  {'protocol' in item && <small className="micro"><span className="pill mono">{protocols[item.protocol]}</span></small>}</span>
              </Button></TableCell>
              {'cidr' in item ? <>
                <TableCell data-label="路由网段"><span className="mono">{prefixOf(item)}</span>
                  {item.mapped_cidr && <small className="micro mono">实际 {item.cidr}</small>}
                </TableCell>
                {owner}
                <TableCell data-label="预计接收">
                  {count ? <Button variant="link" onClick={()=>setSelected(item.id)}
                    aria-label={item.name+' 的预计接收节点'}>{count} 台<ChevronRight/></Button> : '0 台'}
                  {observation && <small className="micro policy-object">
                    {!node?'网关已移除':node.revoked?'网关已撤销授权':!node.online?'网关离线':scope.statsPending?'正在读取…':<>
                      {observation.seen>0 && <span>已通告 {observation.seen}</span>}
                      {observation.missing>0 && <span className="notice">{observation.seen?' · ':''}未见通告 {observation.missing}</span>}
                      {observation.unknown>0 && <span>{observation.seen||observation.missing?' · ':''}未知 {observation.unknown}</span>}
                    </>}
                  </small>}
                </TableCell>
              </> : <>
                {owner}
                <TableCell data-label="监听地址"><span className="mono">{item.bind_ip}:{item.bind_port}</span>
                  <small className="micro">{bindScope(item.bind_ip,node?.ip)}</small>
                </TableCell>
                <TableCell data-label="转发目标">
                  <div className="forward-target"><ArrowRight aria-hidden/>
                    <div><span className="mono">{item.target_ip}:{item.target_port}</span>
                      <small className={'micro policy-object'+(target && !blocked?'':' policy-warning')}>
                        {blocked || target || '未匹配节点、已启用的子网路由或 VPN 设备'}
                      </small>
                    </div>
                  </div>
                </TableCell>
              </>}
              <TableCell data-label={routing?'网关同步':'节点同步'}>{node ? <State node={node} /> : '—'}</TableCell>
              <TableCell data-label="状态" data-kind="toggle">
                <EnableSwitch name={item.name} enabled={item.enabled}
                  disabled={!!scope.unavailable || (!item.enabled && !!blocked)} hint={!item.enabled && blocked ? blocked : undefined}
                  onChange={()=>requestChange(item,false)}/>
              </TableCell>
              <TableCell data-label="操作" data-kind="actions">
                <Actions name={item.name} disabled={!!scope.unavailable} edit={()=>edit(item)} remove={()=>requestChange(item,true)}/>
              </TableCell>
            </TableRow>
          })}
          {systemRows.map(({pool,gateways})=><VpnReturnRow key={'vpn:'+pool.id} pool={pool}
            gateways={gateways} openVpnNetwork={openVpnNetwork}/>)}
          {!matched && <TableRow><TableCell colSpan={7}><p className="py-6 text-center muted">
            <span role="status">未找到匹配项</span> {search && <TableAction action="clearSearch" onClick={()=>setSearch('')}/>}
          </p></TableCell></TableRow>}
        </TableBody>
      </Table>
    </div>}

    {detail && 'target_ip' in detail && <ServiceDetail scope={scope} service={detail} index={index} links={links}
      dismiss={()=>setSelected(undefined)} edit={()=>{setSelected(undefined);edit(detail)}}/>}
    {detail && 'cidr' in detail && <RouteDetail scope={scope} route={detail} reported={advertisement(reports,owners.get(detail.node_id),detail)} dismiss={()=>setSelected(undefined)}
      edit={()=>{setSelected(undefined);edit(detail)}} links={links}/>}
    {action && <Publish scope={scope} {...action} onClose={()=>setAction(undefined)}
      reviewDetails={action.route && <RoutePreview scope={scope} route={action.route} draft={action.draft} remove={action.danger}/>}/>}
    {entry && <EntryEditor key={entry.id} scope={scope} index={index} initial={entry} onClose={()=>edit(undefined)}/>}
  </>
}
