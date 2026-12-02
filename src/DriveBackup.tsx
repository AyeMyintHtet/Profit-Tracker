import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { Link, useLocation } from 'react-router-dom'
import { Cloud } from 'lucide-react'
import type { Backup } from './backup'
import { readBackup } from './backup'
import { errorMessage, useOnline, useTracker } from './session'
import { driveOrigin } from './drive-config'
import { disconnectDriveSession, downloadDriveCopy, driveSession, forgetDriveSession, ReconnectDriveError } from './drive-client'
import { driveHeads, initialDriveState, sameHeads } from './drive-state'
import type { DriveCopy } from './drive-state'
import { backupWorkspace, readDriveCopies, syncDrive } from './drive-sync'
import {
  importBackup, readDriveSnapshot, readDriveState, readRecoveryCopies, readRecoveryCopy, subscribeToLedgerChanges, updateDriveState, waitForDraftSaves,
} from './storage'

type Preview = {
  backup: Backup
  snapshot: Awaited<ReturnType<typeof readDriveSnapshot>>
  source: DriveCopy | null
  parents: string[]
}
type ManualBackup = Parameters<typeof syncDrive>[0]
type DriveControls = ReturnType<typeof useDriveControls>
const Context = createContext<DriveControls | null>(null)

function useDrive() {
  const value = useContext(Context)
  if (!value) throw new Error('Drive backup is unavailable.')
  return value
}

function useDriveControls() {
  const online = useOnline()
  const { refresh } = useTracker()
  const [state, setState] = useState(initialDriveState)
  const [copies, setCopies] = useState<DriveCopy[]>([])
  const [recoveries, setRecoveries] = useState<Awaited<ReturnType<typeof readRecoveryCopies>>>([])
  const [conflict, setConflict] = useState(false)
  const [error, setError] = useState('')
  const [reconnect, setReconnect] = useState(false)
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)
  const [uploading, setUploading] = useState(false)
  const lock = useRef(false)
  const rerun = useRef(false)

  const run = useCallback(async function check(manual?: ManualBackup) {
    if (lock.current) {
      if (manual) setError('A backup operation is already running. Try again shortly.')
      else rerun.current = true
      return
    }
    lock.current = true
    setBusy(true)
    try {
      const current = await readDriveState()
      setState(current)
      if (!current.enabled || !navigator.onLine) return
      const result = await backupWorkspace(() => syncDrive(manual, () => setUploading(true)))
      setState(result.state)
      setCopies(result.copies)
      setConflict(result.conflict)
      setError('')
      setReconnect(false)
    } catch (failure) {
      setError(errorMessage(failure))
      setReconnect(failure instanceof ReconnectDriveError)
      try { setState(await readDriveState()) } catch { /* Keep the original error visible. */ }
    } finally {
      lock.current = false
      setUploading(false)
      setBusy(false)
      if (rerun.current) { rerun.current = false; void check() }
    }
  }, [])

  useEffect(() => {
    const url = new URL(window.location.href)
    const result = url.searchParams.get('drive')
    if (!result) return
    url.searchParams.delete('drive')
    window.history.replaceState(window.history.state, '', url)
    if (result === 'connected') {
      forgetDriveSession()
      void updateDriveState(current => ({ ...current, enabled: true })).then(() => run()).catch(failure => setError(errorMessage(failure)))
    } else setNotice(result === 'denied' ? 'Google Drive permission was not granted.' : 'Google Drive could not connect. Try again.')
  }, [run])

  useEffect(() => {
    const check = () => { if (document.visibilityState === 'visible') void run() }
    const unsubscribe = subscribeToLedgerChanges(() => void run())
    const timer = window.setInterval(check, 60_000)
    check()
    window.addEventListener('pageshow', check)
    document.addEventListener('visibilitychange', check)
    return () => {
      unsubscribe()
      window.clearInterval(timer)
      window.removeEventListener('pageshow', check)
      document.removeEventListener('visibilitychange', check)
    }
  }, [online, run])
  useEffect(() => { void readRecoveryCopies().then(setRecoveries).catch(failure => setError(errorMessage(failure))) }, [])

  async function withLock<T>(action: () => Promise<T>) {
    if (lock.current) throw new Error('A backup operation is already running. Try again shortly.')
    lock.current = true
    setBusy(true)
    setNotice('')
    try { return await backupWorkspace(action) }
    finally {
      lock.current = false
      setBusy(false)
      if (rerun.current) { rerun.current = false; void run() }
    }
  }

  async function connect() {
    await waitForDraftSaves()
    forgetDriveSession()
    window.location.assign('/api/google-drive/connect')
  }

  async function disconnect() {
    await withLock(async () => {
      await disconnectDriveSession()
      setState(await updateDriveState(current => ({
        ...current, enabled: false, account: null, baseIds: [], lastBackup: null, upload: null,
      })))
      setCopies([])
      setConflict(false)
      setError('')
      setReconnect(false)
    })
  }

  async function preview(id: string, recovery = false): Promise<Preview> {
    return withLock(async () => {
      let backup: Backup
      let source: DriveCopy | null = null
      let parents: string[] = []
      if (recovery) backup = await readRecoveryCopy(id)
      else {
        const session = await driveSession()
        const currentCopies = await readDriveCopies(session)
        parents = driveHeads(currentCopies)
        source = currentCopies.find(copy => copy.id === id) ?? null
        if (!source) throw new Error('This Drive backup is unavailable.')
        backup = readBackup(await downloadDriveCopy(session, source.id))
      }
      return { backup, snapshot: await readDriveSnapshot(), source, parents }
    })
  }

  async function restore(value: Preview) {
    await withLock(async () => {
      if (value.source) {
        const session = await driveSession()
        const currentCopies = await readDriveCopies(session)
        if (session.account.sub !== value.snapshot.drive.account?.sub || !sameHeads(driveHeads(currentCopies), value.parents) ||
            !currentCopies.some(copy => copy.id === value.source?.id)) {
          throw new Error('Drive backups changed. Open the backup preview again before restoring.')
        }
      }
      await importBackup(value.backup, {
        expected: value.snapshot.records, account: value.snapshot.drive.account?.sub ?? null,
        deviceRevision: value.snapshot.drive.revision, baseIds: value.parents,
        fromDrive: value.source ? { id: value.source.id, date: value.source.createdTime } : undefined,
      })
      setRecoveries(await readRecoveryCopies())
      await refresh()
      setNotice('Backup restored on this device.')
    })
  }

  const status = uploading ? 'Backing up…' : error || conflict ? 'Action needed' :
    state.queued || state.upload ? 'Backup pending' : state.revision !== state.lastBackup?.revision && state.lastBackup ? 'Local changes' :
    state.lastBackup ? 'Backed up' : 'Drive connected'
  return { state, copies, recoveries, conflict, error, reconnect, notice, busy, status, online, connect, disconnect, run, preview, restore }
}

