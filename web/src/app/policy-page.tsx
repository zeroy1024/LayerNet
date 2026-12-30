import {useRestoringList} from '@/hooks/use-list-history'
import type {ChangeNotice} from '@/lib/policy/deployment'
import type {WorkspaceLinks} from '@/lib/navigation'
import {deferred} from '@/components/deferred'
import {useEffect, useState, type ComponentType} from 'react'
import {keepPreviousData, useQuery} from '@tanstack/react-query'
import {CircleAlert} from 'lucide-react'
import {message, type Network, type Overview} from '@/api'
import type {Policy} from '@/policy'
import {policyOptions} from '@/queries/policy'
import {useTelemetry} from '@/queries/telemetry'
import {nodeInfo} from '@/lib/node-info'
import type {Scope} from '@/components/policy-scope'
import {Alert, AlertDescription, Button, Spinner} from '@/components/ui'

// The page code may arrive after the policy query. Locate the row only
// after that feature has actually mounted its table.
function policyView<Props extends {scope:Scope}>(load:()=>Promise<ComponentType<Props>>) {
  return deferred<Props>(async()=>{
    const Page=await load()
    return function LoadedPolicy(props:Props) {
      const {focus,unavailable}=props.scope
      const restoring=useRestoringList()
      useEffect(()=>{
        if (!focus || unavailable || restoring) return
        const row = document.querySelector('main [data-result=true], main [data-associated=true]')
        if (row) row.scrollIntoView({block:'center'})
        else document.getElementById('page-viewport')?.scrollTo(0,0)
      },[focus,unavailable,restoring])
      return <Page {...props}/>
    }
  })
}

const Forwarding = policyView(async()=>(await import('@/features/routing/forwarding')).Forwarding)
const Firewall = policyView(async()=>(await import('@/features/firewall/firewall')).Firewall)
const Vpn = policyView(async()=>(await import('@/features/vpn/vpn')).Vpn)
const SettingsPage = policyView(async()=>(await import('@/features/network/settings')).SettingsPage)

type PolicyView = 'routes' | 'services' | 'firewall' | 'vpn' | 'network'

export function PolicyPage({network, gateway, view, configure, onSuccess, enroll, overviewError, overviewFetching, retryOverview,
  section, links, focus, vpnNetwork}:{
  links:WorkspaceLinks
  section:string; focus?:string; vpnNetwork?:string
  overviewError?:string; overviewFetching:boolean; retryOverview:()=>void
  network:Network; view:PolicyView; configure:(id?:string)=>void
  gateway?:Overview['gateway']
  onSuccess:ChangeNotice; enroll:()=>void
}) {
  const {showDetail,openSection,openGateways,openVpnNetwork}=links
  const policy = useQuery({
    ...policyOptions(network),
    // Keep an open editor mounted so a newer version can invalidate its draft.
    placeholderData: keepPreviousData,
    refetchOnWindowFocus: false,
    retry:false,
  })
  const watchRoutes=view==='routes' && (section===''||section==='receive') && !!policy.data?.routes.some(r=>r.enabled)
  const showStats = watchRoutes || (view==='firewall' && !section) || (view==='vpn' && section!=='gateways') ||
    (view==='network' && section==='mesh' && network.nodes.some(n=>n.online && !n.observing))
  const telemetry = useTelemetry(network,showStats)
  // keepPreviousData stops providing a placeholder on error. Preserve the
  // current editor, scoped by the network + view key, even during a failed refresh.
  const [lastPolicy, setLastPolicy] = useState<Policy>()
  // A linked drawer captures its draft on mount. After a publish the cached
  // policy can still belong to the previous network revision. Wait only on
  // entry, never unmount an open draft on a later background refresh.
  const openingPolicy = view==='routes' && (section==='receive' || section==='consumers') && !lastPolicy &&
    (overviewFetching || !!overviewError || policy.isFetching || !policy.isSuccess || policy.isPlaceholderData)
  useEffect(() => {
    if (!openingPolicy && policy.isSuccess && !policy.isPlaceholderData) setLastPolicy(policy.data)
  }, [policy.data, policy.isSuccess, policy.isPlaceholderData, openingPolicy])
  const data = policy.data ?? lastPolicy
  const retryPolicy = () => { void policy.refetch() }
  const unavailable = overviewError ?? (policy.error ? message(policy.error) :
    policy.isPlaceholderData || !policy.data ? '正在读取网络配置…' : undefined)
  const feedback = overviewError ? null : policy.error
    ? <Alert variant="destructive"><CircleAlert/><AlertDescription>{unavailable} <Button variant="link" disabled={policy.isFetching} onClick={retryPolicy}>重试</Button></AlertDescription></Alert>
    : unavailable && <p className="loading-line" role="status"><Spinner aria-hidden/>{unavailable}</p>
  if (!data) return feedback
  if (openingPolicy) return feedback ?? <p className="loading-line" role="status"><Spinner aria-hidden/>正在读取网络配置…</p>
  const member = focus && network.nodes.find(n=>n.id===focus)
  const related = member && !((view==='routes'||view==='services'||view==='firewall')&&section) && view!=='network' && view!=='vpn' ? nodeInfo(network.nodes,data).get(member.id) : undefined
  const matches = related && (view==='firewall' ? related.firewallIds : view==='routes' ? related.routeIds : related.serviceIds)
  const resources=view==='firewall' && section==='objects'?data.firewall.objects??[]:
    section?undefined:view==='firewall'?data.firewall.rules:
    view==='routes'||view==='services'?data[view]:undefined
  const missing=focus && !matches && resources && !resources.some(item=>item.id===focus)
  const scope: Scope = {
    network, focus, matches, policy:data, stats:watchRoutes && (unavailable||telemetry.isError)?undefined:telemetry.data, statsPending:showStats && telemetry.isPending, onSuccess, enroll,
    unavailable, retryPolicy:overviewError ? retryOverview : policy.error && !policy.isFetching ? retryPolicy : undefined,
  }
  return <>
    {feedback}
    <div inert={!!unavailable} aria-busy={policy.isFetching}>
      {missing && !unavailable && <div className="related-scope">
        <span role="status">所选对象不存在或已移除。</span>
        <Button variant="link" onClick={()=>links.go(view,network.id,section||undefined)}>查看全部</Button>
      </div>}
      {member && matches && <div className="related-scope">
        <span>{member.name} · 关联 {matches.length} 条{view==='firewall'?'规则，已在完整匹配顺序中标出':''}</span>
        <Button variant="link" onClick={()=>links.go(view)}>{view==='firewall'?'取消标记':'查看全部'}</Button>
      </div>}
      {telemetry.error && showStats && <Alert variant="destructive"><CircleAlert/><AlertDescription>无法读取运行统计。{message(telemetry.error)}</AlertDescription></Alert>}
      {view === 'network' && <SettingsPage visit={(tab,key)=>links.go('network',network.id,tab,key)} showDetail={showDetail} scope={scope} gateway={gateway} configure={configure} section={section} openSection={openSection}/>}
      {(view === 'routes' || view === 'services') && <Forwarding scope={scope} kind={view} section={section}
        openSection={openSection} links={links}/>}
      {view === 'firewall' && <Firewall closeCheck={links.closeCheck} scope={scope} section={section} openSection={openSection}/>}
      {view === 'vpn' && <Vpn key={vpnNetwork ? 'network-'+vpnNetwork : section} scope={scope}
        section={section} openNode={id=>showDetail(id,'vpn')} openGateways={openGateways} networkId={vpnNetwork} openNetwork={openVpnNetwork}/>}
    </div>
  </>
}
