import { encodeBackup, readBackup } from './backup.ts'
import { driveSession, getDriveCopy, listDriveCopies, ReconnectDriveError, reserveDriveFile, uploadDriveCopy } from './drive-client.ts'
import { driveHeads, sameHeads } from './drive-state.ts'
import type { DriveCopy, DriveUpload } from './drive-state.ts'
import { readDriveSnapshot, readDriveState, updateDriveState } from './storage.ts'

export async function backupWorkspace<T>(action: () => Promise<T>) {
  return navigator.locks ? navigator.locks.request('profit-tracker-drive', action) : action()
}

type Session = Awaited<ReturnType<typeof driveSession>>

export async function connectedDrive(session: Session) {
  const state = await updateDriveState(current => {
    if (!current.enabled) throw new Error('Google Drive is disconnected on this device.')
    if (current.account && current.account.sub !== session.account.sub) {
      throw new ReconnectDriveError('Reconnect with ' + current.account.email + ' to back up this device.')
    }
    return current.account ? current : { ...current, account: session.account }
  })
  return state
}

async function listWithKnownCopies(session: Session, ids: string[]) {
  const copies = await listDriveCopies(session)
  for (const id of ids) {
    if (copies.some(copy => copy.id === id)) continue
    const copy = await getDriveCopy(session, id)
    if (copy) copies.push(copy)
  }
  return copies.sort((a, b) => b.createdTime.localeCompare(a.createdTime) || a.id.localeCompare(b.id))
}

export async function readDriveCopies(session: Session) {
  const { baseIds, upload } = await connectedDrive(session)
  return listWithKnownCopies(session, [...baseIds, ...(upload ? [upload.id] : [])])
}

type ManualBackup = { parents?: string[]; revision?: string | null }

export async function syncDrive(manual: ManualBackup | undefined, started: () => void) {
  const session = await driveSession()
  const copies = await readDriveCopies(session)
  let state = await readDriveState()
  let parents = driveHeads(copies)

  async function finish(upload: DriveUpload, copy: DriveCopy) {
    state = await updateDriveState(current => {
      if (current.account?.sub !== session.account.sub || current.upload?.id !== upload.id) return current
      return {
        ...current, baseIds: [copy.id], upload: null,
        queued: current.queued === upload.queued ? null : current.queued,
        lastBackup: { id: copy.id, date: copy.createdTime, revision: upload.revision },
      }
    })
    if (!copies.some(file => file.id === copy.id)) copies.unshift(copy)
    parents = driveHeads(copies)
  }

  if (state.upload) {
    const upload = state.upload
    const existing = copies.find(copy => copy.id === upload.id)
    if (existing) await finish(upload, existing)
    else if (sameHeads(parents, upload.parents)) {
      started()
      await finish(upload, await uploadDriveCopy(session, upload))
    }
  }

  const changedInDrive = !sameHeads(parents, state.baseIds)
  if (manual?.parents && (!sameHeads(parents, manual.parents) || state.revision !== manual.revision)) {
    throw new Error('A backup or device record changed. Review the copies again before continuing.')
  }
  if (changedInDrive && !manual?.parents) return { state, copies, conflict: true }

  const snapshot = await readDriveSnapshot()
  const hasRecords = snapshot.records.drafts.length > 0 || Object.values(snapshot.records.ledger).some(items => items.length)
  if (!manual && !snapshot.drive.queued && (snapshot.drive.lastBackup || !hasRecords)) {
    return { state: snapshot.drive, copies, conflict: false }
  }
  if (snapshot.drive.lastBackup?.revision === snapshot.drive.revision && !state.upload && !changedInDrive && !manual) {
    return { state: snapshot.drive, copies, conflict: false }
  }
  const backup = encodeBackup(snapshot.records)
  readBackup(backup)
  const id = await reserveDriveFile(session)
  const upload = { id, backup, parents, revision: snapshot.drive.revision, queued: snapshot.drive.queued }
  await updateDriveState(current => {
    if (current.account?.sub !== session.account.sub || current.upload?.id !== state.upload?.id ||
        !sameHeads(current.baseIds, state.baseIds) || (manual?.parents && current.revision !== manual.revision)) {
      throw new Error('The backup changed in another tab. Try again.')
    }
    return { ...current, upload }
  })
  started()
  await finish(upload, await uploadDriveCopy(session, upload))
  return { state, copies, conflict: !sameHeads(parents, state.baseIds) }
}
