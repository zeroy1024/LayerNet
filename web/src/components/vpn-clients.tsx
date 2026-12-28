import {useState} from 'react'
import {ChevronRight, Circle, KeyRound, Laptop, Search, X} from 'lucide-react'
import type {Portal, VpnClient, VpnNetwork} from '../policy'
import {portalLimit, portalLoads, vpnBindings, vpnStates} from '@/lib/vpn'
import {
  Button, Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle,
  InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput, Label,
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue, Switch,
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from '@/components/ui'
import {Header, Publish, upsert, useQuickPublish, type Change, type Scope} from './publish'
import {portalLabel, type OpenVpnNetwork} from './vpn-networks'
import {Profile, profileUnavailable, vpnStateName} from './vpn-profile'

type Filter = 'all' | 'online' | 'inactive' | 'disabled'
const filters: Record<Filter, string> = {
  all: '全部状态',
  online: '在线',
  inactive: '离线或未上报',
  disabled: '已停用',
}

type ClientEntry = {
  client: VpnClient
  group?: VpnNetwork
  portal?: Portal
  state: ReturnType<ReturnType<typeof vpnStates>>
}

export function VpnClients({scope, openNetwork, openGateways, openPortal}: {
  scope: Scope
  openNetwork: OpenVpnNetwork
  openGateways: (focus?: string) => void
  openPortal: (id: string) => void
}) {
  const {network, policy} = scope
  const [search, setSearch] = useState('')
  const [filter, setFilter] = useState<Filter>('all')
  const [profile, setProfile] = useState<VpnClient>()
  const quickPublish = useQuickPublish(scope)

  const groups = policy.vpn_networks ?? []
  const portals = new Map(policy.vpn.map(p => [p.id, p]))
  const clientState = vpnStates(scope)
  const loads = portalLoads(vpnBindings(policy))

  const all: ClientEntry[] = [
    ...groups.flatMap(group => group.clients.map(client => {
      const portal = client.portal_id ? portals.get(client.portal_id) : undefined
      return {client, group, portal, state: clientState(group, client)}
    })),
    ...policy.vpn.flatMap(portal => portal.clients.map(client => ({
      client, portal, state: clientState(portal, client),
    }))),
  ]

  const onlineCount = all.filter(item => item.state === 'online').length
  const unknownCount = all.filter(item => item.state===undefined || item.state==='unknown').length
  const disabledCount = all.filter(item => !item.client.enabled || (item.group && !item.group.enabled) || (item.portal && !item.portal.enabled)).length

  const query = search.trim().toLowerCase()
  const matchesFilter = (item: ClientEntry, f: Filter) => {
    if (f === 'all') return true
    const off = !item.client.enabled || (!!item.group && !item.group.enabled) || (!!item.portal && !item.portal.enabled)
    if (f === 'disabled') return off
    if (f === 'online') return !off && item.state === 'online'
    return !off && item.state !== 'online'
  }
  const searched = all.filter(item => !query || [
    item.client.name,
    item.client.ip,
    item.group?.name ?? '主网直连',
    item.group?.cidr ?? network.cidr,
    item.portal ? portalLabel(network, item.portal) : '',
  ].join(' ').toLowerCase().includes(query))
  const rows = searched.filter(item => matchesFilter(item, filter))

  function toggleClient(item: ClientEntry) {
    const next = {...item.client, enabled: !item.client.enabled}
    const draft = item.group
      ? {...policy, vpn_networks: upsert(groups, {...item.group, clients: upsert(item.group.clients, next)})}
      : item.portal
        ? {...policy, vpn: upsert(policy.vpn, {...item.portal, clients: upsert(item.portal.clients, next)})}
        : policy
    const change: Change = {
      title: (item.client.enabled ? '停用' : '启用') + ' VPN 终端',
      description: [item.group?.name ?? '主网直连', item.client.name, item.client.ip, next.enabled ? '启用' : '停用'].join(' · '),
      draft,
    }
    void quickPublish.run(item.client.id, change)
  }

  const note = query || filter !== 'all'
    ? '匹配 ' + rows.length + ' / ' + all.length + ' 台终端'
    : all.length
      ? '在线 ' + (unknownCount && !onlineCount?'—':onlineCount) + (unknownCount ? scope.statsPending?' · 正在读取…':' · 未知 '+unknownCount : '') + ' · 已停用 ' + disabledCount
      : undefined

  return <section className="block-section vpn-section">
    <Header title="接入终端" count={all.length} note={note} help="包含所有 VPN 网络及主网直连的 WireGuard 终端设备。">
      {all.length > 0 && <>
        <InputGroup className="resource-search">
          <InputGroupAddon align="inline-start"><Search aria-hidden/></InputGroupAddon>
          <InputGroupInput aria-label="搜索接入终端" placeholder="名称、IP、网络或网关" value={search}
            onChange={e => setSearch(e.target.value)}/>
          {search && <InputGroupAddon align="inline-end"><InputGroupButton size="icon-sm" aria-label="清空终端搜索"
            onClick={() => setSearch('')}><X/></InputGroupButton></InputGroupAddon>}
        </InputGroup>
        <Select<Filter> value={filter} items={filters} onValueChange={next => { if (next) setFilter(next) }}>
          <SelectTrigger aria-label="终端状态"><SelectValue/></SelectTrigger>
          <SelectContent>{(Object.keys(filters) as Filter[]).map(id =>
            <SelectItem key={id} value={id}>{filters[id]} <small className="ml-auto tabular-nums">{searched.filter(item => matchesFilter(item, id)).length}</small></SelectItem>
          )}</SelectContent>
        </Select>
      </>}
    </Header>
    {!all.length ? <Empty>
      <EmptyHeader>
        <EmptyMedia variant="icon"><Laptop/></EmptyMedia>
        <EmptyTitle>还没有 VPN 接入终端</EmptyTitle>
        <EmptyDescription>请先进入 VPN 网络，关联接入网关后添加终端设备。</EmptyDescription>
      </EmptyHeader>
      <Button variant="secondary" onClick={() => openNetwork()}>前往 VPN 网络<ChevronRight/></Button>
    </Empty> : <div className="table-wrap features-table">
      <Table aria-label="VPN 接入终端" className="policy-list">
        <TableHeader><TableRow>
          <TableHead>终端名称</TableHead>
          <TableHead>虚拟 IP</TableHead>
          <TableHead>所属网络</TableHead>
          <TableHead>接入网关</TableHead>
          <TableHead>连接状态</TableHead>
          <TableHead>接入权限</TableHead>
          <TableHead>操作</TableHead>
        </TableRow></TableHeader>
        <TableBody>
          {rows.map(item => {
            const {client, group, portal, state} = item
            const reason = profileUnavailable(scope, portal, client, group)
            const atCapacity = !client.enabled && !!portal && (loads.get(portal.id) ?? 0) >= portalLimit
            const openTarget = () => group ? openNetwork(group.id, client.id) : portal && openPortal(portal.id)
            return <TableRow key={client.id} className={client.enabled ? '' : 'muted-row'}>
              <TableCell data-label="终端名称" data-kind="title">
                <Button variant="ghost" className="row-label" onClick={openTarget}>
                  <strong className="resource-name">{client.name}</strong><ChevronRight className="muted"/>
                </Button>
              </TableCell>
              <TableCell data-label="虚拟 IP" className="mono">{client.ip}</TableCell>
              <TableCell data-label="所属网络">
                {group ? <Button variant="link" onClick={() => openNetwork(group.id)}>
                  {group.name}
                </Button> : <span className="pill">主网直连</span>}
              </TableCell>
              <TableCell data-label="接入网关">
                {portal ? <Button variant="link" onClick={() => openGateways(portal.node_id)}>
                  {portalLabel(network, portal)}{!portal.enabled ? ' · 停用' : ''}
                </Button> : <span className="muted">未关联</span>}
              </TableCell>
              <TableCell data-label="连接状态">
                <span className={'status ' + (state === 'online' ? 'green' : state === 'error' ? 'red' : state === 'connecting' ? 'blue' : 'muted')}>
                  {state && <Circle aria-hidden className="dot"/>}
                  {state ? vpnStateName[state] : state === null ? '—' : scope.statsPending ? '正在读取…' : '暂无上报'}
                </span>
              </TableCell>
              <TableCell data-label="接入权限">
                <Label className="status">
                  <Switch aria-label={'终端开关 ' + client.name}
                    disabled={atCapacity || quickPublish.busyId === client.id}
                    checked={client.enabled} onCheckedChange={() => toggleClient(item)}/>
                  {client.enabled ? '启用' : '停用'}
                </Label>
                {atCapacity && <small className="micro">网关已满</small>}
              </TableCell>
              <TableCell data-label="操作" data-kind="actions">
                <div className="entity-actions">
                  <Button variant="link" disabled={!!reason || !!scope.unavailable}
                    aria-describedby={reason ? 'vpn-client-disabled-' + client.id : undefined}
                    onClick={() => setProfile(client)}>
                    <KeyRound/>配置文件
                  </Button>
                  <Button variant="link" onClick={openTarget}>详情<ChevronRight/></Button>
                </div>
                {reason && <small id={'vpn-client-disabled-' + client.id} className="micro">{reason}</small>}
              </TableCell>
            </TableRow>
          })}
          {!rows.length && <TableRow><TableCell colSpan={7}>
            <p className="py-6 text-center muted">
              <span role="status">没有匹配的接入终端</span>{' '}
              <Button variant="link" onClick={() => { setSearch(''); setFilter('all') }}>清除筛选</Button>
            </p>
          </TableCell></TableRow>}
        </TableBody>
      </Table>
    </div>}
    {profile && <Profile scope={scope} client={profile} close={() => setProfile(undefined)}/>}
    {quickPublish.fallback && <Publish scope={scope} {...quickPublish.fallback} initialPreview={quickPublish.fallback.preview}
      onClose={quickPublish.clearFallback}/>}
  </section>
}
