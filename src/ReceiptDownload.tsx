import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Download, LoaderCircle } from 'lucide-react'
import type { Order } from './model'
import { receiptData, receiptDesigns } from './receipt-data'
import type { ReceiptDesign } from './receipt-data'

function saveJpg(url: string, filename: string, container: HTMLElement) {
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  container.append(link)
  link.click()
  link.remove()
}

export function ReceiptDownload({ order, customer, prompt = false }: { order: Order; customer: string; prompt?: boolean }) {
  const [design, setDesign] = useState<ReceiptDesign>('default')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const picker = useRef<HTMLDialogElement>(null)
  const loading = useRef<HTMLDialogElement>(null)
  const loadingLabel = useId()
  const designLabel = useId()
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
      const jpg = await createReceiptJpeg(order, customer, design)
      if (attempt.signal.aborted) return
      const url = URL.createObjectURL(jpg)
      const { filename } = receiptData(order, customer)
      if (activeUrl.current) URL.revokeObjectURL(activeUrl.current)
      activeUrl.current = url
      saveJpg(url, filename, loading.current ?? document.body)
      loading.current?.close()
      picker.current?.close()
    } catch (issue) {
      if (!attempt.signal.aborted) setError(issue instanceof Error ? issue.message : 'The receipt could not be saved as a JPG.')
    } finally {
      job.current = null
      if (!attempt.signal.aborted) setBusy(false)
    }
  }

  const trigger = <button type="button" className={'button ' + (prompt ? 'primary' : 'secondary')} disabled={busy}
    aria-haspopup="dialog" onClick={() => {
      setError('')
      if (picker.current && !picker.current.open) picker.current.showModal()
    }}>
    {!prompt && <Download size={18} aria-hidden="true" />}
    {prompt ? 'Yes, Download Receipt' : 'Download receipt'}
  </button>

  return <>
    {prompt ? <div className="button-row"><button type="submit" className="button secondary">No</button>{trigger}</div> : trigger}
    {createPortal(<>
      <dialog ref={picker} className="confirm-dialog" aria-labelledby={designLabel}
        onCancel={event => { if (busy) event.preventDefault() }}>
        <div className="confirm-box">
          <fieldset disabled={busy}>
            <legend id={designLabel}>Receipt design</legend>
            <div className="receipt-design-options">
              {receiptDesigns.map(({ value, label }) => <label key={value}>
                <input type="radio" name={designLabel} value={value} checked={design === value}
                  autoFocus={design === value} onChange={() => setDesign(value)} />
                {label}
              </label>)}
            </div>
          </fieldset>
          {error && <small className="field-error" role="alert">{error}</small>}
          <div className="button-row">
            <button type="button" className="button secondary" disabled={busy} onClick={() => picker.current?.close()}>Cancel</button>
            <button type="button" className="button primary" disabled={busy} onClick={() => void download()}>Download</button>
          </div>
        </div>
      </dialog>
      <dialog ref={loading} className="receipt-loading" aria-labelledby={loadingLabel} onCancel={event => event.preventDefault()}>
        <LoaderCircle className="receipt-spinner" size={36} aria-hidden="true" />
        <p id={loadingLabel}>Preparing receipt…</p>
      </dialog>
    </>, document.body)}
  </>
}
