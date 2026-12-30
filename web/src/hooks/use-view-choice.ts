import {useState} from 'react'

// Persist view controls only. Runtime measurements never enter browser storage.
export function useViewChoice<T extends string>(key:string, choices:readonly T[], initial:T) {
  const name = 'layernet-view-'+key
  const [value,setValue] = useState<T>(()=>{
    try {
      const saved = sessionStorage.getItem(name)
      return choices.find(item=>item===saved)??initial
    } catch { return initial }
  })
  function select(next:T) {
    setValue(next)
    try { sessionStorage.setItem(name,next) } catch { /* Storage can be disabled. */ }
  }
  return [value,select] as const
}
