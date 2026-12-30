import {expireSession, sessionGeneration} from '@/api/client'
import { lazy, Suspense, useEffect, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useTheme } from '@/lib/theme'
import { Circle, CircleAlert, Ellipsis, Layers, LogOut, Moon, PanelLeftClose, PanelLeftOpen, Sun } from 'lucide-react'
import { locationFor, navigation, pageKey, standalone, type Page, type View } from '@/lib/navigation'
import { NetworkSwitcher } from '@/components/network-switcher'
import { WorkspaceSearch } from '@/components/workspace-search'
import { api, message, request, type Network, type Overview } from '@/api'
import { ImportResult, Operations, useImportSession } from '@/features/system/operations'
import { Networks, Nodes } from '@/features/nodes/lists'
import {
  Alert, AlertDescription, Button, ScrollArea, Spinner, Tabs, TabsList, TabsTrigger, TabsContent,
  Sheet, SheetContent, SheetHeader, SheetTitle, SheetDescription, SheetTrigger, useToastManager, Tooltip, TooltipTrigger, TooltipContent,
} from '@/components/ui'
import type {WorkspaceProps} from '@/App'
import {PolicyPage} from './policy-page'

const CreateNetwork = lazy(() => import('@/features/nodes/create').then(m=>({default:m.CreateNetwork})))
const CreateNode = lazy(() => import('@/features/nodes/create').then(m=>({default:m.CreateNode})))
const ConfirmAction = lazy(() => import('@/features/nodes/create').then(m=>({default:m.ConfirmAction})))
const EditConfig = lazy(() => import('@/features/nodes/config').then(m=>({default:m.EditConfig})))
const Connections = lazy(() => import('@/features/connections/connections').then(m=>({default:m.Connections})))

type Modal =
  | {kind: 'create'}
  | {kind: 'edit'|'enroll'|'remove'; network: Network; node?: string}
  | {kind: 'revoke'; network: Network; node: string}

const NetworkOverview = lazy(()=>import('@/features/overview/overview').then(m=>({default:m.NetworkOverview})))

const pageViewport = () => document.getElementById('page-viewport')

