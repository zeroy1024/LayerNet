import { useEffect, useLayoutEffect, useRef, useState } from 'react'

// An editor is mounted for one draft. Let Base UI own the portal, focus and
// transition lifecycle, including completion with reduced motion.
export function useOverlay(onClosed: () => void, locked = false, onDismiss?:()=>void) {
  const [open, setOpen] = useState(false)
  const openedAt = useRef(0)
  useLayoutEffect(() => {
    openedAt.current = Date.now()
    setOpen(true)
  }, [])

  const close = () => setOpen(false)
  const rootProps = {
    open,
    onOpenChange(next: boolean, details: {reason?: string; cancel: () => void}) {
      // Ignore the second click of a fast double-click landing on the overlay
      // while a sheet or dialog is still entering.
      if (!next && (locked || (details.reason === 'outside-press' && Date.now() - openedAt.current < 260))) {
        details.cancel()
      } else if (!next && onDismiss) {
        details.cancel()
        onDismiss()
      } else {
        setOpen(next)
      }
    },
    onOpenChangeComplete(visible: boolean) {
      if (!visible) onClosed()
    },
  }
  return {rootProps, close}
}

export function useCredentialWarning(active: boolean) {
  useEffect(() => {
    if (!active) return
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault()
      event.returnValue = true
    }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [active])
}
