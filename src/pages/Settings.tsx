import { useEffect, useRef, useState } from 'react'
import { Check, Download, HardDriveDownload, MonitorSmartphone, Smartphone, Type, Upload } from 'lucide-react'
import { BackPageTitle } from '../components'
import { fontSizeRange, useInstall } from '../device'
import type { useFontSize } from '../device'
import { encodeBackup, readBackup } from '../backup'
import type { Backup } from '../backup'
import { importBackup, readRecords } from '../storage'
import { errorMessage, useTracker } from '../session'
import { DriveBackupSettings } from '../DriveBackup'

function Transfer() {
  const { data, refresh } = useTracker()
  const [download, setDownload] = useState<{ source: typeof data; url: string; filename: string } | null>(null)
  const [preview, setPreview] = useState<Backup | null>(null)
  const [status, setStatus] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const lock = useRef(false)
  useEffect(() => {
    let alive = true
    let url = ''
    void readRecords().then(records => {
      if (!alive) return
      url = URL.createObjectURL(new Blob([encodeBackup(records)], { type: 'text/plain;charset=utf-8' }))
      setDownload({ source: data, url, filename: 'profit-tracker-' + new Date().toISOString().replace(/[:.]/g, '-') + '.txt' })
    }).catch(e => { if (alive) setError(errorMessage(e)) })
    return () => { alive = false; if (url) URL.revokeObjectURL(url) }
  }, [data])
  async function inspect(file: File) {
    setBusy(true); setError(''); setStatus(''); setPreview(null)
    try { setPreview(readBackup(await file.text())) }
    catch (e) { setError(errorMessage(e)) }
    finally { setBusy(false) }
  }
  async function replace() {
    if (!preview || lock.current) return
    lock.current = true
    setBusy(true); setError('')
    try {
      await importBackup(preview)
      setPreview(null)
      await refresh()
      setStatus('Backup imported on this device.')
    } catch (e) { setError(errorMessage(e)) }
    finally { lock.current = false; setBusy(false) }
  }
  return <section className="panel form-section"><h2><HardDriveDownload size={20} />Transfer records</h2>
    <p className="section-help">Download your records and drafts on this phone. Import the file on the phone you want to use next.</p>
    <div className="button-row">
      {download?.source === data ? <a className="button primary" href={download.url} download={download.filename}><Download size={17} />Download .txt</a> :
        <button className="button primary" disabled>Preparing backup…</button>}
      <label className="button secondary file-button"><Upload size={17} />Import .txt
        <input type="file" accept=".txt,text/plain" disabled={busy} onChange={e => {
          const file = e.currentTarget.files?.[0]
          e.currentTarget.value = ''
          if (file) void inspect(file)
        }} /></label>
    </div>
    {preview && <div className="confirm-box"><h3>Replace records on this phone?</h3>
      <p>Backup from {new Date(preview.exportedAt).toLocaleString()}.</p>
      <dl className="facts compact">{Object.entries({
        Customers: preview.ledger.customers.length, Orders: preview.ledger.orders.length, 'Stock purchases': preview.ledger.stock.length,
        Expenses: preview.ledger.expenses.length, Exchanges: preview.ledger.exchanges.length, Drafts: preview.drafts.length,
      }).map(([label, count]) => <div key={label}><dt>{label}</dt><dd>{count}</dd></div>)}</dl>
      <div className="button-row"><button type="button" className="button secondary" disabled={busy} onClick={() => setPreview(null)}>Cancel</button>
        <button type="button" className="button danger" disabled={busy} onClick={() => void replace()}>Replace device records</button></div></div>}
    {error && <p className="form-error" role="alert">{error}</p>}{status && <p className="success" role="status"><Check size={16} />{status}</p>}
  </section>
}
export function Settings({ fontSize, changeFontSize }: ReturnType<typeof useFontSize>) {
  const device = useInstall()
  const [error, setError] = useState('')
  return <div className="detail-page"><BackPageTitle to="/" title="Settings" />
    <section className="panel form-section font-setting">
      <div className="font-setting-title"><h2><Type size={20} /><label htmlFor="font-size">Font size</label></h2>
        <span aria-hidden="true">{fontSize}%</span></div>
      <div>
        <input id="font-size" type="range" list="font-size-marks" min={fontSizeRange.min} max={fontSizeRange.max} step={fontSizeRange.step}
          value={fontSize} aria-valuetext={fontSize === fontSizeRange.normal ? 'Normal, 100%' : fontSize + '%'}
          onChange={event => changeFontSize(event.currentTarget.valueAsNumber)} />
        <datalist id="font-size-marks"><option value={fontSizeRange.normal} /></datalist>
        <div className="font-scale-labels" aria-hidden="true"><span>Smaller</span><span>Normal</span><span>Larger</span></div>
      </div>
    </section>
    <DriveBackupSettings />
    <Transfer />
    <section className="panel form-section"><h2><MonitorSmartphone size={20} />Home Screen app</h2>
      {device.installed ? <p className="success"><Check size={17} />Installed on this device</p> :
        device.available ? <button type="button" className="button secondary" onClick={() => void device.install().catch(e => setError(errorMessage(e)))}>
          <Smartphone size={17} />Install app</button> :
          <p className="section-help">{device.apple ? 'In Safari, tap Share, choose Add to Home Screen, then tap Add.' :
            'Open your browser menu and choose Install app or Add to Home screen when available.'}</p>}
      {error && <p role="alert" className="form-error">{error}</p>}
    </section></div>
}
