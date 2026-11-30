import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Download, LoaderCircle } from 'lucide-react'
import type { Order } from './model'
import { receiptData } from './receipt-data'

function saveJpg(url: string, filename: string, container: HTMLElement) {
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  container.append(link)
  link.click()
  link.remove()
}

export function ReceiptDownload({ order, customer, prompt = false }: { order: Order; customer: string; prompt?: boolean }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const loading = useRef<HTMLDialogElement>(null)
  const loadingLabel = useId()
  const job = useRef<AbortController | null>(null)
  const activeUrl = useRef<string | null>(null)
  useLayoutEffect(() => {
    const dialog = loading.current
    if (busy && dialog && !dialog.open) dialog.showModal()
    if (!busy && dialog?.open) dialog.close()
  }, [busy])
  useEffect(() => () => {
    job.current?.abort()
    if (activeUrl.current) URL.revokeObjectURL(activeUrl.current)
  }, [])

  async function download() {
    if (job.current) return
    const attempt = new AbortController()
    job.current = attempt
    setBusy(true)
    setError('')
    try {
      const { createReceiptJpeg } = await import('./Receipt')
      // Give the loading screen a frame to paint before rendering the receipt.
      await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
      if (attempt.signal.aborted) return
      const jpg = await createReceiptJpeg(order, customer)
      if (attempt.signal.aborted) return
      const url = URL.createObjectURL(jpg)
      const { filename } = receiptData(order, customer)
      if (activeUrl.current) URL.revokeObjectURL(activeUrl.current)
      activeUrl.current = url
      saveJpg(url, filename, loading.current ?? document.body)
    } catch (issue) {
      if (!attempt.signal.aborted) setError(issue instanceof Error ? issue.message : 'The receipt could not be saved as a JPG.')
    } finally {
      job.current = null
      if (!attempt.signal.aborted) setBusy(false)
    }
  }

  return <div className="receipt-download">
    <button type="button" className={'button ' + (prompt ? 'primary' : 'secondary')} disabled={busy} onClick={() => void download()}>
      {!prompt && <Download size={18} />}
      {busy ? 'Preparing JPG…' : prompt ? 'Yes, Download Receipt' : 'Download receipt'}
    </button>
    {error && <small className="field-error" role="alert">{error}</small>}
    {createPortal(<dialog ref={loading} className="receipt-loading" aria-labelledby={loadingLabel}
      onCancel={event => event.preventDefault()}>
      <LoaderCircle className="receipt-spinner" size={36} aria-hidden="true" />
      <p id={loadingLabel}>Preparing receipt…</p>
    </dialog>, document.body)}
  </div>
}
