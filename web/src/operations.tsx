import {TableAction} from '@/components/table-action'
import {useTheme, setTheme, type Theme} from './lib/theme'
import {useState, useEffect, useRef} from 'react'
import {preventRepeat,useReviewStep} from '@/lib/use-review-step'
import {useCredentialWarning,useOverlay} from '@/lib/use-overlay'
import {useQuery, useQueryClient} from '@tanstack/react-query'
import {
  CircleAlert, Activity as ActivityIcon, Check, ChevronRight, Copy, RotateCcw,
  Upload, Eye, EyeOff, Terminal, Search, Sun, Moon, Monitor, X,
} from 'lucide-react'
import {api, clientCommand, message, request, pathOf, type Coordinator, type Enrollment, type Network} from './api'
import type {Advanced,Policy,Preview,Settings} from './policy'
import {advancedErrors,advancedName,advancedText,options} from './components/config-options'
import {addressListError, allowsPorts, entryError, objectIdOf, portsError, protocolsError, resolveObjects, ruleProtocols, transport} from './lib/firewall'
import {dnsKinds} from './lib/network-options'
import {networkHints} from './lib/network-fields'
import {portalLimit, vpnBindings, vpnDeviceLimit, vpnNetworkLimit} from './lib/vpn'
import {derpLimit,normalizeDerpUrl,regionError} from './lib/derp'
import {
  Alert, Badge, Button, Checkbox, Collapsible, CollapsibleTrigger, CollapsibleContent, Dialog,
  DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter, Empty, EmptyHeader,
  EmptyTitle, EmptyMedia, Field, FieldLabel, Input, Label, Sheet, SheetContent, SheetHeader,
  SheetTitle, SheetDescription, SheetFooter,
  Table, TableHeader,
  TableHead, TableBody, TableRow, TableCell, AlertDescription, Textarea,
  ToggleGroup, ToggleGroupItem,
  InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput,
  Tooltip, TooltipTrigger, TooltipContent, HelpTip,
  ScrollArea, ScrollPanel,
} from '@/components/ui'
import {Header} from './components/publish'
import {AffectedNodes, ReviewWarnings} from './components/review'
import {GatewaySettings} from './components/gateway'
import {ControllerStatus,SystemEvents} from './components/controller'
import {Account, MaintenancePage} from './components/maintenance'
import {State} from './components/status'
import {PeerSettings, ownerName, peerRows, peerPlan, type PeerRow} from './components/peers'

type ImportSession = ReturnType<typeof useImportSession>
export type EventFilter = 'events'|'alerts'|'audit'
type Props = {
  view:'activity'|'import'|'system'
  section:string
  viewEvents?:()=>void
  eventFilter?:EventFilter
  onEventFilter?:(next:EventFilter)=>void
  showDetail?:(id:string)=>void
  network?:Network
  coordinator?:Coordinator
  refresh:()=>void
  importSession:ImportSession
}
type Snapshot={name:string;cidr:string;mtu:number;nodes:{id:string;name:string;ip:string;mtu_override:number|null}[];policy:Policy}
type Revision={revision:number;summary:string;at:number}
type Diff={revision:number;current:Snapshot;snapshot:Snapshot;blocked:string|null;preview:Preview|null}
const time=(v:number)=>new Date(v*1000).toLocaleString('zh-CN',{hour12:false})
const labels:Record<string,string>={online:'上线',offline:'断开',loss:'丢包超限',recovered:'链路恢复',change:'变更',applied:'同步',error:'失败',audit:'操作'}