export function DriveBackupProvider({ children }: { children: ReactNode }) {
  return <Context.Provider value={useDriveControls()}>{children}</Context.Provider>
}

export function DriveBackupBadge() {
  const { state, status } = useDrive()
  if (!state.enabled) return null
  return <Link className="drive-badge" to="/settings?section=drive" aria-label={'Google Drive backup: ' + status}
    data-status={status === 'Backed up' ? 'saved' : status === 'Action needed' ? 'action' : 'pending'}>
    <span>{status}</span>
  </Link>
}

function backupDate(date: string) { return new Date(date).toLocaleString() }

export function DriveBackupSettings() {
  const drive = useDrive()
  const { data } = useTracker()
  const location = useLocation()
  const section = useRef<HTMLElement>(null)
  const [id, choose] = useState('')
  const [value, setValue] = useState<Preview | null>(null)
  const [keep, setKeep] = useState<{ parents: string[]; revision: string | null } | null>(null)
  const [error, setError] = useState('')
  const hosted = window.location.origin === driveOrigin
  const heads = driveHeads(drive.copies)
  const hasDeviceCopy = !!drive.state.lastBackup || data.drafts.length > 0 || Object.values(data.ledger).some(items => items.length)
  const deviceChanged = drive.state.lastBackup ? drive.state.revision !== drive.state.lastBackup.revision : hasDeviceCopy
  const conflictMessage = !drive.copies.length ? 'The previous Drive backup is unavailable. Save this device’s copy to start a new backup.' :
    deviceChanged ? 'This device and Google Drive have different copies. Preview a Drive backup or save this device’s copy.' :
    'Another backup is available in Google Drive. Preview its records before restoring.'
  const selected = drive.copies.some(copy => copy.id === id) ? id : heads.length === 1 ? heads[0] : drive.copies[0]?.id

  useEffect(() => {
    if (new URLSearchParams(location.search).get('section') === 'drive') section.current?.scrollIntoView({ block: 'start' })
  }, [location.key, location.search])

  async function action(task: () => Promise<unknown>) {
    setError('')
    try { await task() }
    catch (failure) { setError(errorMessage(failure)) }
  }

  return <section ref={section} className="panel form-section drive-settings">
    <h2><Cloud size={20} />Google Drive backup</h2>
    {!drive.state.enabled ? <>
      <p className="section-help">Connect Google Drive to back up your records and restore them on another device. <a
        href={import.meta.env.BASE_URL + 'privacy.html'}>Privacy Policy</a></p>
      {hosted ? <div className="button-row"><button className="button primary" disabled={!drive.online || drive.busy}
        onClick={() => void action(drive.connect)}>Connect Google Drive</button></div> :
        <p className="section-help">Open <a href={driveOrigin}>Profit Tracker on its production address</a> to connect Drive.</p>}
    </> : <>
      <p className="section-help"><strong>{drive.status}</strong>{drive.state.account && ' · ' + drive.state.account.email}</p>
      {drive.state.lastBackup && <p className="section-help">Last successful backup {backupDate(drive.state.lastBackup.date)}.</p>}
      {drive.status === 'Backup pending' && <p className="section-help">Saved on this device. Backup resumes when the app is open and online.</p>}
      {drive.status === 'Local changes' && <p className="section-help">Your changes will be included in the next backup. To save them to Drive now, tap Back up now.</p>}
      {drive.conflict && <div className="notice">{conflictMessage}</div>}
      <div className="button-row">
        {drive.error ? drive.reconnect ?
          <button className="button primary" disabled={!drive.online || drive.busy}
            onClick={() => void action(drive.connect)}>Reconnect Google Drive</button> :
          <button className="button secondary" disabled={!drive.online || drive.busy} onClick={() => void drive.run()}>Retry</button> :
          drive.conflict ?
          hasDeviceCopy && <button className="button secondary" disabled={!drive.online || drive.busy}
            onClick={() => { setValue(null); setKeep({ parents: heads, revision: drive.state.revision }) }}>Use this device copy</button> :
          <button className="button secondary" disabled={!drive.online || drive.busy} onClick={() => void drive.run({})}>Back up now</button>}
        <button className="quiet-button" disabled={!drive.online || drive.busy} onClick={() => void action(drive.disconnect)}>Disconnect</button>
      </div>
      {drive.copies.length > 0 && <div className="drive-restore">
        <label>Drive backup<select value={selected ?? ''} disabled={!drive.online || drive.busy || !!drive.error} onChange={event => choose(event.currentTarget.value)}>
          {drive.copies.map(copy => <option value={copy.id} key={copy.id}>{backupDate(copy.createdTime)}</option>)}
        </select></label>
        <button className="button secondary" disabled={!selected || !drive.online || drive.busy || !!drive.error}
          onClick={() => void action(async () => { setKeep(null); setValue(await drive.preview(selected!)) })}>Preview restore</button>
      </div>}
    </>}
    {drive.recoveries.length > 0 && <details>
      <summary>Previous device copies</summary>
      <ul className="drive-recoveries">{drive.recoveries.map(copy => <li key={copy.id}><button type="button" className="text-action" disabled={drive.busy}
        onClick={() => void action(async () => { setKeep(null); setValue(await drive.preview(copy.id, true)) })}>{backupDate(copy.date)}</button></li>)}</ul>
    </details>}
    {keep && <div className="confirm-box">
      <h3>Back up this device’s copy?</h3>
      <p>Save this device’s records and drafts as a new Drive backup.</p>
      <div className="button-row"><button className="button secondary" onClick={() => setKeep(null)}>Cancel</button>
        <button className="button primary" disabled={!drive.online || drive.busy} onClick={() => { setKeep(null); void drive.run(keep) }}>Save device copy</button></div>
    </div>}
    {value && <div className="confirm-box">
      <h3>Replace records on this device?</h3>
      <p>Backup from {backupDate(value.backup.exportedAt)}. Profit Tracker will save your current records as a previous device copy before restoring.</p>
      <dl className="facts compact">{Object.entries({
        Orders: value.backup.ledger.orders.length, 'Stock purchases': value.backup.ledger.stock.length,
        Expenses: value.backup.ledger.expenses.length, Exchanges: value.backup.ledger.exchanges.length, Drafts: value.backup.drafts.length,
      }).map(([label, count]) => <div key={label}><dt>{label}</dt><dd>{count}</dd></div>)}</dl>
      <div className="button-row"><button className="button secondary" disabled={drive.busy} onClick={() => setValue(null)}>Cancel</button>
        <button className="button danger" disabled={drive.busy || (!!value.source && !drive.online)}
          onClick={() => void action(async () => { await drive.restore(value); setValue(null) })}>Restore backup</button></div>
    </div>}
    {(error || drive.error) && <p className="form-error" role="alert">{error || drive.error}</p>}
    {drive.notice && <p className="section-help" role="status">{drive.notice}</p>}
  </section>
}
