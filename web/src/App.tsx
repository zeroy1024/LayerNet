import { createHashHistory, createRootRoute, createRouter, RouterProvider } from '@tanstack/react-router'
import {pages} from './lib/navigation'
import {Workspace} from './app/workspace'

const route = createRootRoute({
  validateSearch: search => ({
    view: pages.find(page => page.view === search.view)?.view ?? 'overview',
    ...(search.view==='nodes' && search.detail!==undefined
      ? {detail:typeof search.detail==='string' && search.detail && search.network ? search.detail : 'invalid'}
      : {}),
    ...(typeof search.focus==='string' && search.network ? {focus:search.focus} : {}),
    ...(search.view==='connections' && search.section==='path' && search.network && typeof search.peer==='string'
      ? {peer:search.peer} : {}),
    network: search.network === undefined ? '' : typeof search.network === 'string' ? search.network : 'invalid',
    ...(typeof search.section === 'string' ? {section:search.section} : {}),
    ...(search.view==='vpn' && search.vpn_network!==undefined
      ? {vpn_network:typeof search.vpn_network==='string' && search.vpn_network && search.network ? search.vpn_network : 'invalid'}
      : {}),
  }),
  component: WorkspaceRoute,
})
const router = createRouter({routeTree:route, history:createHashHistory()})
export function App() {
  return <RouterProvider router={router}/>
}

export type WorkspaceProps = {search: ReturnType<typeof route.useSearch>; router: typeof router}

function WorkspaceRoute() {
  return <Workspace search={route.useSearch()} router={router}/>
}