function lines(s:Snapshot){
  const rows=new Map<string,{label:string;detail:string}>()
  const add=(key:string,label:string,detail:string)=>rows.set(key,{label,detail})
  const names=new Map(s.nodes.map(n=>[n.id,n.name]))
  for (const vpn of s.policy.vpn_networks??[]) names.set(vpn.id,vpn.name+' · '+vpn.cidr)
  for (const {client,network} of vpnBindings(s.policy)) names.set(client.id,network ? network.name+' · '+client.name : client.name)
  const node=(key:string)=>names.get(key) || (key==='*'?'所有地址':key)
  const flags=(obj:Partial<Settings>)=>options.filter(({id})=>obj[id]!==undefined)
    .map(({id,name})=>name+' '+(obj[id]?'开':'关')).join(' · ')
  const routeNames=new Map(s.policy.routes.map(r=>[r.id,r.name+' · '+(r.mapped_cidr??r.cidr)]))
  const advanced=(scope:string,label:string,obj:Partial<Settings>)=>{
    for(const [key,value] of Object.entries(obj.advanced??{})){
      add('advanced:'+scope+':'+key,label+' · '+advancedName(key),advancedText(key,
        (key==='route_ids'||key==='excluded_route_ids') && Array.isArray(value)?value.map(id=>routeNames.get(id)??'路由已移除'):value))
    }
  }
  add('name','网络名称',s.name)
  add('cidr','地址范围',s.cidr)
  add('default','默认 MTU',s.mtu+' B')
  add('settings','节点默认配置',flags(s.policy.defaults))
  advanced('network','网络默认',s.policy.defaults)
  const intent=s.policy.network_options
  add('secure','网络安全模式',intent?.secure_mode?'开启':'关闭')
  if(intent?.derp) {
    add('derp','DERP 中继',intent.derp.enabled?'开启':'关闭')
    for(const entry of intent.derp.endpoints){
      add('derp:'+entry.url,'DERP · '+entry.url,[entry.region,entry.enabled?'启用':'停用'].filter(Boolean).join(' · '))
    }
  }
  add('client_dhcp','客户端 DHCP',intent?.client_dhcp?'开启':'关闭')
  for(const [id,grant] of Object.entries(intent?.credentials??{})){
    add('grant:'+id,'节点凭证 · '+node(id),[
      '到期 '+time(grant.expiry_unix),grant.allow_relay?'允许中继':'禁止中继',grant.reusable?'可复用':'不可复用',
    ].join(' · '))
  }
  const dns=intent?.dns
  if(dns?.domain)add('dns:domain','DNS 域名',dns.domain)
  for(const zone of dns?.zones??[]){
    add('dns:zone:'+zone.origin,'DNS 区域 · '+zone.origin,zone.ttl===undefined?'默认 TTL':'TTL '+zone.ttl+' 秒')
    const positions=new Map<string,number>()
    for(const record of zone.records){
      // One name and record type may have multiple values. Keep changes to
      // unrelated records out of the diff when a new name is inserted.
      const key=JSON.stringify([zone.origin,record.name,record.kind])
      const index=(positions.get(key)??0)+1
      positions.set(key,index)
      add('dns:record:'+key+':'+index,'DNS 记录 · '+zone.origin+' · '+record.name+' '+record.kind+(index>1?' #'+index:''),
        record.value+' · '+(record.ttl===undefined?'继承 TTL':'TTL '+record.ttl+' 秒'))
    }
  }
  const pool=s.policy.ipv4_pool
  add('pool','节点地址分配',pool?(pool.automatic?'自动 · ':'手动 · 保留 ')+pool.start+' – '+pool.end:'全网段自动分配')
  add('listener','组网端口',String(s.policy.listen_port??11010))
  peerRows(s.policy).forEach(({url,owner},i)=>add('peer:'+url,'手动对端（Peers） · '+url,
    (i+1)+' · '+ownerName(owner,s.nodes)+(owner?'（不向自身下发）':'（全部节点）')))
  for(const [url,key] of Object.entries(intent?.peer_keys??{}))add('key:'+url,'对端公钥 · '+url,key)
  for(const n of s.nodes){
    const overrides=s.policy.overrides[n.id]??{}
    add(n.id,'节点 · '+n.name,[n.name,n.ip,n.mtu_override===null?'继承 MTU':n.mtu_override+' B',flags(overrides)].filter(Boolean).join(' · '))
    advanced(n.id,n.name,overrides)
  }
  const on=(v:boolean)=>v?'启用':'停用'
  for(const r of s.policy.routes)add(r.id,'路由 · '+r.name,[r.name,node(r.node_id),routeRange(r),on(r.enabled)].join(' · '))
  for(const r of s.policy.services)add(r.id,'服务 · '+r.name,[r.name,node(r.node_id),r.protocol,r.bind_ip+':'+r.bind_port+' → '+r.target_ip+':'+r.target_port,on(r.enabled)].join(' · '))
  add('fallback','防火墙默认策略',s.policy.firewall.default_action==='allow'?'允许':'拒绝')
  const objectNames = new Map((s.policy.firewall.objects ?? []).map(o=>[o.id, o.name]))
  const formatEndpoint = (v:string) => {
    const id = objectIdOf(v)
    return id ? '对象「'+(objectNames.get(id) ?? id)+'」' : v==='*' ? '任意' : v
  }
  for (const obj of s.policy.firewall.objects ?? []) {
    const parts = [...(obj.entries ?? []), ...(obj.children ?? []).map(id=>'对象「'+(objectNames.get(id) ?? id)+'」')]
    add(obj.id,'地址对象 · '+obj.name, [obj.name, parts.join('、')].filter(Boolean).join(' · '))
  }
  s.policy.firewall.rules.forEach((r,i)=>add(r.id,'防火墙 · '+r.name, [i+1,r.name,r.sources.map(formatEndpoint).join('、')+' → '+r.destinations.map(formatEndpoint).join('、'),transport(r),r.action==='allow'?'允许':'拒绝',on(r.enabled)].join(' · ')))
  for(const v of s.policy.vpn){
    add(v.id,'VPN · '+v.name,[v.name,node(v.node_id),'UDP '+v.listen_port,v.endpoint??'入口地址未指定',on(v.enabled)].join(' · '))
    for(const c of v.clients)add(c.id,'VPN 设备 · '+c.name,[c.name,v.name,c.ip,c.allowed_ips?.join(', ')||'自动路由',on(c.enabled)].join(' · '))
  }
  const portals=new Map(s.policy.vpn.map(p=>[p.id,p.name+'（'+node(p.node_id)+'）']))
  const portal=(id:string)=>portals.get(id)??id
  for(const v of s.policy.vpn_networks??[]){
    add(v.id,'VPN 网络 · '+v.name,[v.name,v.cidr,v.portal_ids.map(portal).join('、')||'未关联入口',
      v.allowed_ips?.join(', ')||'自动路由',on(v.enabled)].join(' · '))
    for(const c of v.clients)add(c.id,'VPN 设备 · '+c.name,[c.name,v.name,c.ip,portal(c.portal_id??''),
      c.allowed_ips?.join(', ')||'继承网络路由',on(c.enabled)].join(' · '))
  }
  return rows
}

function routeRange(route:Policy['routes'][number]){
  return route.mapped_cidr ? route.cidr+' → '+route.mapped_cidr : route.cidr
}

function SnapshotRows({rows}:{rows:ReturnType<typeof lines>}) {
  return <dl className="ln-snapshot wrap-anywhere">
    {[...rows].map(([key,item])=><div key={key}><dt>{item.label}</dt><dd>{item.detail}</dd></div>)}
  </dl>
}

function Compare({data,rev,network}:{data:Diff;rev:number;network:Network}){
  const from=lines(data.current),to=lines(data.snapshot)
  const changes=[...new Set([...from.keys(),...to.keys()])].filter(k=>from.get(k)?.detail!==to.get(k)?.detail)
  const affected=data.preview?.affected ?? []
  if(rev===data.revision) return <>
    <div className="split-line"><strong className="wrap-anywhere">{data.snapshot.name}</strong><span className="sub">当前版本 · {data.snapshot.nodes.length} 个节点</span></div>
    <SnapshotRows rows={to}/>
    <section><h3>配置 JSON</h3><ScrollArea className="snapshot-source"><pre className="command">{JSON.stringify(data.snapshot,null,2)}</pre></ScrollArea></section>
  </>
  return <>
    <div className="split-line"><h3>当前 v{data.revision} → 目标 v{rev}</h3><span className="muted">{changes.length} 项差异</span></div>
    {data.blocked&&<Alert variant="destructive"><CircleAlert/><AlertDescription>{data.blocked}</AlertDescription></Alert>}
    {data.preview && <ReviewWarnings warnings={data.preview.warnings}/>}
    {data.preview&&changes.length>0&&<div className="notice-row">
      <p><strong>{affected.length?'将同步 '+affected.length+' 个节点':'无需同步节点'}</strong>　恢复会创建新版本，节点接入凭据保持不变。</p>
    </div>}
    {changes.length===0?<div className="notice-row">配置与当前版本一致。</div>:changes.map(k=>
      <div className="ln-diff" key={k}>
        <strong>{(to.get(k)||from.get(k))?.label}</strong>
        <div className="sub">当前　{from.get(k)?.detail??'无'}</div>
        <div className="blue">目标　{to.get(k)?.detail??'移除'}</div>
      </div>)}
    {data.preview && changes.length>0 && <AffectedNodes network={network} ids={affected} impacts={data.preview.impacts}/>}
    <section><h3>目标配置 JSON</h3><ScrollArea className="snapshot-source"><pre className="command">{JSON.stringify(data.snapshot,null,2)}</pre></ScrollArea></section>
  </>
}

