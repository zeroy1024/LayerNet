import {useState, useRef} from 'react'
import type {Snapshot} from '@/api/history'
import type {Preview} from '@/policy'
import {peerRows, type PeerRow} from '@/lib/policy/peers'

export type ImportSession = ReturnType<typeof useImportSession>
export type CheckedImport={payload:Snapshot;preview:Preview}

// Keep the draft and the confirmation dialog at workspace level. In particular,
// navigating away during the POST must not discard single-use enrollment data.
export function useImportSession(){
  const [draft,setDraft]=useState<Snapshot>()
  const [peers,setPeers]=useState<PeerRow[]>([])
  const [review,setReview]=useState<CheckedImport>()
  const chooseFile=useRef<HTMLButtonElement>(null)
  const reviewButton=useRef<HTMLButtonElement>(null)
  function replace(next?:Snapshot){
    setDraft(next)
    setPeers(next ? peerRows(next.policy) : [])
  }
  return {draft,setDraft,replace,peers,setPeers,review,setReview,chooseFile,reviewButton}
}
