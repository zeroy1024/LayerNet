import {useRef,useState} from 'react'
import {message} from '@/api/client'

// Reject a second event even before React commits the disabled state.
// Closing editors keep the lock through their exit transition. An inline
// editor may explicitly release it after updating its own saved state.
export function useSubmission<Action extends string>() {
  const locked=useRef(false)
  const [action,setAction]=useState<Action>()
  const [error,setError]=useState('')
  function begin(next:Action) {
    if (locked.current) return false
    locked.current=true
    setAction(next)
    setError('')
    return true
  }
  function release() {
    locked.current=false
    setAction(undefined)
  }
  function fail(reason:unknown) {
    setError(message(reason))
    release()
  }
  return {action,pending:action!==undefined,error,setError,begin,release,fail}
}
