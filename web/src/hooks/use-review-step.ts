import { useEffect, useRef, useState, type KeyboardEvent } from 'react'

// Keep a held Enter key from activating the next action after focus changes.
export function preventRepeat(event: KeyboardEvent<HTMLElement>) {
  if (!event.repeat || event.nativeEvent.isComposing) return
  if (event.key === 'Enter' || (event.key === ' ' && event.target instanceof HTMLButtonElement))
    event.preventDefault()
}

export function useReviewStep(initial = false) {
  const [review, setReview] = useState(initial)
  const [canConfirm, setCanConfirm] = useState(false)
  const titleRef = useRef<HTMLHeadingElement>(null)

  useEffect(() => {
    if (!review) return
    // A pointer double-click can hit the new button even when its DOM node changed.
    const guard = window.setTimeout(() => setCanConfirm(true), 500)
    const frame = requestAnimationFrame(() => titleRef.current?.focus())
    return () => {
      window.clearTimeout(guard)
      cancelAnimationFrame(frame)
    }
  }, [review])

  function back() {
    setCanConfirm(false)
    setReview(false)
  }

  return {review, startReview: () => setReview(true), back, canConfirm, titleRef}
}
