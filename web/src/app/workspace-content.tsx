import type {Deployment,ChangeNotice} from '@/lib/policy/deployment'
import {deferred,LoadingBoundary} from '@/components/deferred'
import {CircleAlert} from 'lucide-react'
import type {Overview} from '@/api'
import type {WorkspaceLocation,WorkspaceLinks,WorkspaceSearch} from '@/lib/navigation'
import type {ImportSession} from '@/features/import/use-import-session'
import {Alert,AlertDescription,Button,Spinner} from '@/components/ui'
import type {Modal} from './editor-target'
import {Networks} from '@/features/network/networks'
import {Nodes} from '@/features/nodes/nodes'
import {PolicyPage} from './policy-page'

const Activity=deferred(async()=>(await import('@/features/activity/activity')).Activity)
const SystemEvents=deferred(async()=>(await import('@/features/system/incidents')).SystemEvents)
const SystemPage=deferred(async()=>(await import('@/features/system/system')).SystemPage)
const ImportPage=deferred(async()=>(await import('@/features/import/import-page')).ImportPage)
const Connections = deferred(async()=>(await import('@/features/connections/connections')).Connections)

const NetworkOverview = deferred(async()=>(await import('@/features/overview/overview')).NetworkOverview)

export function WorkspaceContent({search,location,links,data,isFetching,isPending,overviewError,
  retryOverview,importSession,setModal,changed,refresh}:{
  search:WorkspaceSearch
  location:WorkspaceLocation
  links:WorkspaceLinks
  data?:Overview
  isFetching:boolean
  isPending:boolean
  overviewError?:string
  retryOverview:()=>void
  importSession:ImportSession
  setModal:(value:Modal)=>void
  changed:ChangeNotice
  refresh:(delivery?:Deployment)=>void
}) {
  const {view,section,page,network,networks,missing}=location
  const {go,showDetail,openPath,openVpnNetwork,replaceTopologyFocus}=links
  const gateway=data?.gateway
  const configure = (id:string, node?:string) => {
    const target = networks.find(n=>n.id===id)
    if (!target) return
    if (id !== network?.id) go(view,id)
    setModal({kind:'edit', network:target, node})
  }
  return <>
    {overviewError!==undefined && <div className="pb-5"><Alert variant="destructive"><CircleAlert/><AlertDescription>
      {overviewError}{data && ' 当前显示上次获取的数据。'}
      <Button variant="link" disabled={isFetching} onClick={retryOverview}>重试</Button>
    </AlertDescription></Alert></div>}
    {isPending && <div className="empty-state loading-line" role="status"><Spinner aria-hidden/>正在读取网络…</div>}
    {missing && <Alert variant="destructive" className="mb-4">
      <CircleAlert/><AlertDescription>所选网络不存在或已删除，请重新选择网络。
        <Button variant="link" onClick={()=>go('networks','')}>查看全部网络</Button>
      </AlertDescription>
    </Alert>}
    {data && (
      <>
        <LoadingBoundary fallback={<p className="loading-line" role="status"><Spinner aria-hidden/>正在读取{page.title}…</p>}>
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
          {network && view==='overview' && <NetworkOverview key={network.id} network={network} stale={!!overviewError} showDetail={showDetail}
            go={go} openPath={openPath} enroll={()=>setModal({kind:'enroll',network})}/>}
          {network && (view==='routes'||view==='services'||view==='firewall'||view==='vpn'||view==='network') &&
            <PolicyPage key={network.id+view+section+(search.focus??'')} overviewError={overviewError} overviewFetching={isFetching} retryOverview={retryOverview} view={view} network={network} onSuccess={changed}
              section={section} links={links} gateway={gateway} focus={search.focus} vpnNetwork={search.vpn_network}
              configure={id=>configure(network.id,id)} enroll={()=>setModal({kind:'enroll',network})}/>}
          {network && view==='connections' && <Connections network={network} inspect={showDetail} configure={id=>configure(network.id,id)}
            openResource={(kind,id)=>kind==='vpn'?openVpnNetwork(id):go('routes',network.id,undefined,id)}
            initialNode={search.focus} initialPeer={search.peer} section={section} openPath={openPath}
            selectNode={replaceTopologyFocus}/>}
          {network && view==='activity' && (section==='incidents' ? <SystemEvents key={network.id}/> :
            <Activity key={network.id+(section==='versions'?'versions':'events')+(search.focus??'')} network={network}
              focus={search.focus} clearFocus={()=>go('activity',network.id,search.section)}
              section={section} refresh={refresh} showDetail={showDetail} openPath={openPath} stale={!!overviewError}
              eventFilter={search.section==='alerts'?'alerts':search.section==='audit'?'audit':'events'}
              onEventFilter={next=>go('activity',network.id,next,search.focus)}/>)}
          {view==='import' && <ImportPage key={view} importSession={importSession}/>}
          {view==='system' && <SystemPage key={view} section={section} gateway={gateway}
            viewEvents={network?()=>go('activity',network.id,'incidents'):undefined}/>}
        </LoadingBoundary>
      </>
    )}
  </>
}
