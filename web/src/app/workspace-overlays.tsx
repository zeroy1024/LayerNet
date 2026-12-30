import {lazy,Suspense} from 'react'
import type {Network} from '@/api'
import type {Navigate,WorkspaceSearch,WorkspaceLocation,WorkspaceLinks} from '@/lib/navigation'
import {ImportDialog} from '@/features/import/import-dialog'
import type {ImportSession} from '@/features/import/use-import-session'
import {editorTarget,type Modal} from './editor-target'

const CreateNetwork = lazy(() => import('@/features/network/create-network').then(m=>({default:m.CreateNetwork})))
const CreateNode = lazy(() => import('@/features/nodes/enroll').then(m=>({default:m.CreateNode})))
const RemoveOrRevoke = lazy(() => import('@/features/nodes/remove-or-revoke').then(m=>({default:m.RemoveOrRevoke})))
const EditConfig = lazy(() => import('@/features/nodes/config').then(m=>({default:m.EditConfig})))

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
  changed:(text:string)=>void
}) {
  const {network,networks}=location
  const {go,showDetail}=links
  const {editor,editing,node,unavailable}=editorTarget(modal,networks,overviewError)
  const targetState={unavailable,retryOverview}
  return <>
    {importSession.review && <ImportDialog review={importSession.review} importSession={importSession}/>}
    <Suspense fallback={<p className="sr-only" role="status">正在加载操作面板…</p>}>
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
    </Suspense>
  </>
}
