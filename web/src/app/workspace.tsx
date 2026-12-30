import {useState} from 'react'
import {useQuery,useQueryClient} from '@tanstack/react-query'
import {message,type Network} from '@/api'
import {resolvePage,workspaceLinks,type Navigate,type WorkspaceSearch} from '@/lib/navigation'
import {networksOptions} from '@/queries/networks'
import {networkChanged,refreshAfterRestore,rememberCreated} from '@/queries/invalidation'
import {useToastManager} from '@/components/ui'
import {useImportSession} from '@/features/import/use-import-session'
import type {Modal} from './editor-target'
import {WorkspaceLayout} from './workspace-layout'
import {WorkspaceContent} from './workspace-content'
import {WorkspaceOverlays} from './workspace-overlays'

export function Workspace({search,navigate}:{search:WorkspaceSearch;navigate:Navigate}) {
  const cache = useQueryClient()
  const {add} = useToastManager()
  const overview = useQuery(networksOptions)
  const location = resolvePage(search,overview.data?.networks)
  const {network} = location
  const links = workspaceLinks(location,navigate)
  const [modal,setModal] = useState<Modal>()
  // Import can complete on another page. Its result belongs to this session,
  // outside both the route and the content loading boundary.
  const importSession = useImportSession()
  const retryOverview = () => { void overview.refetch() }
  const overviewError = overview.error ? message(overview.error) : undefined
  const close = () => setModal(active => active === modal ? undefined : active)
  const refresh = () => refreshAfterRestore(cache)
  const changed = (text:string) => {
    add({title:text, type:'success'})
    networkChanged(cache,network)
  }
  const created = (createdNetwork: Network) => {
    // The create response is authoritative. Don't resolve its route against
    // the pre-create list or navigate later from a delayed refresh.
    rememberCreated(cache,createdNetwork)
    links.go('nodes',createdNetwork.id)
    retryOverview()
  }

  const shared={search,location,links,retryOverview,overviewError,importSession,changed}
  return <WorkspaceLayout search={search} location={location} links={links} ready={!!overview.data}
    create={()=>setModal({kind:'create'})}
    overlays={<WorkspaceOverlays {...shared} navigate={navigate} modal={modal} close={close} created={created}/>}>
    <WorkspaceContent {...shared} data={overview.data} isFetching={overview.isFetching}
      isPending={overview.isPending} setModal={setModal} refresh={refresh}/>
  </WorkspaceLayout>
}