export function Workspace({search,router}:WorkspaceProps) {
  // Switching the focused node should keep Back pointed at the page we came from.
  function replaceTopologyFocus(network:string,focus?:string) {
    void router.navigate({to:'/',replace:true,search:{view:'connections',network,section:'topology',focus:focus||undefined}})
  }

  const cache = useQueryClient()
  const [modal, setModal] = useState<Modal>()
  const importSession = useImportSession()
  const [loggingOut,setLoggingOut] = useState(false)
  const {dark,toggle,label:title}=useTheme()
  const {add} = useToastManager()
  const [more, setMore] = useState(false)
  const [collapsed, setCollapsed] = useState(false)
  useEffect(() => {
    const desktop = window.matchMedia('(min-width: 761px)')
    const reset = () => {
      if (desktop.matches) setMore(false)
      else setCollapsed(false)
    }
    desktop.addEventListener('change', reset)
    return () => desktop.removeEventListener('change', reset)
  }, [])
  useEffect(() => {
    const viewport = pageViewport()
    // Keep Page Up/Down working on entry, without stealing focus from a control.
    if (document.activeElement===document.body) viewport?.focus({preventScroll:true})
    if (!search.focus || search.view==='connections') viewport?.scrollTo(0,0)
  }, [search.view, search.network, search.section, search.vpn_network, search.focus, search.detail])

  const overview = useQuery({
    queryKey: ['networks'],
    queryFn: api.list,
    retry: false,
    refetchInterval: 10_000,
  })
  const networks = overview.data?.networks ?? []
  const network = search.network ? networks.find(n => n.id === search.network) : networks[0]
  const missing = !!overview.data && !!search.network && !network && !standalone(search.view)
  // Retain the original reference through the exit animation, but never let
  // a missing target silently turn a node edit into a network edit.
  const editor = modal && modal.kind !== 'create' ? modal : undefined
  const liveNetwork = editor && networks.find(n => n.id === editor.network.id)
  const liveNode = editor?.node ? liveNetwork?.nodes.find(n => n.id === editor.node) : undefined
  const editing = liveNetwork ?? editor?.network
  const node = liveNode ?? editor?.network.nodes.find(n => n.id === editor.node)
  const retryOverview = () => { void overview.refetch() }
  const overviewError = overview.error ? message(overview.error) : undefined
  const targetState = {
    unavailable: overviewError ?? (editor && (!liveNetwork || (editor.node && !liveNode))
      ? '该网络或节点已移除，请关闭后重新选择。' : undefined),
    retryOverview,
  }
  const view = !network && !missing && !standalone(search.view) ? 'networks' : search.view
  const {group,page} = locationFor(view,search.vpn_network ? undefined : search.section)
  const section = view==='routes' && (search.section==='receive'||search.section==='consumers')
    ? search.section : page.section ?? ''
  const gateway = overview.data?.gateway
  const go = (next:View, id = network?.id ?? '', panel?:string, focus?:string, peer?:string) =>
    void router.navigate({to:'/',search:{view:next,network:id,section:panel,focus,peer}})
  const visit = (target:Page) => go(target.view,network?.id,target.section)
  const entry = (item:typeof group) => !network && item.pages[0].view==='overview'
    ? locationFor('networks').page : item.pages.find(p=>network || standalone(p.view))
  const showDetail = (detail?:string,section?:string) => void router.navigate({to:'/',search:{
    view:'nodes',network:network?.id ?? '',section,detail,
  }})
  const openPath = (from:string,to:string) => go('connections',network?.id,'path',from,to)
  const syncAlerts = network?.nodes.filter(n=>!n.revoked && (n.state==='offline' || n.state==='error')).length ?? 0
  const degraded = network?.degraded??0
  const alertHint = [syncAlerts && syncAlerts+' 个节点离线或同步失败',degraded && degraded+' 条链路丢包超限'].filter(Boolean).join(' · ')
  useEffect(()=>{
    document.title = page.title + (network && !standalone(view)?' · '+network.name:'') + ' · LayerNet'
  },[view,page,network?.name])
  const openVpnNetwork = (vpn_network?:string,focus?:string) =>
    void router.navigate({to:'/',search:{view:'vpn',network:network?.id ?? '',vpn_network,focus}})
  const openGateways = (focus?:string) => go('vpn', network?.id ?? '', 'gateways', focus)
  const close = () => setModal(active => active === modal ? undefined : active)
  const refresh = () => cache.invalidateQueries({predicate: q=>q.queryKey[0]!=='preview'})
  async function logout() {
    if (loggingOut) return
    const generation=sessionGeneration()
    setLoggingOut(true)
    try {
      await request('/logout','POST')
      expireSession(generation)
    } catch (error) {
      setLoggingOut(false)
      add({type:'error',title:'退出登录失败',description:message(error)})
    }
  }
  const changed = (text:string) => {
    add({title:text, type:'success'})
    void cache.invalidateQueries({queryKey:['networks']})
    if (network) for (const key of ['events','stats']) {
      void cache.invalidateQueries({queryKey:[key,network.id]}, {cancelRefetch:false})
    }
  }
  const created = (createdNetwork: Network) => {
    // The create response is authoritative. Don't resolve its route against
    // the pre-create list or navigate later from a delayed refresh.
    cache.setQueryData<Overview>(['networks'], current =>
      !current || current.networks.some(item => item.id === createdNetwork.id)
        ? current : {...current,networks:[...current.networks,createdNetwork]})
    go('nodes',createdNetwork.id)
    retryOverview()
  }
  const configure = (id:string, node?:string) => {
    const target = networks.find(n=>n.id===id)
    if (!target) return
    if (id !== network?.id) go(view,id)
    setModal({kind:'edit', network:target, node})
  }
  const attention = alertHint && <Circle aria-hidden className="attention"/>
  const railAction = collapsed ? '展开侧栏' : '收起侧栏'
  const contentWidth = view==='connections' && (section==='topology' || section==='matrix') ? 'full'
    : view==='network' || view==='system' ? 'settings' : undefined

  return (
    <Tabs className="workspace" data-single-view={group.pages.length===1 || undefined} value={pageKey(page)} onValueChange={value=>{
      const target=group.pages.find(p=>pageKey(p)===value)
      if (target) visit(target)
    }}>
      <header className="topbar">
        <div className="workspace-identity">
          <Button variant="ghost" className="brand" onClick={() => go(network?'overview':'networks')} aria-label="LayerNet">
            <Layers className="brand-mark"/><span>LayerNet</span>
          </Button>
          {overview.data && <NetworkSwitcher networks={networks} selected={standalone(view)?undefined:network}
            choose={id=>go(standalone(view)?'overview':view,id,standalone(view)?undefined:section)}
            act={action=>action==='create'?setModal({kind:'create'}):go(action)}/>}
        </div>
        <ScrollArea className="tab-scroll" viewport={<div tabIndex={-1}/>}>
          <TabsList variant="line" aria-label={group.label+'视图'}>
            {group.pages.map(p=><TabsTrigger key={pageKey(p)} value={pageKey(p)} aria-label={p.title}
              onClick={p===page && (search.detail || search.vpn_network || search.focus || (search.section ?? '') !== (p.section ?? '')) ? ()=>visit(p):undefined}
              disabled={!network && !standalone(p.view)}>
              {p.title}
            </TabsTrigger>)}
          </TabsList>
        </ScrollArea>
        <div className="utilities">
          <WorkspaceSearch network={network} networks={networks} go={go} openVpnNetwork={openVpnNetwork}
            inspect={showDetail}/>
          <Tooltip>
            <TooltipTrigger render={<Button variant="ghost" size="icon"/>} onClick={toggle} aria-label={title}>
              {dark ? <Sun /> : <Moon />}
            </TooltipTrigger>
            <TooltipContent>{title}</TooltipContent>
          </Tooltip>
          <Tooltip>
            <TooltipTrigger render={<Button variant="ghost" size="icon" disabled={loggingOut}/>}
              aria-label="退出登录" aria-busy={loggingOut} onClick={logout}>
              {loggingOut ? <Spinner aria-hidden/> : <LogOut/>}
            </TooltipTrigger>
            <TooltipContent>退出登录</TooltipContent>
          </Tooltip>
        </div>
      </header>
      <Sheet open={more} onOpenChange={setMore}>
        <nav className="rail" aria-label="控制面" data-collapsed={collapsed || undefined}>
          <ScrollArea className="rail-scroll" viewport={<div id="workspace-nav-links"/>}>
            <div className="rail-links">
              {navigation.map((item,i) => {
                const target=entry(item)
                return <Tooltip key={item.label} disabled={!collapsed}>
                  <TooltipTrigger render={<Button variant="ghost" disabled={!target} focusableWhenDisabled={collapsed}/>}
                    delay={200} aria-label={item.label} data-divider={item.divider || undefined}
                    className={i>=4?'wide-nav':undefined} aria-current={group===item?'page':undefined}
                    aria-description={item.label==='活动' && alertHint || undefined}
                    onClick={()=>target && visit(target)}>
                    <item.icon/><span className="rail-label">{item.label}</span>
                    {item.label==='活动' && attention}
                  </TooltipTrigger>
                  <TooltipContent side="right">{item.label}</TooltipContent>
                </Tooltip>
              })}
            </div>
          </ScrollArea>
          <Tooltip disabled={!collapsed}>
            <TooltipTrigger render={<Button variant="ghost" className="rail-toggle"/>}
              aria-label={railAction} aria-expanded={!collapsed} aria-controls="workspace-nav-links"
              onClick={()=>setCollapsed(value=>!value)}>
              {collapsed ? <PanelLeftOpen/> : <PanelLeftClose/>}
              <span className="rail-label">{railAction}</span>
            </TooltipTrigger>
            <TooltipContent side="right">{railAction}</TooltipContent>
          </Tooltip>
          <SheetTrigger render={<Button variant="ghost" className="more-nav" />}
            data-active={navigation.slice(4).includes(group) || undefined}>
            <Ellipsis/>更多{attention}
          </SheetTrigger>
        </nav>
        <SheetContent side="bottom" className="mobile-menu">
          <SheetHeader>
            <SheetTitle>更多功能</SheetTitle>
            <SheetDescription className="sr-only">网络配置与控制面管理</SheetDescription>
          </SheetHeader>
          <ScrollArea><div className="nav-grid">
            {navigation.slice(4).map(item=>{
              const target=entry(item)
              return <Button key={item.label} variant="ghost" aria-current={group===item?'page':undefined}
                aria-description={item.label==='活动' && alertHint || undefined}
                disabled={!target} onClick={()=>{setMore(false);if(target)visit(target)}}>
                <item.icon/>{item.label}{item.label==='活动' && attention}
              </Button>
            })}
          </div></ScrollArea>
        </SheetContent>
      </Sheet>
      <main data-width={contentWidth}>
        <TabsContent value={pageKey(page)}>
        {overview.error && <div className="pb-5"><Alert variant="destructive"><CircleAlert/><AlertDescription>
          {message(overview.error)}{overview.data && ' 当前显示上次获取的数据。'}
          <Button variant="link" disabled={overview.isFetching} onClick={retryOverview}>重试</Button>
        </AlertDescription></Alert></div>}
        {overview.isPending && <div className="empty-state loading-line" role="status"><Spinner aria-hidden/>正在读取网络…</div>}
        {missing && <Alert variant="destructive" className="mb-4">
          <CircleAlert/><AlertDescription>所选网络不存在或已删除，请重新选择网络。
            <Button variant="link" onClick={()=>go('networks','')}>查看全部网络</Button>
          </AlertDescription>
        </Alert>}
        {overview.data && (
          <>
            {view==='networks' && <Networks networks={networks} current={network} select={n => go('overview',n.id)}
              importNetwork={()=>go('import')} remove={n=>setModal({kind:'remove',network:n})} openResource={go}
              create={() => setModal({kind: 'create'})} configure={n => go('network',n.id,'general')} />}
            {network && view==='nodes' && <Nodes key={network.id+(search.section??'')+(search.focus??'')} focus={search.focus} network={network} allNetworks={()=>go('networks')}
              detail={search.detail} showDetail={showDetail} gateway={gateway}
              openVpnNetwork={openVpnNetwork} vpnFocus={search.section==='vpn'} overviewError={overviewError} retryOverview={retryOverview}
              initialStatus={search.section==='pending'?'waiting':undefined}
              onSuccess={changed}
              openResource={(target,id,member,panel)=>target==='vpn'?go('vpn',id,'gateways',member):go(target,id,panel,member)}
              create={() => setModal({kind: 'enroll', network})}
              rotate={n=>setModal({kind:'enroll',network,node:n.id})}
              revoke={n=>setModal({kind:'revoke',network,node:n.id})}
              remove={n=>setModal({kind:'remove',network,node:n.id})}
              open={n => configure(network.id,n.id)} />}
            <Suspense fallback={<p className="loading-line" role="status"><Spinner aria-hidden/>正在读取{page.title}…</p>}>
              {network && view==='overview' && <NetworkOverview key={network.id} network={network}
                go={go} openPath={openPath} enroll={()=>setModal({kind:'enroll',network})}/>}
              {network && (view==='routes'||view==='services'||view==='firewall'||view==='vpn'||view==='network') &&
                <PolicyPage key={network.id+view+section+(search.focus??'')} overviewError={overviewError} overviewFetching={overview.isFetching} retryOverview={retryOverview} view={view} network={network} onSuccess={changed}
                  section={section} openSection={panel=>view==='routes'
                    ? void router.navigate({to:'/',replace:true,search:{view,network:network.id,section:panel||undefined}})
                    : go(view,network.id,panel||undefined)} openPath={openPath} gateway={gateway} focus={search.focus} clearFocus={()=>go(view)} showDetail={showDetail}
                  vpnNetwork={search.vpn_network} openVpnNetwork={openVpnNetwork} openGateways={openGateways}
                  configure={id=>configure(network.id,id)} enroll={()=>setModal({kind:'enroll',network})}/>}
              {network && view==='connections' && <Connections network={network} inspect={showDetail} configure={id=>configure(network.id,id)}
                openResource={(kind,id)=>kind==='vpn'?openVpnNetwork(id):go('routes',network.id,undefined,id)}
                initialNode={search.focus} initialPeer={search.peer} section={section} openPath={openPath}
                selectNode={id=>replaceTopologyFocus(network.id,id)}/>}
              {((view==='activity' && network)||view==='import'||view==='system') &&
                <Operations key={view==='activity' ? view + network?.id : view} view={view} network={network}
                  section={section}
                  viewEvents={network?()=>go('activity',network.id,'incidents'):undefined}
                  eventFilter={search.section==='alerts'?'alerts':search.section==='audit'?'audit':'events'}
                  onEventFilter={next=>go('activity',network?.id,next)}
                  showDetail={showDetail}
                  gateway={gateway} refresh={refresh} importSession={importSession}/>}
            </Suspense>
          </>
        )}
        </TabsContent>
      </main>
      <ImportResult importSession={importSession}/>
      <Suspense fallback={<p className="sr-only" role="status">正在加载操作面板…</p>}>
        {modal?.kind === 'create' && <CreateNetwork onClose={close} onSuccess={created} />}
        {editing && editor?.kind==='enroll' && <CreateNode {...targetState} network={editing} rotate={node} onClose={close} onSuccess={retryOverview} />}
        {editing && editor?.kind==='revoke' && node && <ConfirmAction {...targetState} revoke network={editing} node={node} onClose={close} onSuccess={changed}/>}
        {editing && editor?.kind==='remove' && <ConfirmAction {...targetState} network={editing} node={node} onClose={close}
          onVisit={target=>void router.navigate({to:'/',search:{network:editing.id,...target}})} onSuccess={text=>{
          changed(text)
          if (node && node.id===search.detail && editing.id===network?.id) showDetail()
          else if (!node && editing.id===network?.id) go('networks','')
        }}/>}
        {editing && editor?.kind==='edit' && (
          <EditConfig {...targetState} network={editing} node={node} onClose={close} onSuccess={changed} />
        )}
      </Suspense>
    </Tabs>
  )
}
