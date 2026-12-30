import {createContext,useContext,useLayoutEffect,useMemo,useRef,useState,type ReactNode} from 'react'
import {useLocation} from '@tanstack/react-router'
import type {WorkspaceSearch} from '@/lib/navigation'
import type {TargetOrder} from '@/lib/connectivity'
import type {Status} from '@/lib/node-list'

// Only list controls and viewport offsets. Do not serialize searches, selections,
// form values or session material into the URL, local storage or history.state.
type Controls={
  query:string
  nodeStatus:Status
  expandedNodes:string[]
  showTargets:boolean
  targets:{source:string;query:string;order:TargetOrder;lossOnly:boolean;page:number}
  sourcePage:number
  targetPage:number
}
type Selection={ids:string[]}
type Entry={restoring:boolean;controls:Partial<Controls>;selection:Selection;top?:number;matrix?:{top:number;left:number}}
const ListEntry=createContext<Entry|null>(null)

// A focused link scrolls to its result only the first time. On browser
// navigation the operator's last reading position takes precedence.
export function useRestoringList() {
  return useContext(ListEntry)?.restoring??false
}

export function useListState<K extends keyof Controls>(key:K,initial:Controls[K]) {
  const entry=useContext(ListEntry)
  const [value,set]=useState<Controls[K]>(()=>entry?.controls[key]??initial)
  const previous=useRef(entry)
  useLayoutEffect(()=>{
    // Event tabs and node details share a mounted list. Carry the current
    // filter into a new entry, but never overwrite a saved one on Back.
    const changed=previous.current!==entry
    previous.current=entry
    if(!entry)return
    const saved=entry.controls[key]
    if(changed && saved!==undefined)set(saved)
    else entry.controls[key]=value
  },[entry,key,value])
  return [value,set] as const
}

// Returning to an older history entry must not resurrect an earlier batch
// selection after the operator cleared it or published it on a different page.
export function useSelectedNodes() {
  const selection=useContext(ListEntry)?.selection
  const [ids,set]=useState<string[]>(()=>selection?.ids??[])
  useLayoutEffect(()=>{if(selection)selection.ids=ids},[selection,ids])
  return [ids,set] as const
}

export function useMatrixViewport() {
  const entry=useContext(ListEntry)
  const ref=useRef<HTMLDivElement>(null)
  useLayoutEffect(()=>{
    const el=ref.current
    if(!entry || !el)return
    if(entry.matrix)el.scrollTo(entry.matrix.left,entry.matrix.top)
    const record=()=>{entry.matrix={top:el.scrollTop,left:el.scrollLeft}}
    el.addEventListener('scroll',record)
    return ()=>el.removeEventListener('scroll',record)
  },[entry])
  return ref
}

function rememberScroll(entry:Entry,keep:boolean) {
  const viewport=document.getElementById('page-viewport')
  if(!viewport)return
  const abort=new AbortController()
  const desired=entry.top
  const record=()=>{entry.top=viewport.scrollTop}
  let observer:ResizeObserver|undefined
  function settle(){
    observer?.disconnect()
    abort.abort()
    record()
    viewport?.addEventListener('scroll',record)
  }
  function restore(){
    if(!viewport || desired==null)return
    viewport.scrollTop=desired
    if(Math.abs(viewport.scrollTop-desired)<1)settle()
  }
  if(desired){
    // The requested page may still be a deferred module or a query placeholder.
    // Stop adjusting as soon as the operator starts interacting with it.
    observer=new ResizeObserver(restore)
    observer.observe(viewport.querySelector('main')??viewport)
    for(const type of ['pointerdown','keydown','wheel','touchstart']){
      viewport.addEventListener(type,settle,{signal:abort.signal,capture:true,passive:true})
    }
    restore()
  }else{
    if(!keep || desired===0)viewport.scrollTop=0
    settle()
  }
  return ()=>{observer?.disconnect();abort.abort();viewport.removeEventListener('scroll',record)}
}

export function ListHistory({search,network,children}:{
  search:WorkspaceSearch;network?:string;children:ReactNode
}) {
  const key=useLocation({select:l=>l.state.__TSR_key})
  const [history]=useState(()=>new Map<string,Entry>())
  const [selections]=useState(()=>new Map<string,Selection>())
  const page=JSON.stringify([network,search.view,search.section,search.focus,search.vpn_network])
  // A hand-entered hash may have no browser history state. The router
  // synthesizes a fresh key on each visit in that case, including Back.
  const id=JSON.stringify([page,window.history.state?.__TSR_key?key:undefined,search.detail,search.peer])
  const entry=useMemo<Entry>(()=>{
    const saved=history.get(id)
    if(saved)return {...saved,restoring:true}
    return {controls:{},selection:(network && selections.get(network))||{ids:[]},restoring:false}
  },[history,id,network,selections])
  const previous=useRef<string>(undefined)
  useLayoutEffect(()=>{
    const keep=(search.view==='nodes' && previous.current===page) ||
      (!!search.focus && search.view!=='connections' && search.view!=='activity')
    previous.current=page
    history.delete(id)
    history.set(id,entry)
    if(network)selections.set(network,entry.selection)
    if(history.size>64)history.delete(history.keys().next().value!)
    return rememberScroll(entry,keep)
  },[entry,id,history,page,search.focus,search.view,network,selections])
  return <ListEntry value={entry}>{children}</ListEntry>
}