function Restore({network,rev,onClosed}:{network:Network;rev:number;onClosed:(restored:boolean)=>void}){
  const [error,setError]=useState('')
  const [saving,setSaving]=useState(false)
  const [base]=useState(network.revision)
  const submitted=useRef(false)
  const restored=useRef(false)
  const {rootProps,close}=useOverlay(()=>onClosed(restored.current),saving)
  const path=pathOf(network)+'/history/'+rev
  const comparison=useQuery({
    queryKey:['diff',network.id,rev,base],queryFn:()=>request<Diff>(path),
    retry:false,gcTime:0,refetchOnWindowFocus:false,
  })
  const {data,error:loadError}=comparison
  const stale=network.revision!==base || (!!data && data.revision!==base)
  // React Query can return cached data and a refetch error at the same time.
  const allowed=rootProps.open && comparison.isSuccess && comparison.fetchStatus==='idle'
    && !saving && !stale && !error && rev<base && data?.blocked===null && !!data.preview
    && JSON.stringify(data.snapshot)!==JSON.stringify(data.current)
  async function restore(){
    if(!allowed||!data||submitted.current)return
    submitted.current=true
    setSaving(true)
    try{
      await request(path+'/restore','POST',{revision:data.revision})
      restored.current=true
      close()
    }catch(e){
      submitted.current=false
      setError(message(e))
      setSaving(false)
    }
  }
  return <Sheet {...rootProps}>
    <SheetContent showCloseButton={!saving}>
      <SheetHeader>
        <SheetTitle>{'配置版本 v'+rev}</SheetTitle>
        <SheetDescription className="sr-only">预览目标配置和受影响节点</SheetDescription>
      </SheetHeader>
      <ScrollPanel className="body-fields">
        {comparison.isFetching && <p role="status">正在读取版本…</p>}
        {!saving&&stale&&<Alert variant="destructive"><CircleAlert/><AlertDescription>
          当前版本已变更，请关闭后重新比较。
        </AlertDescription></Alert>}
        {data&&!loadError&&<Compare data={data} rev={rev} network={network}/>}
        {(error||loadError)&&<Alert variant="destructive"><CircleAlert/><AlertDescription>
          {error||message(loadError)}
          {!stale&&<Button variant="link" disabled={comparison.isFetching} onClick={()=>{
            setError('')
            void comparison.refetch()
          }}>重新比较</Button>}
        </AlertDescription></Alert>}
      </ScrollPanel>
      <SheetFooter>
        <Button variant="ghost" onClick={close} disabled={saving}>取消</Button>
        {rev<base&&<Button variant="destructive" disabled={!allowed} onClick={restore}>
          <RotateCcw/>{saving?'正在恢复…':'确认恢复'}
        </Button>}
      </SheetFooter>
    </SheetContent>
  </Sheet>
}

const eventFilters:{value:EventFilter;label:string}[]=[
  {value:'events',label:'全部'},
  {value:'alerts',label:'异常告警'},
  {value:'audit',label:'操作记录'},
]

