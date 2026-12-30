import { createHashHistory, createRootRoute, createRouter, RouterProvider } from '@tanstack/react-router'
import {validateSearch} from './lib/navigation'
import {Workspace} from './app/workspace'

const route = createRootRoute({
  validateSearch,
  component: WorkspaceRoute,
})
const router = createRouter({routeTree:route, history:createHashHistory()})
export function App() {
  return <RouterProvider router={router}/>
}

function WorkspaceRoute() {
  return <Workspace search={route.useSearch()} navigate={(search,replace)=>void router.navigate({to:'/',search,replace})}/>
}
