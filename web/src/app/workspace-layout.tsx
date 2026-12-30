import {useEffect,useState,type ReactNode} from 'react'
import {Circle, Ellipsis, Layers, LogOut, Moon, PanelLeftClose, PanelLeftOpen, Sun} from 'lucide-react'
import {expireSession,sessionGeneration} from '@/api/client'
import {message} from '@/api'
import {sessionApi} from '@/api/session'
import {useTheme} from '@/hooks/use-theme'
import {navigation,pageKey,standalone,type WorkspaceLocation,type WorkspaceLinks,type WorkspaceSearch as Search} from '@/lib/navigation'
import {
  Button, ScrollArea, Spinner, Tabs, TabsList, TabsTrigger, TabsContent,
  Sheet, SheetContent, SheetHeader, SheetTitle, SheetDescription, SheetTrigger,
  useToastManager, Tooltip, TooltipTrigger, TooltipContent,
} from '@/components/ui'
import {NetworkSwitcher} from './network-switcher'
import {WorkspaceSearch} from './workspace-search'
import {pageIcons} from './navigation-icons'

const pageViewport = () => document.getElementById('page-viewport')

export function WorkspaceLayout({search,location,links,ready,create,children,overlays}:{
  search:Search
  location:WorkspaceLocation
  links:WorkspaceLinks
  ready:boolean
  create:()=>void
  children:ReactNode
  overlays:ReactNode
}) {
  const {view,section,group,page,network,networks}=location
  const {go,entry,visit,switchNetwork,openVpnNetwork,showDetail}=links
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

  const syncAlerts = network?.nodes.filter(n=>!n.revoked && (n.state==='offline' || n.state==='error')).length ?? 0
  const degraded = network?.degraded??0
  const alertHint = [syncAlerts && syncAlerts+' 个节点离线或同步失败',degraded && degraded+' 条链路丢包超限'].filter(Boolean).join(' · ')
  useEffect(()=>{
    document.title = page.title + (network && !standalone(view)?' · '+network.name:'') + ' · LayerNet'
  },[view,page,network?.name])
  async function logout() {
    if (loggingOut) return
    const generation=sessionGeneration()
    setLoggingOut(true)
    try {
      await sessionApi.logout()
      expireSession(generation)
    } catch (error) {
      setLoggingOut(false)
      add({type:'error',title:'退出登录失败',description:message(error)})
    }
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
          {ready && <NetworkSwitcher networks={networks} selected={standalone(view)?undefined:network}
            choose={switchNetwork}
            act={action=>action==='create'?create():go(action)}/>}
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
                const Icon=pageIcons[item.pages[0].view]
                return <Tooltip key={item.label} disabled={!collapsed}>
                  <TooltipTrigger render={<Button variant="ghost" disabled={!target} focusableWhenDisabled={collapsed}/>}
                    delay={200} aria-label={item.label} data-divider={item.divider || undefined}
                    className={i>=4?'wide-nav':undefined} aria-current={group===item?'page':undefined}
                    aria-description={item.label==='活动' && alertHint || undefined}
                    onClick={()=>target && visit(target)}>
                    <Icon/><span className="rail-label">{item.label}</span>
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
              const Icon=pageIcons[item.pages[0].view]
              return <Button key={item.label} variant="ghost" aria-current={group===item?'page':undefined}
                aria-description={item.label==='活动' && alertHint || undefined}
                disabled={!target} onClick={()=>{setMore(false);if(target)visit(target)}}>
                <Icon/>{item.label}{item.label==='活动' && attention}
              </Button>
            })}
          </div></ScrollArea>
        </SheetContent>
      </Sheet>
      <main data-width={contentWidth}>
        <TabsContent value={pageKey(page)}>
          {children}
        </TabsContent>
      </main>
      {overlays}
    </Tabs>
  )
}
