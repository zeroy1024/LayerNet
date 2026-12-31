import {useMemo,useState} from 'react'
import {replaceEqualDeep} from '@tanstack/react-query'
import type {Policy} from '@/api/policy'
import type {Scope} from '@/components/policy-scope'
import type {PolicySaved} from '@/components/use-publication'

// The address pool and DERP editors publish separately from the surrounding
// form. Only a changed policy saved here can advance that form's revision.
export function useNetworkDraft<T extends object>({network,policy,unavailable}:Scope) {
  const [draft,setDraft]=useState<{values:T;revision:number;expected?:Policy}>()
  const expected=draft?.expected
  const matches=useMemo(()=>!expected || replaceEqualDeep(expected,policy)===expected,[expected,policy])
  const waiting=!!draft && !!expected && network.revision===draft.revision-1
  const stale=!!draft && !waiting && (network.revision!==draft.revision || (!unavailable && !matches))
  const locked=waiting || stale || !!unavailable

  const patch=(fields:T)=>setDraft(previous=>({
    revision:previous?.revision??network.revision,
    expected:previous?.expected,
    values:{...previous?.values,...fields},
  }))
  const published:PolicySaved=(base,saved)=>{
    if (!draft || locked || base.id!==network.id || base.revision!==draft.revision ||
      replaceEqualDeep(policy,saved)===policy) return
    // Wait for the matching overview and policy. A subsequent external
    // revision or a different policy must still block the original draft.
    setDraft(previous=>previous?.revision===base.revision
      ? {...previous,revision:base.revision+1,expected:saved} : previous)
  }
  return {edit:draft?.values,patch,reset:()=>setDraft(undefined),published,stale,locked}
}
