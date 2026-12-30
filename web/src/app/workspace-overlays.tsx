import type {ChangeNotice} from '@/lib/policy/deployment'
import {deferred,LoadingBoundary} from '@/components/deferred'
import type {Network} from '@/api'
import type {Navigate,WorkspaceSearch,WorkspaceLocation,WorkspaceLinks} from '@/lib/navigation'
import type {ImportSession} from '@/features/import/use-import-session'
import {editorTarget,type Modal} from './editor-target'

const ImportDialog = deferred(async()=>(await import('@/features/import/import-dialog')).ImportDialog,
  props=>props.importSession.setReview(undefined))
const CreateNetwork = deferred(async()=>(await import('@/features/network/create-network')).CreateNetwork,props=>props.onClose())
const CreateNode = deferred(async()=>(await import('@/features/nodes/enroll')).CreateNode,props=>props.onClose())
const RemoveOrRevoke = deferred(async()=>(await import('@/features/nodes/remove-or-revoke')).RemoveOrRevoke,props=>props.onClose())
const EditConfig = deferred(async()=>(await import('@/features/nodes/config')).EditConfig,props=>props.onClose())

export function WorkspaceOverlays({search,location,links,navigate,modal,importSession,overviewError,
  retryOverview,close,created,changed}:{
  search:WorkspaceSearch
  location:WorkspaceLocation
  links:WorkspaceLinks
  navigate:Navigate
  modal?:Modal
  importSession:ImportSession
  overviewError?:string
  retryOverview:()=>void
  close:()=>void
  created:(network:Network)=>void
  changed:ChangeNotice
}) {
  const {network,networks}=location
  const {go,showDetail}=links
  const {editor,editing,node,unavailable}=editorTarget(modal,networks,overviewError)
  const targetState={unavailable,retryOverview}
  return <>
    {importSession.review && <LoadingBoundary fallback={<p className="sr-only" role="status">正在加载操作面板…</p>}>
      <ImportDialog review={importSession.review} importSession={importSession}/>
    </LoadingBoundary>}
    <LoadingBoundary fallback={<p className="sr-only" role="status">正在加载操作面板…</p>}>
      {modal?.kind === 'create' && <CreateNetwork onClose={close} onSuccess={created} />}
      {editing && editor?.kind==='enroll' && <CreateNode {...targetState} network={editing} rotate={node} onClose={close} onSuccess={retryOverview} />}
      {editing && editor?.kind==='revoke' && node && <RemoveOrRevoke {...targetState} revoke network={editing} node={node} onClose={close} onSuccess={changed}/>}
      {editing && editor?.kind==='remove' && <RemoveOrRevoke {...targetState} network={editing} node={node} onClose={close}
        onVisit={target=>navigate({network:editing.id,...target})} onSuccess={text=>{
        changed(text)
        if (node && node.id===search.detail && editing.id===network?.id) showDetail()
        else if (!node && editing.id===network?.id) go('networks','')
      }}/>}
      {editing && editor?.kind==='edit' && (
        <EditConfig {...targetState} network={editing} node={node} onClose={close} onSuccess={changed} />
      )}
    </LoadingBoundary>
  </>
}
