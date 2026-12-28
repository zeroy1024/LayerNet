import { useSyncExternalStore } from 'react'

export type Theme = 'system' | 'light' | 'dark'

const key = 'layernet-theme'
const root = document.documentElement
const system = window.matchMedia('(prefers-color-scheme: dark)')
const changed = 'layernet-appearance'
const preference = ():Theme => {
  try {
    const value = localStorage.getItem(key)
    if (value === 'dark' || value === 'light') return value
  } catch { /* Private browsing can block storage. */ }
  return 'system'
}

function apply(theme:Theme) {
  root.dataset.theme = theme
  root.classList.toggle('dark', theme === 'dark' || (theme === 'system' && system.matches))
  window.dispatchEvent(new Event(changed))
}
apply(preference())
system.addEventListener('change', () => { if (root.dataset.theme === 'system') apply('system') })
window.addEventListener('storage', e => { if (e.key === key || e.key === null) apply(preference()) })

function subscribe(notify:()=>void) {
  window.addEventListener(changed, notify)
  return () => window.removeEventListener(changed, notify)
}

export function setTheme(theme:Theme) {
  try {
    if(theme === 'system') localStorage.removeItem(key)
    else localStorage.setItem(key,theme)
  } catch { /* Keep the selection for this tab. */ }
  apply(theme)
}

export function useTheme() {
  const dark = useSyncExternalStore(subscribe, () => root.classList.contains('dark'))
  const theme = useSyncExternalStore(subscribe, () => root.dataset.theme as Theme)
  return {dark,theme, toggle:()=>setTheme(dark?'light':'dark'), label:dark?'切换浅色外观':'切换深色外观'}
}
