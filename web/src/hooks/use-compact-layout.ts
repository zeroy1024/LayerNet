import {useSyncExternalStore} from 'react'

const narrow=window.matchMedia('(max-width: 760px)')
const snapshot=()=>narrow.matches
function subscribe(notify:()=>void) {
  narrow.addEventListener('change',notify)
  return ()=>narrow.removeEventListener('change',notify)
}

// Subscribe once per list, not once per node.
export function useCompactLayout() {
  return useSyncExternalStore(subscribe,snapshot)
}