function Activity({network,refresh,section,eventFilter='events',onEventFilter,showDetail}:
  Pick<Props,'section'|'refresh'|'eventFilter'|'onEventFilter'|'showDetail'> & {network:Network}){
  const [rev,setRev]=useState<number>()
  const [notice,setNotice]=useState('')
  const [search,setSearch]=useState('')
  const versions=section==='versions'
  const tab:EventFilter=versions?'events':eventFilter
  const alerts=tab==='alerts'
  const events=useQuery({
    queryKey:['events',network.id],queryFn:()=>api.events(network),
    refetchInterval:30_000,enabled:!versions,
  })
  const history=useQuery({
    queryKey:['history',network.id,network.revision],queryFn:()=>request<{versions:Revision[]}>(pathOf(network)+'/history'),
    enabled:versions,
  })
  const query=versions?history:events
  const needle=search.trim().toLowerCase()
  const byId=new Map(network.nodes.map(n=>[n.id,n]))
  const allEvents=events.data?.events??[]
  const isAlert=(e:{kind:string})=>['error','offline','loss','recovered'].includes(e.kind)
  const alertCount=allEvents.filter(isAlert).length
  const records=allEvents.filter(e=>tab==='audit'?['change','audit'].includes(e.kind):alerts?isAlert(e):true)
  const rows=needle?records.filter(e=>{
    const n=e.node_id?byId.get(e.node_id):undefined
    return [labels[e.kind]||e.kind,e.message,n?.ip,n?.name??(e.node_id?'已移除':network.name),time(e.at)]
      .some(value=>value?.toLowerCase().includes(needle))
  }):records
  const revisions=history.data?.versions.filter(v=>!needle||('v'+v.revision+' '+v.summary+' '+time(v.at)).toLowerCase().includes(needle))??[]
  const count=versions?revisions.length:rows.length
  const title=versions?'配置版本':alerts?'异常告警':tab==='audit'?'操作记录':'事件与日志'
  const help=versions?'保留最近 200 个版本，可比较变更后恢复。':
    alerts?'最近 300 条事件中的掉线、失败、丢包超限与恢复记录，节点状态按当前数据展示':
    tab==='audit'?'最近 300 条事件中的配置变更和管理操作':'最近 300 条网络事件与管理日志，按发生时间倒序排列'
  return <>
    <Header title={title} count={query.data?count:undefined} note={versions?'当前 v'+network.revision:undefined} help={help}>
      {!versions && onEventFilter && <ToggleGroup className="select-group" aria-label="事件类型" value={[tab]} spacing={1}
        onValueChange={([next])=>{if(next)onEventFilter(next as EventFilter)}}>
        {eventFilters.map(item=><ToggleGroupItem key={item.value} value={item.value}>
          {item.label}{item.value==='alerts' && alertCount>0 && <small className="ml-1">{alertCount}</small>}
        </ToggleGroupItem>)}
      </ToggleGroup>}
      {(search || count>0) && <InputGroup className="resource-search">
        <InputGroupAddon align="inline-start"><Search aria-hidden/></InputGroupAddon>
        <InputGroupInput aria-label={'搜索'+title} placeholder={versions?'版本或变更':'节点、IP 或详情'}
          value={search} onChange={e=>setSearch(e.target.value)}/>
        {search && <InputGroupAddon align="inline-end"><InputGroupButton size="icon-sm" aria-label="清除搜索" onClick={()=>setSearch('')}><X/></InputGroupButton></InputGroupAddon>}
      </InputGroup>}
    </Header>
    {notice&&<p role="status" className="notice-row">{notice}</p>}
    <div id="activity-list" aria-busy={query.isFetching}>
      {query.error&&<Alert variant="destructive"><CircleAlert/><AlertDescription>
        {message(query.error)}{query.data&&' 显示上次读取的记录。'}
        <Button variant="link" disabled={query.isFetching} onClick={()=>void query.refetch()}>重试</Button>
      </AlertDescription></Alert>}
      {query.isPending?<p role="status">正在读取{versions?'版本':'事件'}…</p>:
      versions&&revisions.length?<div className="table-wrap"><Table aria-label="配置版本">
      <TableHeader><TableRow><TableHead>版本</TableHead><TableHead>提交时间</TableHead><TableHead>变更</TableHead><TableHead>操作</TableHead></TableRow></TableHeader>
      <TableBody>{revisions.map(v=><TableRow key={v.revision}>
        <TableCell data-label="版本" data-kind="title"><strong className="mono">v{v.revision}</strong> {v.revision===network.revision&&<Badge variant="secondary" className="tag">当前</Badge>}</TableCell>
        <TableCell data-label="提交时间" className="sub">{time(v.at)}</TableCell><TableCell data-label="变更" className="ln-wrap">{v.summary}</TableCell>
        <TableCell data-label="操作" data-kind="actions">
          <TableAction action={v.revision===network.revision?'details':'compare'}
            label={v.revision===network.revision?'查看配置':undefined} onClick={()=>setRev(v.revision)}/>
        </TableCell>
      </TableRow>)}</TableBody></Table></div>:!versions&&rows.length?<div className="table-wrap"><Table className="event-log" aria-label="事件记录">
      <TableHeader><TableRow><TableHead>对象</TableHead><TableHead>类型</TableHead><TableHead>详情</TableHead>
        {alerts&&<TableHead>当前节点状态</TableHead>}<TableHead>发生时间</TableHead></TableRow></TableHeader>
      <TableBody>{rows.map(e=>{
        const node=e.node_id?byId.get(e.node_id):undefined
        return <TableRow key={e.id}>
          <TableCell data-label="对象" data-kind="title" className="ln-event-target">
            {node && showDetail ? <Button variant="link" className="h-auto p-0 font-semibold" onClick={()=>showDetail(node.id)}>{node.name}</Button> :
              <strong>{node?.name??(e.node_id?'已移除节点':network.name)}</strong>}
            {node&&<small className="micro mono">{node.ip}</small>}
          </TableCell>
          <TableCell data-label="类型" className="ln-event-kind"><span className={'pill '+(e.kind==='error'||e.kind==='loss'?'red':e.kind==='offline'?'orange':e.kind==='applied'||e.kind==='online'||e.kind==='recovered'?'green':'blue')}>{labels[e.kind]||e.kind}</span></TableCell>
          <TableCell data-label="详情" className="ln-wrap ln-event-message">{e.message}</TableCell>
          {alerts&&<TableCell data-label="当前节点状态">{node?<State node={node}/>:'—'}</TableCell>}
          <TableCell data-label="发生时间" className="sub">{time(e.at)}</TableCell>
        </TableRow>
      })}</TableBody></Table></div>:
        !query.error&&<Empty><EmptyHeader><EmptyMedia variant="icon"><ActivityIcon/></EmptyMedia>
          <EmptyTitle>{needle?'没有匹配的记录':'暂无'+title}</EmptyTitle></EmptyHeader>
          {needle&&<Button variant="outline" onClick={()=>setSearch('')}>显示全部</Button>}
        </Empty>}
    </div>
    {versions&&!!revisions.length&&<p className="hint mt-4">节点清单变化的版本仅供查看。恢复其他版本前请核对地址范围和受影响的节点。</p>}
    {rev!==undefined&&<Restore network={network} rev={rev} onClosed={restored=>{
      setRev(undefined)
      if(restored){setNotice('已恢复 v'+rev+' 的设置，正在同步新版本。');refresh()}
    }}/>}
  </>
}

const maxImportSize=1024*1024
const maxImportFileSize=2*1024*1024
const validName=(name:string)=>name===name.trim() && name.length>0 && [...name].length<=48 && !/\p{Cc}/u.test(name)

