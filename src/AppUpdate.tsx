import { useEffect, useId, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { LoaderCircle } from 'lucide-react'
import { waitForDraftSaves } from './storage'

function activateUpdate(serviceWorkers: ServiceWorkerContainer, worker: ServiceWorker) {
  if (serviceWorkers.controller === worker) return Promise.resolve()

  return new Promise<void>((resolve, reject) => {
    function finish(error?: Error) {
      window.clearTimeout(timeout)
      serviceWorkers.removeEventListener('controllerchange', onControllerChange)
      worker.removeEventListener('statechange', onStateChange)
      if (error) reject(error)
      else resolve()
    }
    function onControllerChange() {
      if (serviceWorkers.controller === worker) finish()
    }
    function onStateChange() {
      if (worker.state === 'redundant') finish(new Error('This update was replaced. Try again.'))
    }

    const timeout = window.setTimeout(() => finish(new Error('The update took too long. Try again.')), 20_000)
    serviceWorkers.addEventListener('controllerchange', onControllerChange)
    worker.addEventListener('statechange', onStateChange)
    try {
      if (worker.state === 'installed') worker.postMessage({ type: 'SKIP_WAITING' })
      onStateChange()
    } catch {
      finish(new Error('The update could not start. Try again.'))
    }
  })
}

export function AppUpdate({ online }: { online: boolean }) {
  const registration = useRef<ServiceWorkerRegistration | null>(null)
  const loadedWorker = useRef<ServiceWorker | null>(null)
  const dialog = useRef<HTMLDialogElement>(null)
  const title = useId()
  const [available, setAvailable] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    if (!import.meta.env.PROD || !('serviceWorker' in navigator)) return
    const serviceWorkers = navigator.serviceWorker
    loadedWorker.current = serviceWorkers.controller
    let disposed = false
    let checking = false
    let installing: ServiceWorker | null = null

    function syncAvailability() {
      if (disposed) return
      const controller = serviceWorkers.controller
      setAvailable(!!controller && (controller !== loadedWorker.current || !!registration.current?.waiting))
    }
    function onControllerChange() {
      loadedWorker.current ??= serviceWorkers.controller
      syncAvailability()
    }
    function watchInstalling() {
      installing?.removeEventListener('statechange', syncAvailability)
      installing = registration.current?.installing ?? null
      installing?.addEventListener('statechange', syncAvailability)
      syncAvailability()
    }
    function checkForUpdate() {
      const current = registration.current
      if (disposed || !current || checking || !navigator.onLine || document.visibilityState !== 'visible') return
      checking = true
      void current.update().catch(() => {}).finally(() => {
        checking = false
        syncAvailability()
      })
    }

    serviceWorkers.addEventListener('controllerchange', onControllerChange)
    document.addEventListener('visibilitychange', checkForUpdate)
    window.addEventListener('pageshow', checkForUpdate)
    window.addEventListener('online', checkForUpdate)
    const interval = window.setInterval(checkForUpdate, 60_000)
    void serviceWorkers.register(`${import.meta.env.BASE_URL}sw.js`, { updateViaCache: 'none' }).then(result => {
      if (disposed) return
      registration.current = result
      result.addEventListener('updatefound', watchInstalling)
      watchInstalling()
      checkForUpdate()
    }).catch(() => {})

    return () => {
      disposed = true
      serviceWorkers.removeEventListener('controllerchange', onControllerChange)
      document.removeEventListener('visibilitychange', checkForUpdate)
      window.removeEventListener('pageshow', checkForUpdate)
      window.removeEventListener('online', checkForUpdate)
      window.clearInterval(interval)
      registration.current?.removeEventListener('updatefound', watchInstalling)
      registration.current = null
      installing?.removeEventListener('statechange', syncAvailability)
    }
  }, [])

  async function applyUpdate() {
    const popup = dialog.current
    if (!popup || popup.open) return
    setError('')
    popup.showModal()
    try {
      // Give the loading screen a frame before switching to the new app.
      await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
      await waitForDraftSaves()
      const serviceWorkers = navigator.serviceWorker
      if (serviceWorkers.controller === loadedWorker.current) {
        const current = registration.current
        const worker = current?.waiting ?? current?.active
        if (!worker || worker === loadedWorker.current) throw new Error('The update is no longer ready. Try again.')
        await activateUpdate(serviceWorkers, worker)
      }
      window.location.reload()
    } catch (issue) {
      setError(issue instanceof Error ? issue.message : 'The update could not be applied. Try again.')
    }
  }

  return <>
    {available && online && <button type="button" className="update-badge" onClick={() => void applyUpdate()}>
      <span>update available</span>
    </button>}
    {createPortal(<dialog ref={dialog} className={error ? 'confirm-dialog' : 'update-loading'} aria-labelledby={title}
      onCancel={event => { if (!error) event.preventDefault() }} onClose={() => setError('')}>
      {error ? <div className="confirm-box">
        <strong id={title}>Update could not finish</strong>
        <p role="alert">{error}</p>
        <form method="dialog"><button className="button secondary" autoFocus>Close</button></form>
      </div> : <>
        <LoaderCircle className="update-spinner" size={36} aria-hidden="true" />
        <p id={title} role="status">Version Updating</p>
      </>}
    </dialog>, document.body)}
  </>
}
