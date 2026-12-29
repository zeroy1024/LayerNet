import type {ReviewFact} from './review'
import {TableAction} from '@/components/table-action'
import {EnableSwitch} from './confirm-action'
import { addressNumber as ipv4, privateAddress, routeCidrError, routeMappingError } from '@/lib/network-fields'
import { entranceRules } from '@/lib/firewall'
import {useState, type ReactNode} from 'react'
import { ArrowRight, ArrowRightLeft, ChevronRight, Plus, Route as RouteIcon, Search, Settings2, X } from 'lucide-react'
import { effectiveSettings, type Route, type Service } from '../policy'
import { activeBinding, vpnBindings, vpnOverlapError } from '@/lib/vpn'
import {
  Button, Checkbox, Empty, EmptyHeader, EmptyTitle, EmptyMedia, Field, FieldLabel, FieldDescription, HelpLabel, FieldError,
  Input, InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput, Label, Select, SelectTrigger, SelectValue, SelectContent, SelectItem,
  Table, TableHeader, TableHead, TableBody,
  TableRow, TableCell,
} from '@/components/ui'
import { State } from './status'
import { ForwardingOptions } from './forwarding-options'
import { Actions, ChooseNode, Header, lookup, PortField, Publish, upsert, type Scope, type Change } from './publish'
import {RouteDetail,RoutePreview} from './route-detail'
import {VpnReturnRow} from './vpn-return-route'
import {AssignmentFields} from './route-assignment'
import {routeAssignment,type Assignment} from '@/lib/route-assignment'
import {ReceiveEditor} from './route-receive'
import {ExitNodes,ExitPolicyEditor} from './exit-nodes'
import {prefixOf,recipients,updateRoute} from '@/lib/route-plan'
import '../resources.css'

type Entry = Service | Route
const protocols = {tcp:'TCP',udp:'UDP'}
const loopback = '127.0.0.1'
const wildcard = '0.0.0.0'

function bindScope(ip:string, virtualIp?:string) {
  if (ip===wildcard) return '全部接口'
  if (ip.startsWith('127.')) return '仅本机'
  return ip===virtualIp ? '虚拟网络' : '指定 IPv4'
}

function subnet(cidr:string) {
  const [address, bits] = cidr.split('/')
  const base = ipv4(address)
  if (base === undefined || !/^(0|[1-9]|[12]\d|3[0-2])$/.test(bits)) return ()=>false
  const size = 2 ** (32 - Number(bits))
  const start = Math.floor(base / size) * size
  return (ip:number | undefined)=>ip !== undefined && ip >= start && ip < start + size
}

function addressError(entry:Entry) {
  if ('cidr' in entry) return entry.cidr ? routeCidrError(entry.cidr,true) : ''
  const target = entry.target_ip.trim()
  if (target) {
    const ip = ipv4(target)
    if (ip===undefined || !privateAddress(ip)) return '请输入有效的私有 IPv4 地址。'
  }
  return ''
}

type ListProps = {
  scope:Scope;kind:'routes'|'services';openPath:(from:string,to:string)=>void
  openVpnNetwork:(id:string)=>void
}

export function Forwarding({section,openSection,...list}:ListProps & {
  section:string; openSection:(section:string)=>void
}) {
  const {scope,kind}=list
  if (kind==='services') return section==='socks5'
    ? <ForwardingOptions scope={scope} section={section}/>
    : <ForwardingList {...list}/>

  const exit=section==='exit' || section==='consumers'
  const linked=section==='receive' || section==='consumers'
  const settings=<PolicyActions scope={scope} exit={exit} linked={linked}
    closeLink={()=>openSection(exit?'exit':'')}/>
  return exit ? <ExitNodes scope={linked?{...scope,focus:undefined}:scope} settings={settings}/> :
    <ForwardingList {...list} settings={settings}/>
}

