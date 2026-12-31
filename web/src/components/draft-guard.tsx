import {useState} from 'react'
import {useBlocker} from '@tanstack/react-router'
import {useOverlay} from '@/hooks/use-overlay'
import {ConfirmAction} from './confirm-action'

export function DiscardPrompt({cancel,discard,description}:{cancel:()=>void;discard:()=>void;description?:string}) {
  const overlay=useOverlay(cancel)
  return <ConfirmAction overlay={overlay} title="放弃未保存的修改？" action="放弃修改" danger
    pending={false} description={description ?? '离开后，本次未保存的修改将丢失。'} confirm={discard}/>
}

const blockDraft=()=>true

// A local close request and browser Back share one prompt. Keep the router
// blocker mounted until the user resolves both, including during reloads.
export function DraftGuard({reset,cancelDismiss}:{reset?:()=>void;cancelDismiss?:()=>void}) {
  const blocker=useBlocker({shouldBlockFn:blockDraft,withResolver:true,enableBeforeUnload:true})
  if (!cancelDismiss && blocker.status!=='blocked') return null
  return <DiscardPrompt cancel={()=>{
    cancelDismiss?.()
    if (blocker.status==='blocked') blocker.reset()
  }} discard={()=>{
    reset?.()
    if (blocker.status==='blocked') blocker.proceed()
  }}/>
}

export function useDraftOverlay(onClosed:()=>void, pending:boolean, dirty:boolean) {
  const [dismiss,setDismiss]=useState(false)
  const overlay=useOverlay(onClosed,pending,dirty?()=>setDismiss(true):undefined)
  const guard=overlay.rootProps.open && !pending && dirty &&
    <DraftGuard reset={overlay.close} cancelDismiss={dismiss?()=>setDismiss(false):undefined}/>
  return {...overlay,guard}
}
