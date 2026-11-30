import { useEffect, useSyncExternalStore } from 'react'

// Mobile keyboards can shrink only the visual viewport. Leave enough scroll space for the form actions.
export function useKeyboardInset() {
  useEffect(() => {
    const viewport = window.visualViewport
    if (!viewport) return
    let frame = 0
    function measure() {
      const active = document.activeElement
      const typing = active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement
      const inset = typing && Math.abs(viewport!.scale - 1) < .01 ? Math.max(0, window.innerHeight - viewport!.height) : 0
      document.documentElement.style.setProperty('--keyboard-inset', Math.ceil(inset) + 'px')
    }
    function schedule() {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(measure)
    }
    schedule()
    viewport.addEventListener('resize', schedule)
    document.addEventListener('focusin', schedule)
    document.addEventListener('focusout', schedule)
    return () => {
      cancelAnimationFrame(frame)
      viewport.removeEventListener('resize', schedule)
      document.removeEventListener('focusin', schedule)
      document.removeEventListener('focusout', schedule)
      document.documentElement.style.removeProperty('--keyboard-inset')
    }
  }, [])
}
interface InstallPrompt extends Event {
  prompt(): Promise<void>
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>
}
let prompt: InstallPrompt | null = null
let addedToHomeScreen = false
const listeners = new Set<() => void>()
function notify() { listeners.forEach(fn => fn()) }
window.addEventListener('beforeinstallprompt', event => {
  event.preventDefault()
  prompt = event as InstallPrompt
  notify()
})
window.addEventListener('appinstalled', () => { addedToHomeScreen = true; prompt = null; notify() })
const standalone = matchMedia('(display-mode: standalone)')
standalone.addEventListener('change', notify)
function subscribe(fn: () => void) { listeners.add(fn); return () => { listeners.delete(fn) } }
export function useInstall() {
  const available = useSyncExternalStore(subscribe, () => !!prompt)
  const installed = useSyncExternalStore(subscribe, () => addedToHomeScreen || standalone.matches || !!(navigator as Navigator & { standalone?: boolean }).standalone)
  const apple = /iPhone|iPad|iPod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
  async function install() {
    const deferred = prompt
    if (!deferred) return
    prompt = null
    notify()
    await deferred.prompt()
    await deferred.userChoice
  }
  return { available, installed, apple, install }
}
