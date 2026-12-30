import {useState} from 'react'
import {useBlocker} from '@tanstack/react-router'
import {useOverlay} from '@/hooks/use-overlay'
import {ConfirmAction} from './confirm-action'

export function DiscardPrompt({cancel,discard,description}:{cancel:()=>void;discard:()=>void;description?:string}) {
  const overlay=useOverlay(cancel)
  return <ConfirmAction overlay={overlay} title="放弃未保存的修改？" action="放弃修改" danger
    pending={false} description={description ?? '离开后，本次未保存的修改将丢失。'} confirm={discard}/>
}

// Only mount for an actual draft. The router also covers browser Back and reload.
export function DraftGuard({reset}:{reset?:()=>void}) {
  const blocker=useBlocker({shouldBlockFn:()=>true,withResolver:true,enableBeforeUnload:true})
  if (blocker.status!=='blocked') return null
  return <DiscardPrompt cancel={blocker.reset} discard={()=>{reset?.();blocker.proceed()}}/>
}

export function useDraftOverlay(onClosed:()=>void, pending:boolean, dirty:boolean) {
  const [dismiss,setDismiss]=useState(false)
  const overlay=useOverlay(onClosed,pending,dirty?()=>setDismiss(true):undefined)
  const guard=overlay.rootProps.open && !pending && dirty && (dismiss
    ? <DiscardPrompt cancel={()=>setDismiss(false)} discard={overlay.close}/>
    : <DraftGuard reset={overlay.close}/>)
  return {...overlay,guard}
}