function PolicyActions({scope,exit,linked,closeLink}:{
  scope:Scope;exit:boolean;linked:boolean;closeLink:()=>void
}) {
  const [target,setTarget]=useState(linked ? scope.focus ?? 'defaults' : undefined)
  const node=scope.network.nodes.find(n=>n.id===target)
  const Editor=exit ? ExitPolicyEditor : ReceiveEditor
  const close=()=>{setTarget(undefined);if (linked) closeLink()}
  return <>
    <Button variant="secondary" onClick={()=>setTarget('defaults')}><Settings2/>策略设置</Button>
    {target && (target==='defaults' || node ?
      <Editor scope={scope} node={node} onTarget={setTarget} onClose={close}/> :
      <p role="alert" className="notice">找不到指定节点。<Button variant="link" onClick={close}>返回</Button></p>)}
  </>
}

function ForwardingList({scope,kind,openPath,openVpnNetwork,settings}:ListProps & {settings?:ReactNode}) {
  const [selected,setSelected]=useState<string>()
  const detail=scope.policy.routes.find(r=>r.id===selected)
  const {network, policy, enroll} = scope
  const [entry, setEntry] = useState<Entry>()
  const [assignment,setAssignment]=useState<Assignment>()
  const allocation=entry && 'cidr' in entry ?
    routeAssignment(updateRoute(policy,{...entry,name:entry.name.trim()}),entry,network.nodes,assignment) : undefined
  const draft=entry && 'target_ip' in entry ? save({
    ...entry,name:entry.name.trim(),bind_ip:entry.bind_ip.trim(),target_ip:entry.target_ip.trim(),
  }) : allocation?.draft
  const [action, setAction] = useState<Change & {route?:Route}>()
  const original = entry && policy[kind].find(item=>item.id===entry.id)
  const [search, setSearch] = useState('')
  const routing = kind === 'routes'
  const label = routing ? '路由' : '服务'
  const all: Entry[] = policy[kind]
  const scoped = all.filter(r=>!scope.matches || scope.matches.includes(r.id))
  const enabled = scoped.filter(item=>item.enabled)
  const owners = new Map(network.nodes.map(n=>[n.id,n]))
  // Node-scoped links refer to that node's published routes only. VPN return
  // routes are derived from enabled address pools, never edited as proxies.
  const pools=routing && !scope.matches ? policy.vpn_networks?.filter(v=>v.enabled) ?? [] : []
  const portals=new Map(policy.vpn.map(p=>[p.id,p]))
  const generated=pools.map(pool=>({
    pool,
    gateways:pool.portal_ids.flatMap(id=>{
      const portal=portals.get(id)
      return portal ? [{portal,node:owners.get(portal.node_id)}] : []
    }),
  }))
  const total=scoped.length+generated.length
  const pending = enabled.filter(item=>owners.get(item.node_id)?.state!=='applied').length
  const summary = [
    ...(generated.length ? ['手动配置 '+scoped.length,'系统生成 '+generated.length] : [
      '已启用 '+enabled.length,
      (routing?'网关节点 ':'监听节点 ')+new Set(enabled.map(item=>item.node_id)).size,
    ]),
    pending && pending+' 项待核对同步',
  ].filter(Boolean).join(' · ')
  const query = search.trim().toLowerCase()
  const queryIp = routing ? ipv4(query) : undefined
  const routes = policy.routes.map(route=>({route, contains:subnet(route.mapped_cidr ?? route.cidr)}))
  const targets = policy.services.map(item=>({item, ip:ipv4(item.target_ip)}))
  const gateway = network.nodes.find(node=>node.id === entry?.node_id)
  const overlap=(cidr?:string)=>entry?.enabled && cidr ? vpnOverlapError(policy,cidr) : ''
  const error = entry && (addressError(entry) || ('cidr' in entry ? overlap(entry.cidr) : ''))
  const mappingError = entry && 'cidr' in entry && (routeMappingError(entry.cidr,entry.mapped_cidr) || overlap(entry.mapped_cidr))
  const dynamic = !!network.client_dhcp
  const virtualRange = subnet(network.cidr)
  const virtualIp = gateway?.reserved_ip ?? gateway?.ip
  const service = entry && 'bind_ip' in entry ? entry : undefined
  const allowsVirtual = (id:string)=>!dynamic && !effectiveSettings(policy,id).advanced?.no_tun
  function bindAddressError(value:string) {
    const trimmed = value.trim()
    if (!trimmed) return ''
    const ip = ipv4(trimmed)
    if (ip===undefined || (trimmed!==wildcard && ((ip>>>24)===0 || (ip>>>24)>=224)))
      return '请填写 0.0.0.0 或有效的单播 IPv4 地址。'
    if (virtualRange(ip) && trimmed!==virtualIp) return '虚拟网段内只能绑定监听节点自己的虚拟 IP。'
    return ''
  }
  function serviceConflict(item:Entry) {
    if (!('bind_ip' in item)) return ''
    const bind = item.bind_ip.trim()
    const target = item.target_ip.trim()
    const virtual = virtualRange(ipv4(bind))
    if (dynamic && (virtual || virtualRange(ipv4(target))))
      return '客户端 DHCP 下，监听地址和目标地址都不能位于虚拟网段内。'
    if (virtual && !allowsVirtual(item.node_id)) return '绑定虚拟 IP 需要先启用监听节点的 TUN。'
    return ''
  }
  const bindError = service && bindAddressError(service.bind_ip)
  const conflict = service && !bindError && serviceConflict(service)
  const bindValue = service?.bind_ip.trim() ?? ''
  const bindStatus = bindValue && bindScope(bindValue,virtualIp)
  const entrance = service && virtualIp && !bindError && !conflict && service.bind_port &&
    allowsVirtual(service.node_id) && (bindValue===wildcard || bindValue===virtualIp)
    ? entranceRules(policy.firewall.rules,service,virtualIp,policy.firewall.objects) : null
  const bindNotice = !service || bindError || conflict || !bindValue ? '' :
    bindValue===wildcard ? '将监听所有 IPv4 接口，可能包含公网接口。请在宿主机防火墙中限制访问来源。' :
    bindValue===virtualIp ? '该端口将监听虚拟网络地址，请核对宿主机的来源限制。' :
    !bindValue.startsWith('127.') ? '请填写监听节点已有的 IPv4 地址，并在宿主机防火墙中限制访问来源。' : ''
  const vpnTargets = new Map<string,string>()
  for (const {client} of vpnBindings(policy).filter(activeBinding)) {
    vpnTargets.set(client.ip,client.name)
  }

  function targetInfo(value:string) {
    const ip = ipv4(value)
    if (ip === undefined) return '请输入完整的 IPv4 地址'
    const node = !dynamic && network.nodes.find(n=>n.ip === value)
    if (node) return '节点 · ' + node.name
    const route = routes.find(r=>r.route.enabled && r.contains(ip))?.route
    if (route) return `路由 · ${route.name} 经 ${lookup(network, route.node_id)}`
    if (vpnTargets.has(value)) return 'VPN 设备 · ' + vpnTargets.get(value)
    return ''
  }

  const words=query.split(/\s+/)
  const systemRows=generated.filter(({pool,gateways})=>{
    if (!query) return true
    if (queryIp!==undefined) return subnet(pool.cidr)(queryIp) || gateways.some(g=>g.node?.ip===query)
    const text=[pool.name,pool.cidr,'VPN 回程路由 系统生成 已启用',
      ...gateways.flatMap(({portal,node})=>[portal.name,node?.name,node?.ip])].join(' ').toLowerCase()
    return words.every(word=>text.includes(word))
  })
  const rows = scoped.filter(item => {
    if (!query) return true
    const node = owners.get(item.node_id)
    if ('cidr' in item && queryIp !== undefined)
      return subnet(item.cidr)(queryIp) || (item.mapped_cidr && subnet(item.mapped_cidr)(queryIp)) || node?.ip===query
    const terms = [item.name, node?.name, node?.ip, describe(item), item.enabled?'启用':'停用',
      'cidr' in item ? '' : bindScope(item.bind_ip,node?.reserved_ip ?? node?.ip),
      'cidr' in item ? '' : targetInfo(item.target_ip)]
    const text = terms.join(' ').toLowerCase()
    return words.every(word=>text.includes(word))
  })
  const matched=rows.length+systemRows.length

  function impact(next:Entry, remove = false) {
    if (!('cidr' in next)) return ''
    const before = policy.routes.find(r=>r.id === next.id)
    if (!before || (!remove && before.enabled === next.enabled && before.node_id === next.node_id &&
      before.cidr === next.cidr && before.mapped_cidr === next.mapped_cidr))
      return ''
    const oldRange = subnet(before.mapped_cidr ?? before.cidr)
    const newRange = subnet(next.mapped_cidr ?? next.cidr)
    const linked = targets.filter(t=>oldRange(t.ip) || (!remove && next.enabled && newRange(t.ip))).map(t=>t.item)
    if (!linked.length) return ''
    const names = linked.map(s=>s.name).join('、')
    const enabled = linked.filter(s=>s.enabled).length
    return `关联 ${linked.length} 个服务（${names}），其中 ${enabled} 个已启用。${enabled ? '变更可能影响已启用服务的访问。' : ''}转发目标保持不变。`
  }

  function edit(item:Entry) {
    setAssignment(undefined)
    setEntry(item)
  }

  function create() {
    const base = {
      id: crypto.randomUUID(), name:'', enabled:true, node_id:network.nodes[0].id,
    }
    edit(routing ? {...base, cidr:''} : {
      ...base, protocol:'tcp', bind_ip:loopback, bind_port:0, target_ip:'', target_port:0,
    })
  }

  function describe(item: Entry) {
    return 'cidr' in item ? item.cidr+(item.mapped_cidr?' → '+item.mapped_cidr:'') :
      `${item.protocol.toUpperCase()} · ${item.bind_ip}:${item.bind_port} → ${item.target_ip}:${item.target_port}`
  }
  function save(item: Entry) {
    return 'cidr' in item ?
      updateRoute(policy,item) :
      {...policy, services:upsert(policy.services, item)}
  }
  function facts(item:Entry, before?:Entry):ReviewFact[] {
    const node=lookup(network,item.node_id)
    const oldNode=before && lookup(network,before.node_id)
    const status=(value:Entry)=>value.enabled?'启用':'停用'
    const state:ReviewFact=['状态',status(item),before && status(before)]
    if ('cidr' in item) {
      const old=before && 'cidr' in before ? before : undefined
      return [
        ['网关节点',node,oldNode],
        ['通告网段',item.mapped_cidr || item.cidr,old && (old.mapped_cidr || old.cidr)],
        ['实际网段',item.mapped_cidr || old?.mapped_cidr ? item.cidr : undefined,old?.cidr],
        state,
      ]
    }
    const old=before && 'bind_ip' in before ? before : undefined
    return [
      ['监听节点',node,oldNode],
      ['协议',item.protocol.toUpperCase(),old?.protocol.toUpperCase()],
      ['监听地址',item.bind_ip+':'+item.bind_port,old && old.bind_ip+':'+old.bind_port],
      ['转发目标',item.target_ip+':'+item.target_port,old && old.target_ip+':'+old.target_port],
      state,
    ]
  }
  function requestChange(item: Entry, remove: boolean) {
    const title = (remove ? '删除' : item.enabled ? '停用' : '启用') + label
    const nextItem = {...item, enabled:!item.enabled}
    const impactText = impact(nextItem, remove)
    const change: Change & {route?:Route} = {
      title, danger:remove, stop:!remove && item.enabled,
      subject:item.name,
      facts:remove ? facts(item) : facts(nextItem,item),
      description: (remove ? '删除后无法撤销。' : 'target_ip' in item && item.enabled ? '停用后该端口将停止转发。' : '')+impactText,
      route:'cidr' in item ? nextItem as Route : undefined,
      draft:remove ? ('cidr' in item ? updateRoute(policy,item,true) : {...policy,services:policy.services.filter(x=>x.id!==item.id)}) :
        save(nextItem),
    }
    setAction(change)
  }

  return <>
    <Header title={routing ? '子网路由' : '端口转发'} count={total}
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
            const count='cidr' in item ? recipients(network.nodes,policy,item).length : 0
            const owner = <TableCell data-label={routing ? '网关节点' : '监听节点'}>
              <span className="policy-object">{node?.name ?? '节点已移除'}</span><small className="micro mono">{node?.ip}</small>
            </TableCell>
            return <TableRow key={item.id} data-result={scope.focus===item.id || undefined} className={item.enabled ? '' : 'muted-row'}>
              <TableCell data-label={label+'名称'} data-kind="title"><Button variant="ghost" className="row-label" aria-label={item.name} onClick={()=>'cidr' in item?setSelected(item.id):edit(item)}>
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
                </TableCell>
              </> : <>
                {owner}
                <TableCell data-label="监听地址"><span className="mono">{item.bind_ip}:{item.bind_port}</span>
                  <small className="micro">{bindScope(item.bind_ip,node?.reserved_ip ?? node?.ip)}</small>
                </TableCell>
                <TableCell data-label="转发目标">
                  <div className="forward-target"><ArrowRight aria-hidden/>
                    <div><span className="mono">{item.target_ip}:{item.target_port}</span>
                      <small className={'micro policy-object'+(target && !blocked?'':' policy-warning')}>
                        {blocked || target || '未匹配节点或启用的路由'}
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

    {detail && <RouteDetail scope={scope} route={detail} dismiss={()=>setSelected(undefined)}
      edit={()=>{setSelected(undefined);edit(detail)}} openPath={openPath}/>}
    {action && <Publish scope={scope} {...action} onClose={()=>setAction(undefined)}
      reviewDetails={action.route && <RoutePreview scope={scope} route={action.route} draft={action.draft} remove={action.danger}/>}/>}
    {entry && draft && <Publish scope={scope} title={(original ? '编辑' : '新增')+label}
      direct={!assignment && ((!original?.enabled && !entry.enabled) ||
        !!original && JSON.stringify({...entry,name:original.name})===JSON.stringify(original))}
      stop={original?.enabled && !entry.enabled}
      reviewDetails={'cidr' in entry && <RoutePreview scope={scope} route={entry} draft={draft}/>}
      disabled={!gateway || !!allocation?.error || !!error || !!mappingError || !!bindError || (!!service && !bindValue) || (entry.enabled && !!conflict)}
      subject={entry.name.trim()} facts={facts(entry,original)} description={impact(entry)}
      draft={draft} onClose={()=>setEntry(undefined)}>
      <Field><FieldLabel><span>{label+'名称'}</span>
        <Input required value={entry.name} maxLength={48} pattern=".*\S.*" placeholder={routing ? '例如 设计工坊' : '例如 Web 管理'}
          onChange={e=>setEntry({...entry,name:e.target.value})} /></FieldLabel></Field>
      {'protocol' in entry && <h3>服务入口</h3>}
      <ChooseNode value={entry.node_id} network={network} label={routing ? '网关节点' : '监听节点'}
        change={id=>{
          setEntry('bind_ip' in entry ? {...entry,node_id:id,bind_ip:virtualRange(ipv4(entry.bind_ip))?loopback:entry.bind_ip} : {...entry,node_id:id})
          if (assignment?.mode==='selected') setAssignment({...assignment,ids:assignment.ids.filter(key=>key!==id)})
        }} />
      {'cidr' in entry ? <>
        <Field data-invalid={!!error}>
          <HelpLabel htmlFor="route-cidr" label="目标网段" descriptionId="route-help" help="填写网关可访问的实际私有 IPv4 网段。"/>
          <Input id="route-cidr" value={entry.cidr} onChange={e=>setEntry({...entry,cidr:e.target.value.trim()})}
            aria-invalid={!!error} aria-describedby={error?'route-help route-error':'route-help'}
            required placeholder="例如 192.168.30.0/24" />
          {error && <FieldError id="route-error">{error}</FieldError>}
        </Field>
        <Label><Checkbox checked={entry.mapped_cidr!=null}
          onCheckedChange={on=>setEntry({...entry,mapped_cidr:on?'':undefined})}/>启用地址映射</Label>
        {entry.mapped_cidr!=null && <Field data-invalid={!!mappingError}><HelpLabel htmlFor="mapped-cidr" label="映射网段" descriptionId="mapping-usage" help="其他节点通过这个网段访问目标网段。前缀长度须与目标网段一致。"/>
          <Input id="mapped-cidr" required value={entry.mapped_cidr} onChange={e=>setEntry({...entry,mapped_cidr:e.target.value.trim()})}
            aria-invalid={!!mappingError} aria-describedby={mappingError?'mapping-usage mapping-error':'mapping-usage'}
            placeholder="例如 10.80.30.0/24" />
          {mappingError && <FieldError id="mapping-error">{mappingError}</FieldError>}
        </Field>}
      </> : <>
        <Field><FieldLabel htmlFor="service-protocol">传输协议</FieldLabel>
          <Select<Service['protocol']> value={entry.protocol} items={protocols}
            onValueChange={protocol=>{if(protocol)setEntry({...entry,protocol})}}>
            <SelectTrigger id="service-protocol"><SelectValue/></SelectTrigger>
            <SelectContent>{Object.entries(protocols).map(([id,name])=>
              <SelectItem value={id} key={id}>{name}</SelectItem>)}</SelectContent>
          </Select>
        </Field>
        <div className="two-cols">
          <Field data-invalid={!!bindError}>
            <HelpLabel htmlFor="service-bind" label="监听地址" descriptionId="bind-help"
                help={'支持 127.0.0.1、0.0.0.0、'+(virtualIp ?? '节点虚拟 IP')+' 或指定 IPv4。'}/>
            <Input id="service-bind" required autoCapitalize="none" spellCheck={false}
              value={entry.bind_ip} placeholder={'例如 '+loopback} aria-invalid={!!bindError}
              aria-describedby={['bind-help',bindError?'bind-error':bindStatus && 'bind-status',
                bindNotice && 'bind-notice'].filter(Boolean).join(' ')}
              onChange={e=>setEntry({...entry,bind_ip:e.target.value.trim()})} />
            {bindError ? <FieldError id="bind-error">{bindError}</FieldError> :
              bindStatus && <FieldDescription id="bind-status">{bindStatus}</FieldDescription>}
          </Field>
          <PortField label="监听端口" value={entry.bind_port} change={bind_port=>setEntry({...entry,bind_port})} />
        </div>
        {bindNotice && <p id="bind-notice" className="notice" role="status">{bindNotice}</p>}
        {entrance && <div className="notice-row wrap-anywhere">
          <strong>虚拟网入口 {virtualIp}:{entry.bind_port} · 默认{policy.firewall.default_action==='deny'?'拒绝':'允许'}</strong>
          {entrance.length>0 && <p>按来源依次匹配 · {entrance.map(r=>r.name+'（'+(r.action==='deny'?'拒绝':'允许')+'）').join('、')}</p>}
          <p>后端目标规则不会自动限制入口。请在访问检查中核对来源和端口。</p>
        </div>}
        {service && !entrance && bindValue && !bindError && !conflict &&
          <p className="notice">宿主机直连不经过 ET 防火墙。请在宿主机限制入口来源。</p>}
        <h3>转发目标</h3>
        <div className="two-cols">
          <Field data-invalid={!!error}><HelpLabel htmlFor="service-ip" label="目标 IPv4" help="目标按 IP 保存。节点更换地址后，需同步修改转发目标。" descriptionId="target-address-help"/>
            <Input id="service-ip" required autoCapitalize="none" spellCheck={false}
              value={entry.target_ip} placeholder="例如 192.168.1.10" aria-invalid={!!error}
              aria-describedby={error ? 'target-error' : 'target-address-help'+(entry.target_ip || dynamic?' target-help':'')}
              onChange={e=>setEntry({...entry,target_ip:e.target.value.trim()})} />
            {error && <FieldError id="target-error">{error}</FieldError>}
          </Field>
          <PortField label="目标端口" value={entry.target_port} change={target_port=>setEntry({...entry,target_port})} />
        </div>
        {conflict && <p className="notice" role="alert">{conflict}请调整配置或保持停用。</p>}
        {(entry.target_ip && !error || dynamic) && <div className="notice-row" id="target-help">
          {entry.target_ip && !error && <p aria-live="polite"><strong>{targetInfo(entry.target_ip)||'未匹配节点或已启用的路由，请核对目标地址。'}</strong></p>}
          {dynamic && <p>客户端 DHCP 下，仅支持转发到虚拟网段以外的私有 IPv4 地址。</p>}
        </div>}
      </>}
      {allocation && <AssignmentFields kind="route" {...allocation} change={setAssignment}/>}
      <Label><Checkbox checked={entry.enabled} onCheckedChange={enabled=>setEntry({...entry,enabled})}/>启用</Label>
      {'cidr' in entry && !allocation?.error && !error && !mappingError && <RoutePreview scope={scope} route={entry} draft={draft}/>}
    </Publish>}
  </>
}