// Only convert a strict draft. Credential policy is allowed, but never private
// keys, issued credentials or ET configuration. Cross-resource checks run in preview.
async function parseDraft(raw:unknown):Promise<Snapshot>{
  const {z}=await import('zod')
  const opt=<T extends import('zod').ZodType>(schema:T)=>schema.nullable().optional().transform(v=>v===null?undefined:v)
  const id=z.guid().refine(value=>value===value.toLowerCase() && value!=='00000000-0000-0000-0000-000000000000')
  const name=z.string().refine(validName)
  const mtu=z.int().min(576).max(9000)
  const port=z.int().min(1).max(65535)
  const enabled=z.boolean()
  const prefix=z.union([z.literal(''),z.cidrv6()])
  const listeners=z.array(z.string().min(1).max(260)).max(128)
  const advanced=z.strictObject({
    disable_encryption:opt(z.literal(false)),disable_ipv6:opt(enabled),enable_exit_node:opt(enabled),no_tun:opt(enabled),
    use_smoltcp:opt(enabled),disable_p2p:opt(enabled),relay_all_peer_rpc:opt(enabled),multi_thread:opt(enabled),
    bind_device:opt(enabled),enable_kcp_proxy:opt(enabled),disable_kcp_input:opt(enabled),proxy_forward_by_system:opt(enabled),
    enable_private_mode:opt(enabled),enable_quic_proxy:opt(enabled),disable_quic_input:opt(enabled),disable_sym_hole_punching:opt(enabled),
    p2p_only:opt(enabled),lazy_p2p:opt(enabled),need_p2p:opt(enabled),disable_upnp:opt(enabled),enable_udp_broadcast_relay:opt(enabled),
    prefer_peer_relay:opt(enabled),enable_udp_fec:opt(enabled),enable_udp_fec_kcp:opt(enabled),enable_udp_fec_quic:opt(enabled),
    ipv6_public_addr_auto:opt(enabled),ipv6_public_addr_provider:opt(enabled),ipv6_public_addr_prefix:opt(prefix),
    dhcpv6:opt(enabled),dhcp_ipv6_cidr:opt(prefix),dev_name:opt(z.string().max(64)),socket_mark:opt(z.uint32()),
    listener_urls:opt(listeners),mapped_listeners:opt(listeners),relay_network_whitelist:opt(z.array(z.string().min(1).max(128)).max(128)),
    data_compress_algo:opt(z.enum(['none','zstd','lzo'])),encryption_algorithm:opt(z.enum(['aes-gcm','aes-256-gcm','chacha20'])),
    instance_recv_bps_limit:opt(z.string().max(20)),socks5_port:opt(z.int().min(0).max(65535)),
    enable_manual_routes:opt(enabled),route_ids:opt(z.array(id).max(128)),excluded_route_ids:opt(z.array(id).max(128)),routes:opt(z.array(z.cidrv4()).max(128)),exit_nodes:opt(z.array(z.ipv4()).max(128)),
  } satisfies Record<keyof Advanced,unknown>)
    .transform(obj=>Object.fromEntries(Object.entries(obj).filter(([,v])=>v!==undefined)) as Advanced)
    .refine(value=>!Object.keys(advancedErrors({advanced:value})).length)
  const flags=z.strictObject({
    latency_first:z.boolean(),magic_dns:z.boolean(),relay:z.boolean(),udp_punch:z.boolean(),tcp_punch:z.boolean(),
    advanced:opt(advanced),
  })
  const overrideFlags=z.strictObject({
    latency_first:opt(z.boolean()),magic_dns:opt(z.boolean()),relay:opt(z.boolean()),udp_punch:opt(z.boolean()),tcp_punch:opt(z.boolean()),
    advanced:opt(advanced),
  }).transform(obj=>Object.fromEntries(Object.entries(obj).filter(([,v])=>v!==undefined)) as Partial<Settings>)
  const dnsName=z.string().min(1).max(255).refine(value=>value.trim()===value && !/\p{Cc}/u.test(value))
  const ttl=opt(z.uint32())
  const record=z.strictObject({
    name:dnsName,kind:z.enum(dnsKinds),ttl,
    value:z.string().min(1).refine(value=>new TextEncoder().encode(value).length<=4096),
  })
  const zone=z.strictObject({origin:dnsName,ttl,records:z.array(record).max(1024)})
  const dns=z.strictObject({domain:opt(dnsName),zones:opt(z.array(zone).max(64))})
    .refine(value=>!!value.domain || !!value.zones?.length)
    .refine(value=>(value.zones??[]).reduce((sum,zone)=>sum+zone.records.length,0)<=1024)
  const grant=z.strictObject({expiry_unix:z.int().min(1).max(253402300799),allow_relay:enabled,reusable:enabled})
  const peer=z.string().max(260).regex(/^(tcp|udp|quic|wss?):\/\/[^\s/?#@]+\/?$/i)
  const publicKey=z.base64().regex(/^[A-Za-z0-9+/]{43}=$/)
  const endpoint=z.strictObject({
    url:z.string().refine(value=>!!normalizeDerpUrl(value)),region:opt(z.string().refine(value=>!regionError(value))),enabled,
  })
  const networkOptions=z.strictObject({
    derp:opt(z.strictObject({enabled,endpoints:z.array(endpoint).max(derpLimit)})),
    dns:opt(dns),secure_mode:opt(enabled),client_dhcp:opt(enabled),
    peer_keys:opt(z.record(peer,publicKey)),credentials:opt(z.record(id,grant)),
  })
  const gateway={id,name,node_id:id,enabled}
  const action=z.enum(['allow','deny'])
  const proto=z.enum(['any','tcp','udp','icmp'])
  const entry=z.string().min(1).refine(value=>!entryError(value))
  const addressObject=z.strictObject({
    id,name,
    entries:opt(z.array(entry).max(128)),
    children:opt(z.array(id).max(64)),
  })
  const rawAddresses=z.array(z.string().min(1)).max(128)
  const ports=z.string().max(512).refine(value=>!portsError(value))
  const allowed_ips=opt(z.array(z.cidrv4()).max(128))
  const device={id,name,ip:z.ipv4(),allowed_ips,enabled}
  const input=z.strictObject({
    name,cidr:z.cidrv4(),mtu,
    nodes:z.array(z.strictObject({
      id,name:z.string().max(32).regex(/^[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?$/),
      ip:z.ipv4(),mtu_override:mtu.nullable().optional().transform(v=>v??null),
    })).max(512),
    policy:z.strictObject({
      defaults:flags,overrides:z.record(id,overrideFlags),
      network_options:opt(networkOptions),
      peers:z.array(z.string().max(260)).max(32),peer_owners:opt(z.record(z.string().max(260),id)),
      listen_port:opt(port),ipv4_pool:opt(z.strictObject({automatic:z.boolean(),start:z.ipv4(),end:z.ipv4()})),
      routes:z.array(z.strictObject({...gateway,cidr:z.cidrv4(),mapped_cidr:opt(z.cidrv4())})).max(512),
      services:z.array(z.strictObject({
        ...gateway,protocol:z.enum(['udp','tcp']),bind_ip:z.ipv4(),bind_port:port,target_ip:z.ipv4(),target_port:port,
      })).max(512),
      firewall:z.strictObject({
        default_action:action,
        objects:opt(z.array(addressObject).max(256)),
        rules:z.array(z.strictObject({
          id,name,enabled,sources:rawAddresses,destinations:rawAddresses,
          protocol:proto.optional(),
          protocols:z.array(proto).min(1).max(4).optional(),
          source_ports:ports.optional(),ports,action,
        }).refine(r=>(r.protocol===undefined)!==(r.protocols===undefined)).transform(({protocol,protocols,...rest})=>({
          ...rest,
          protocols:ruleProtocols({protocol,protocols}),
        })).refine(r=>!protocolsError(r.protocols) && (allowsPorts(r.protocols)||(!r.ports&&!r.source_ports)))).max(512),
      }).refine(fw=>{
        const objs = fw.objects ?? []
        if (resolveObjects(objs).error) return false
        return fw.rules.every(r=>!addressListError(r.sources, objs) && !addressListError(r.destinations, objs))
      }),
      vpn:z.array(z.strictObject({
        ...gateway,listen_port:port,endpoint:opt(z.string().max(260)),
        clients:z.array(z.strictObject(device)).max(portalLimit),
      })).max(128),
      vpn_networks:opt(z.array(z.strictObject({
        id,name,cidr:z.cidrv4(),enabled,portal_ids:z.array(id).max(128),allowed_ips,
        clients:z.array(z.strictObject({...device,portal_id:id})).max(vpnDeviceLimit),
      })).max(vpnNetworkLimit)),
    }),
  })
  const result=input.safeParse(raw)
  if(!result.success)throw Error('草稿格式或字段无效。请使用离线转换工具生成 JSON，不要选择 ET 原始配置。')
  const draft:Snapshot=result.data
  if (draft.policy.network_options?.secure_mode===false) throw Error('托管网络不能关闭安全模式。请调整草稿中的网络安全设置。')
  draft.policy.network_options={...draft.policy.network_options,secure_mode:true}
  const nodes=draft.nodes
  const prefixes=new Map(draft.policy.routes.map(route=>[route.id,route]))
  for (const [owner, settings] of [['',draft.policy.defaults] as const,...Object.entries(draft.policy.overrides)]) {
    const {route_ids:ids=[],excluded_route_ids:excluded=[],routes=[]}=settings.advanced??{}
    if (ids.length+routes.length>128 || new Set(ids).size!==ids.length || new Set(excluded).size!==excluded.length)
      throw Error('路由接收最多 128 项，不能重复选择。')
    if ([...ids,...excluded].some(id=>!prefixes.has(id) || prefixes.get(id)?.node_id===owner))
      throw Error('路由接收中存在未知路由或节点自身发布的路由。')
  }
  const intent=draft.policy.network_options
  if(intent?.derp){
    const {enabled,endpoints}=intent.derp
    if(enabled && !intent.secure_mode) throw Error('开启 DERP 需要启用网络安全模式。')
    if(enabled && !endpoints.some(e=>e.enabled)) throw Error('开启 DERP 至少需要一个启用的中继地址。')
    if(new Set(endpoints.map(e=>normalizeDerpUrl(e.url))).size!==endpoints.length) throw Error('DERP 中继地址重复。')
  }
  const grants=Object.keys(intent?.credentials??{})
  const keys=Object.keys(intent?.peer_keys??{})
  if(!intent?.secure_mode && (grants.length || keys.length))
    throw Error('节点凭证与对端公钥需要启用网络安全模式。')
  if(keys.some(url=>!draft.policy.peers.includes(url)))
    throw Error('对端公钥必须对应草稿中已有的对端地址。')
  if(grants.length && (grants.length>=nodes.length || grants.some(id=>!nodes.some(n=>n.id===id))))
    throw Error('凭证需绑定已有节点，并至少保留一个使用网络身份的正式节点。')
  if(new Set(nodes.map(n=>n.id)).size!==nodes.length || new Set(nodes.map(n=>n.ip)).size!==nodes.length ||
    new Set(nodes.map(n=>n.name.toLowerCase())).size!==nodes.length)
    throw Error('节点 ID、节点名或虚拟 IP 重复，请核对草稿。')
  return draft
}

type CheckedImport={payload:Snapshot;preview:Preview}

// Keep the draft and the confirmation dialog at workspace level. In particular,
// navigating away during the POST must not discard single-use enrollment data.
export function useImportSession(){
  const [draft,setDraft]=useState<Snapshot>()
  const [peers,setPeers]=useState<PeerRow[]>([])
  const [review,setReview]=useState<CheckedImport>()
  const chooseFile=useRef<HTMLButtonElement>(null)
  const reviewButton=useRef<HTMLButtonElement>(null)
  function replace(next?:Snapshot){
    setDraft(next)
    setPeers(next ? peerRows(next.policy) : [])
  }
  return {draft,setDraft,replace,peers,setPeers,review,setReview,chooseFile,reviewButton}
}

function ImportPage({importSession}:Pick<Props,'importSession'>){
  const {draft,setDraft,replace,peers,setPeers,review,setReview,chooseFile,reviewButton}=importSession
  const plan=draft && peerPlan(draft.policy,peers,draft.nodes)
  const [error,setError]=useState('')
  const [task,setTask]=useState('')
  const [choosing,setChoosing]=useState(false)
  const selecting=!draft || choosing
  const sequence=useRef(0)
  const fileInput=useRef<HTMLInputElement>(null)
  const busy=!!task
  const invalid=!!plan?.error
  const invalidName=!!draft && !validName(draft.name.trim())
  useEffect(()=>()=>{sequence.current++},[])

  async function load(file?:File){
    if(busy||review)return
    const job=++sequence.current
    setTask('正在读取草稿…')
    setError('')
    try{
      if(file&&file.size>maxImportFileSize)throw Error('文件超过 2 MiB。')
      const raw=file?JSON.parse(await file.text()):(await import('./example.json')).default
      const parsed=await parseDraft(raw)
      if(job===sequence.current){replace(parsed);setChoosing(false)}
    }catch(e){
      if(job===sequence.current){
        const reason=e instanceof SyntaxError?'JSON 格式错误，请核对文件。':message(e)
        setError(reason+(draft?' 仍保留上次载入的草稿。':''))
      }
    }finally{if(job===sequence.current)setTask('')}
  }
  async function validate(){
    if(busy||review||!draft||!plan||invalid||invalidName)return
    const payload={...draft,name:draft.name.trim(),policy:plan.policy}
    if(new Blob([JSON.stringify(payload)]).size>maxImportSize){setError('紧凑 JSON 草稿超过 1 MiB。');return}
    const job=++sequence.current
    setTask('正在校验导入…')
    setError('')
    try{
      const preview=await request<Preview>('/import/preview','POST',payload)
      if(job===sequence.current)setReview({preview,payload})
    }catch(e){if(job===sequence.current)setError(message(e))}
    finally{if(job===sequence.current)setTask('')}
  }
  return <section className="block-section">
    <Header title="导入网络" help="从离线草稿创建独立网络，现有网络保持不变。" note={selecting?undefined:'确认创建时会生成新的接入凭据。'}>
      {draft && <Button variant="secondary" disabled={busy} onClick={()=>{setChoosing(!choosing);setError('')}}>
        {choosing?'返回当前草稿':'更换草稿'}
      </Button>}
    </Header>
    {selecting && <div className="ln-import">
      <div>
        <div className="help-caption"><h3>选择网络草稿</h3>
          <HelpTip label="选择网络草稿" descriptionId="import-format">离线转换的 JSON 文件最大 2 MiB，提交时的紧凑 JSON 最大 1 MiB。</HelpTip>
        </div>
        <p className="hint" id="import-hint">请保留原数据库、网络密钥和旧管理凭据。</p>
        <div className="feature-actions mt-4">
          <Button ref={chooseFile} disabled={busy} aria-describedby="import-format import-hint"
            onClick={()=>fileInput.current?.click()}><Upload/>选择 JSON</Button>
          <Input ref={fileInput} type="file" hidden accept="application/json,.json" disabled={busy}
            aria-label="选择网络草稿文件" onChange={e=>{
              const file=e.target.files?.[0]
              e.target.value=''
              if(file)void load(file)
            }}/>
          <Button variant="secondary" disabled={busy} onClick={()=>void load()}>加载 8 节点示例</Button>
        </div>
      </div>
      <Collapsible>
        <CollapsibleTrigger>从 EasyTier Web 导出<ChevronRight/></CollapsibleTrigger>
        <CollapsibleContent>
          <p className="hint">使用独立的 SQLite 一致性备份副本。转换工具只读检查并拒绝无法表示的设置。</p>
          <pre className="command">python3 -B scripts/import_et.py --db backup.db --out draft.json</pre>
        </CollapsibleContent>
      </Collapsible>
    </div>}
    {task&&<p role="status">{task}</p>}
    {draft && !choosing && <section>
      <div className="ln-edit">
        <Field>
          <FieldLabel><span>新网络名称</span>
            <Input value={draft.name} placeholder={networkHints.name} disabled={busy} required aria-invalid={invalidName}
              aria-describedby={invalidName?'import-name-error':undefined}
              onChange={e=>{setError('');setDraft({...draft,name:e.target.value})}}/>
          </FieldLabel>
          {invalidName&&<p className="red" id="import-name-error">请填写 1 到 48 个字符的网络名称，不允许控制字符。</p>}
        </Field>
        <div className="ln-import-summary" role="status">
          <strong>{draft.cidr} · MTU {draft.mtu} B · {draft.nodes.length} 个节点</strong>
          <p className="hint">{draft.policy.routes.length} 条路由 · {draft.policy.services.length} 个服务 · {draft.policy.firewall.rules.length} 条防火墙规则 · {draft.policy.vpn.length} 个 VPN 入口 · {draft.policy.vpn_networks?.length??0} 个 VPN 网络</p>
        </div>
      </div>
      <div className="table-wrap">
        <Table aria-label="核对导入节点">
          <TableHeader><TableRow><TableHead>节点</TableHead><TableHead>虚拟地址</TableHead><TableHead>MTU</TableHead><TableHead>代理路由</TableHead></TableRow></TableHeader>
          <TableBody>{draft.nodes.map(n=><TableRow key={n.id}>
            <TableCell data-label="节点名" data-kind="title">{n.name}</TableCell>
            <TableCell data-label="虚拟地址">{n.ip}</TableCell>
            <TableCell data-label="MTU">{n.mtu_override??draft.mtu} B <small>{n.mtu_override===null?'继承':'覆盖'}</small></TableCell>
            <TableCell data-label="代理路由" className="ln-wrap">{draft.policy.routes.filter(r=>r.node_id===n.id).map(r=>routeRange(r)+(r.enabled?'':' · 停用')).join('、')||'—'}</TableCell>
          </TableRow>)}</TableBody>
        </Table>
      </div>
      {plan && <div className="mt-5">
        <PeerSettings rows={peers} nodes={draft.nodes} error={plan.error} busy={busy}
          secure={draft.policy.network_options?.secure_mode}
          change={rows=>{setPeers(rows);setError('')}}/>
      </div>}
      <div className="feature-actions mt-5">
        <Button ref={reviewButton} disabled={busy||invalidName||invalid} onClick={validate}>校验导入</Button>
        <Button disabled={busy} variant="ghost" onClick={()=>{replace();setError('')}}>取消</Button>
      </div>
    </section>}
    {error&&<Alert variant="destructive"><CircleAlert/><AlertDescription>{error}</AlertDescription></Alert>}
  </section>
}

type Imported = {network:Network;enrollments:Enrollment[]}

export function ImportResult({importSession}:{importSession:ImportSession}){
  const {review}=importSession
  return review?<ImportDialog review={review} importSession={importSession}/>:null
}

function ImportDialog({review,importSession}:{review:CheckedImport;importSession:ImportSession}){
  const {payload,preview}=review
  const {replace,setReview,chooseFile,reviewButton}=importSession
  const cache=useQueryClient()
  const [result,setResult]=useState<Imported>()
  const [error,setError]=useState('')
  const [saving,setSaving]=useState(false)
  const [saved,setSaved]=useState(false)
  const posted=useRef(false)
  const {canConfirm,titleRef}=useReviewStep(true)
  const {rootProps,close}=useOverlay(()=>{
    if(result){
      replace()
      requestAnimationFrame(()=>chooseFile.current?.focus())
    }
    setReview(undefined)
  },saving||!!result)

  useEffect(()=>{
    if(result)titleRef.current?.focus()
  },[result,titleRef])
  useCredentialWarning(saving || (!!result?.enrollments.length && !saved))

  async function create(){
    if(!rootProps.open||posted.current||!canConfirm||result||saving||error)return
    posted.current=true
    setSaving(true)
    try{
      const imported=await request<Imported>('/import','POST',payload)
      setResult(imported)
      void cache.invalidateQueries({queryKey:['networks']})
      void cache.invalidateQueries({queryKey:['status']})
    }catch(e){
      setError(message(e))
    }finally{setSaving(false)}
  }

  // A fast validation can open this dialog under the second pointer press.
  // Require an explicit choice rather than dismissing on the backdrop.
  return <Dialog {...rootProps} disablePointerDismissal>
    <DialogContent showCloseButton={!saving&&!result} initialFocus={titleRef}
      finalFocus={result?chooseFile:reviewButton} onKeyDownCapture={preventRepeat}>
      <DialogHeader>
        <DialogTitle ref={titleRef} tabIndex={-1}>{result?'网络已创建':'确认导入网络'}</DialogTitle>
        <DialogDescription className="sr-only">{result?'分别保存接入地址':'核对名称、地址和导入警告。'}</DialogDescription>
      </DialogHeader>
      {result?<ScrollPanel className="body-fields">
        <div className="notice-row" role="status">{result.network.name} · {result.enrollments.length} 个新节点
          {result.enrollments.length>0&&'，管理地址包含长期凭据。请逐一复制并妥善保存。'}
        </div>
        {result.enrollments.length>0&&<p className="notice">原生通道加密，但客户端不验证服务端身份。启动命令含长期凭据，避免留在终端历史中。</p>}
        <EnrollmentList entries={result.enrollments}/>
        {result.enrollments.length>0&&<Label>
          <Checkbox checked={saved} onCheckedChange={setSaved}/>我已保存管理地址或稍后轮换凭据
        </Label>}
      </ScrollPanel>:<ScrollPanel className="body-fields">
        <div className="summary"><strong>{payload.name}</strong><span>{payload.cidr}</span></div>
        <dl>
          <div><dt>网络节点</dt><dd>{payload.nodes.length} 个 · 默认 MTU {payload.mtu} B</dd></div>
          {([
            ['路由',payload.policy.routes],['服务',payload.policy.services],['防火墙规则',payload.policy.firewall.rules],
            ['VPN 网络',payload.policy.vpn_networks??[]],['VPN 入口',payload.policy.vpn],['VPN 设备',vpnBindings(payload.policy).map(b=>b.client)],
          ] as const).map(([label,items])=><div key={label}>
            <dt>{label}</dt><dd>{items.length?items.filter(r=>r.enabled).length+' / '+items.length+' 启用':'无'}</dd>
          </div>)}
          <div><dt>防火墙默认策略</dt><dd>{payload.policy.firewall.default_action==='allow'?'允许':'拒绝'}</dd></div>
        </dl>
        {payload.nodes.length>0&&<p className="notice">接入地址只显示一次，创建后请逐一保存。</p>}
        <ReviewWarnings warnings={preview.warnings}/>
        {error&&<Alert variant="destructive"><CircleAlert/><AlertDescription>
          {error} 请核对网络列表后重新校验。
        </AlertDescription></Alert>}
        <section><h3>导入配置明细</h3><SnapshotRows rows={lines(payload)}/></section>
      </ScrollPanel>}
      <DialogFooter>
        {result?<Button disabled={!saved&&result.enrollments.length>0} onClick={close}>完成</Button>:<>
          <Button variant="ghost" disabled={saving} onClick={close}>返回修改</Button>
          <Button disabled={!rootProps.open||!canConfirm||saving||!!error} onClick={create}>
            {saving?'正在创建…':'确认创建独立网络'}
          </Button>
        </>}
      </DialogFooter>
    </DialogContent>
  </Dialog>
}

function EnrollmentList({entries}:{entries:Enrollment[]}){
  const [copied,setCopied]=useState('')
  const [copying,setCopying]=useState('')
  const [failed,setFailed]=useState('')
  const [shown,setShown]=useState('')
  async function copy({node,management_url}:Enrollment,command=false){
    if(copying)return
    setCopying(node.id)
    setCopied('')
    setFailed('')
    try{
      await navigator.clipboard.writeText(command?clientCommand(management_url):management_url)
      setCopied(command?'command-'+node.id:node.id)
    }catch{setFailed(node.id)}
    finally{setCopying('')}
  }
  return entries.map(entry=>{
    const {id,name,ip}=entry.node
    const visible=shown===id
    return <section key={id} className="ln-enrollment">
      <div className="split-line">
        <strong>{name}</strong><span className="sub">{ip}</span>
        <div className="feature-actions">
          <Tooltip>
            <TooltipTrigger render={<Button variant="ghost" size="icon"/>}
              aria-label={(visible?'隐藏':'显示')+' '+name+' 的管理地址'}
              aria-expanded={visible} onClick={()=>setShown(visible?'':id)}>
              {visible?<EyeOff/>:<Eye/>}
            </TooltipTrigger>
            <TooltipContent>{visible?'隐藏地址':'显示地址'}</TooltipContent>
          </Tooltip>
          <Tooltip>
            <TooltipTrigger render={<Button variant="ghost" size="icon" disabled={!!copying}/>}
              aria-label={'复制启动命令 '+name} onClick={()=>void copy(entry,true)}>
              {copied==='command-'+id?<Check/>:<Terminal/>}
            </TooltipTrigger>
            <TooltipContent>{copied==='command-'+id?'已复制命令':'复制启动命令（Linux / macOS）'}</TooltipContent>
          </Tooltip>
          <Button variant="secondary" disabled={!!copying} onClick={()=>void copy(entry)}
            aria-label={(copied===id?'已复制':'复制地址')+' '+name}>
            {copied===id?<Check/>:<Copy/>}{copied===id?'已复制':copying===id?'复制中…':'复制地址'}
          </Button>
        </div>
      </div>
      {failed===id&&<Alert variant="destructive"><CircleAlert/><AlertDescription>
        无法写入剪贴板，请点击显示按钮并手动复制该节点的地址。
      </AlertDescription></Alert>}
      {visible&&<Textarea readOnly spellCheck={false} aria-label={name+' 的管理地址'}
        value={entry.management_url} onFocus={event=>event.currentTarget.select()}/>}
    </section>
  })
}

const appearances = [
  {value:'system',label:'跟随系统',icon:Monitor},
  {value:'light',label:'浅色',icon:Sun},
  {value:'dark',label:'深色',icon:Moon},
] as const

function Appearance(){
  const {theme,dark}=useTheme()
  return <section className="block-section">
    <Header title="界面外观" help="偏好保存在当前浏览器中，同步到其他已打开的 LayerNet 页面。"/>
    <div className="settings-group">
      <div className="settings-row">
        <span id="appearance">颜色主题</span>
        <div className="split-line">
          <ToggleGroup className="select-group appearance-modes" aria-labelledby="appearance" value={[theme]} spacing={1}
            onValueChange={([next])=>{if(next)setTheme(next as Theme)}}>
            {appearances.map(({value,label,icon:Icon})=><ToggleGroupItem key={value} value={value}>
              <Icon aria-hidden/>{label}
            </ToggleGroupItem>)}
          </ToggleGroup>
          {theme==='system' && <span role="status" className="subtle">当前为{dark?'深色':'浅色'}</span>}
        </div>
      </div>
    </div>
  </section>
}

export function Operations({view,network,coordinator,refresh,importSession,section,eventFilter,onEventFilter,showDetail,viewEvents}:Props){
  if(view==='system'){
    if(section==='gateway')return <GatewaySettings/>
    if(section==='account')return <Account/>
    if(section==='maintenance')return <MaintenancePage/>
    return section==='appearance'?<Appearance/>:<ControllerStatus coordinator={coordinator} events={viewEvents}/>
  }
  if(view==='import')return <ImportPage importSession={importSession}/>
  if(section==='incidents')return <SystemEvents/>
  return network?<Activity network={network} key={section==='versions'?'versions':'events'} refresh={refresh}
    section={section} eventFilter={eventFilter} onEventFilter={onEventFilter} showDetail={showDetail}/>:null
}
