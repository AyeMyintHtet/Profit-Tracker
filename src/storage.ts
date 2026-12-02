import { openDB } from 'idb'
import type { DBSchema, IDBPDatabase } from 'idb'
import { emptyLedger, exchangeSchema, expenseSchema, newId, stockSchema } from './model.ts'
import type { Draft, DraftKind, Exchange, Expense, Ledger, Records, Stock } from './model.ts'
import { makeDraft, postDraft } from './ledger.ts'
import { encodeBackup, validateBackup } from './backup.ts'
import type { Backup } from './backup.ts'
import { initialDriveState } from './drive-state.ts'
import type { DriveState } from './drive-state.ts'

interface TrackerDB extends DBSchema {
  ledger: { key: string; value: Ledger }
  drafts: { key: string; value: Draft }
  drive: { key: string; value: DriveState }
  recovery: { key: string; value: Backup }
}
let connection: Promise<IDBPDatabase<TrackerDB>> | undefined
function database() {
  if (!connection) {
    connection = openDB<TrackerDB>('profit-tracker', 2, {
      upgrade(db, oldVersion) {
        if (oldVersion < 1) {
          db.createObjectStore('ledger')
          db.createObjectStore('drafts', { keyPath: 'id' })
        }
        db.createObjectStore('drive')
        db.createObjectStore('recovery')
      },
      blocking(_old, _next, event) {
        const db = event.target as IDBDatabase
        db.close()
        connection = undefined
      },
      terminated() { connection = undefined },
    }).catch(error => { connection = undefined; throw error })
  }
  return connection
}

// Enqueue on the input event itself so navigation, export and confirmation see all earlier keystrokes.
let pending: Promise<void> = Promise.resolve()
const unsavedDrafts = new Map<string, Draft>()
const driveEvents = new EventTarget()
const driveChannel = typeof window !== 'undefined' && typeof BroadcastChannel !== 'undefined'
  ? new BroadcastChannel('profit-tracker-backup') : null

function notifyDrive() {
  driveEvents.dispatchEvent(new Event('ledger'))
  driveChannel?.postMessage('ledger')
}

export function subscribeToLedgerChanges(update: () => void) {
  driveEvents.addEventListener('ledger', update)
  driveChannel?.addEventListener('message', update)
  return () => {
    driveEvents.removeEventListener('ledger', update)
    driveChannel?.removeEventListener('message', update)
  }
}
function write<T>(action: () => Promise<T>) {
  const result = pending.then(action)
  pending = result.then(() => {}, () => {})
  return result
}

function nextDriveRevision(state: DriveState | undefined, queue: boolean) {
  const previous = state ?? initialDriveState
  const revision = newId()
  return { ...previous, revision, queued: queue ? revision : previous.queued }
}

export function allowsOfflineConfirmation(kind: DraftKind) {
  return kind === 'order' || kind === 'stock' || kind === 'expense' || kind === 'exchange'
}

export async function readDriveState() {
  await pending
  return (await (await database()).get('drive', 'current')) ?? initialDriveState
}

export function updateDriveState(update: (state: DriveState) => DriveState) {
  return write(async () => {
    const tx = (await database()).transaction('drive', 'readwrite')
    const state = (await tx.store.get('current')) ?? initialDriveState
    const next = update(state)
    if (next !== state) await tx.store.put(next, 'current')
    await tx.done
    return next
  })
}

export async function readDriveSnapshot() {
  await pending
  const tx = (await database()).transaction(['ledger', 'drafts', 'drive'])
  const [ledger, drafts, drive] = await Promise.all([
    tx.objectStore('ledger').get('current'), tx.objectStore('drafts').getAll(), tx.objectStore('drive').get('current'),
  ])
  return { records: { ledger: ledger ?? emptyLedger(), drafts }, drive: drive ?? initialDriveState }
}

export async function readRecoveryCopies() {
  await pending
  const db = await database()
  const tx = db.transaction('recovery')
  const [keys, backups] = await Promise.all([tx.store.getAllKeys(), tx.store.getAll()])
  return keys.map((id, index) => ({ id, date: backups[index].exportedAt })).reverse()
}

export async function readRecoveryCopy(id: string) {
  await pending
  const backup = await (await database()).get('recovery', id)
  if (!backup) throw new Error('This device copy is unavailable.')
  return validateBackup(backup)
}
export async function waitForDraftSaves() {
  let queued: Promise<void>
  do {
    queued = pending
    await queued
  } while (queued !== pending)
  if (unsavedDrafts.size) throw new Error('A draft has unsaved changes. Save it before updating the app.')
}
export async function readRecords(): Promise<Records> {
  await pending
  const db = await database()
  const tx = db.transaction(['ledger', 'drafts'])
  const [ledger, drafts] = await Promise.all([tx.objectStore('ledger').get('current'), tx.objectStore('drafts').getAll()])
  return { ledger: ledger ?? emptyLedger(), drafts: drafts.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)) }
}
export function startDraft(kind: DraftKind, target?: string) {
  return write(async () => {
    const db = await database()
    const tx = db.transaction(['ledger', 'drafts'], 'readwrite')
    const ledger = await tx.objectStore('ledger').get('current') ?? emptyLedger()
    const drafts = tx.objectStore('drafts')
    if (target) {
      const active = (await drafts.getAll()).find(d =>
        (d.kind === 'balance' && kind === 'balance' && d.orderId === target) ||
        (d.kind === 'editOrder' && kind === 'editOrder' && d.orderId === target) ||
        (d.kind === 'editStock' && kind === 'editStock' && d.stockId === target) ||
        (d.kind === 'editExchange' && kind === 'editExchange' && d.exchangeId === target) ||
        (d.kind === 'editExpense' && kind === 'editExpense' && d.expenseId === target) ||
        (d.kind === 'costs' && kind === 'costs' && d.stockId === target))
      if (active) return active
    }
    const draft = makeDraft(kind, ledger, target)
    await Promise.all([drafts.add(draft), tx.done])
    return draft
  })
}
function checkRevision(draft: Draft | undefined, expected: number): asserts draft is Draft {
  if (!draft || draft.revision !== expected) throw new Error('This draft changed elsewhere. Reopen it to see the saved version.')
}
function draftStockIds(draft: Draft) {
  switch (draft.kind) {
    case 'costs':
    case 'editStock': return [draft.stockId]
    case 'order':
    case 'editOrder': return draft.lines.map(line => line.stockId).filter(Boolean)
    default: return []
  }
}
export function autosaveDraft(next: Draft, expected: number) {
  unsavedDrafts.set(next.id, next)
  return saveDraft(next, expected)
}
export function saveDraft(next: Draft, expected: number) {
  return write(async () => {
    const db = await database()
    const tx = db.transaction(['ledger', 'drafts'], 'readwrite')
    const drafts = tx.objectStore('drafts')
    const previous = await drafts.get(next.id)
    checkRevision(previous, expected)
    const previousStock = new Set(draftStockIds(previous))
    const addedStock = draftStockIds(next).filter(id => !previousStock.has(id))
    if (addedStock.length) {
      const ledger = await tx.objectStore('ledger').get('current')
      if (addedStock.some(id => !ledger?.stock.some(item => item.id === id))) {
        throw new Error('A selected stock item is unavailable. Choose another item.')
      }
    }
    await Promise.all([drafts.put(next), tx.done])
    if (unsavedDrafts.get(next.id) === next) unsavedDrafts.delete(next.id)
  })
}
export function discardDraft(id: string, revision: number) {
  const unsaved = unsavedDrafts.get(id)
  return write(async () => {
    const db = await database()
    const tx = db.transaction('drafts', 'readwrite')
    checkRevision(await tx.store.get(id), revision)
    await Promise.all([tx.store.delete(id), tx.done])
    if (unsavedDrafts.get(id) === unsaved) unsavedDrafts.delete(id)
  })
}
export function deleteStock(expected: Stock) {
  return write(async () => {
    const db = await database()
    const tx = db.transaction(['ledger', 'drafts', 'drive'], 'readwrite')
    const ledgerStore = tx.objectStore('ledger')
    const driveStore = tx.objectStore('drive')
    const [ledger, drafts] = await Promise.all([ledgerStore.get('current'), tx.objectStore('drafts').getAll()])
    const item = ledger?.stock.find(item => item.id === expected.id)
    if (!ledger || !item) throw new Error('This stock item is unavailable.')
    if (JSON.stringify(stockSchema.parse(item)) !== JSON.stringify(stockSchema.parse(expected))) {
      throw new Error('This stock item changed. Reopen it to review the current details before deleting it.')
    }
    if (ledger.orders.some(order => order.lines.some(line => line.stockId === item.id))) {
      throw new Error('Stock with sold units cannot be deleted.')
    }
    if (drafts.some(draft => draftStockIds(draft).includes(item.id))) {
      throw new Error('A saved draft uses this stock. Finish or discard the draft before deleting it.')
    }
    const drive = nextDriveRevision(await driveStore.get('current'), false)
    await Promise.all([ledgerStore.put({ ...ledger, stock: ledger.stock.filter(stock => stock.id !== item.id) }, 'current'),
      driveStore.put(drive, 'current'), tx.done])
    notifyDrive()
  })
}
function deleteTransaction(expected: Expense | Exchange) {
  const expense = 'description' in expected
  const name = expense ? 'expense' : 'exchange'
  const schema = expense ? expenseSchema : exchangeSchema
  return write(async () => {
    const db = await database()
    const tx = db.transaction(['ledger', 'drafts', 'drive'], 'readwrite')
    const ledgerStore = tx.objectStore('ledger')
    const driveStore = tx.objectStore('drive')
    const [ledger, drafts] = await Promise.all([ledgerStore.get('current'), tx.objectStore('drafts').getAll()])
    const record = (expense ? ledger?.expenses : ledger?.exchanges)?.find(item => item.id === expected.id)
    if (!ledger || !record) throw new Error(`This ${name} is unavailable.`)
    if (JSON.stringify(schema.parse(record)) !== JSON.stringify(schema.parse(expected))) {
      throw new Error(`This ${name} changed. Review the current details before deleting it.`)
    }
    if (drafts.some(draft => expense ? draft.kind === 'editExpense' && draft.expenseId === record.id :
      draft.kind === 'editExchange' && draft.exchangeId === record.id)) {
      throw new Error(`A saved draft edits this ${name}. Finish or discard the draft before deleting it.`)
    }
    const updated = expense ? { ...ledger, expenses: ledger.expenses.filter(item => item.id !== record.id) } :
      { ...ledger, exchanges: ledger.exchanges.filter(item => item.id !== record.id) }
    const drive = nextDriveRevision(await driveStore.get('current'), false)
    await Promise.all([ledgerStore.put(updated, 'current'), driveStore.put(drive, 'current'), tx.done])
    notifyDrive()
  })
}
export function deleteExpense(expected: Expense) { return deleteTransaction(expected) }
export function deleteExchange(expected: Exchange) { return deleteTransaction(expected) }

export function confirmDraft(id: string, revision: number, online = () => navigator.onLine) {
  return write(async () => {
    const db = await database()
    const tx = db.transaction(['ledger', 'drafts', 'drive'], 'readwrite')
    const draftStore = tx.objectStore('drafts')
    const ledgerStore = tx.objectStore('ledger')
    const driveStore = tx.objectStore('drive')
    const [draft, ledger] = await Promise.all([draftStore.get(id), ledgerStore.get('current')])
    checkRevision(draft, revision)
    const newRecord = allowsOfflineConfirmation(draft.kind)
    if (!newRecord && !online()) throw new Error('Your draft is saved. Confirm it when you are back online.')
    const reservedIds = draft.kind === 'order' ? await draftStore.getAllKeys() : []
    const updated = postDraft(ledger ?? emptyLedger(), draft, reservedIds)
    if (draft.kind === 'editOrder' && ledger) {
      const remaining = new Set(updated.stock.map(item => item.id))
      const removed = new Set(ledger.stock.filter(item => !remaining.has(item.id)).map(item => item.id))
      if (removed.size && (await draftStore.getAll()).some(other => other.id !== id && draftStockIds(other).some(id => removed.has(id)))) {
        throw new Error('Another saved draft uses a purchase you removed. Finish or discard that draft before saving this order.')
      }
    }
    const drive = nextDriveRevision(await driveStore.get('current'), newRecord)
    await Promise.all([ledgerStore.put(updated, 'current'), draftStore.delete(id), driveStore.put(drive, 'current'), tx.done])
    notifyDrive()
    return { draft, orderId: draft.kind === 'order' ? updated.orders.at(-1)?.id : undefined }
  })
}
interface RestoreCheck {
  expected: Records
  account: string | null
  deviceRevision: string | null
  baseIds: string[]
  fromDrive?: { id: string; date: string }
}

export function importBackup(input: Backup, restore?: RestoreCheck) {
  const replacedDrafts = new Map(unsavedDrafts)
  return write(async () => {
    const backup = validateBackup(input)
    const db = await database()
    const tx = db.transaction(['ledger', 'drafts', 'drive', 'recovery'], 'readwrite')
    const drafts = tx.objectStore('drafts')
    const ledger = tx.objectStore('ledger')
    const driveStore = tx.objectStore('drive')
    const writes: Promise<unknown>[] = [tx.done]
    try {
      const state = (await driveStore.get('current')) ?? initialDriveState
      const drive = { ...nextDriveRevision(state, false), queued: null }
      if (restore) {
        const [book, saved] = await Promise.all([ledger.get('current'), drafts.getAll()])
        const current = { ledger: book ?? emptyLedger(), drafts: saved }
        if (unsavedDrafts.size || state.revision !== restore.deviceRevision ||
            (state.account?.sub ?? null) !== restore.account || JSON.stringify(current) !== JSON.stringify(restore.expected)) {
          throw new Error('Device records changed. Open the backup preview again before restoring.')
        }
        if (saved.length || Object.values(current.ledger).some(items => items.length)) {
          const copy: Backup = JSON.parse(encodeBackup(current))
          writes.push(tx.objectStore('recovery').add(copy, copy.exportedAt + '-' + newId()))
        }
        if (restore.fromDrive) {
          drive.baseIds = restore.baseIds
          drive.lastBackup = { ...restore.fromDrive, revision: drive.revision }
          drive.upload = null
        }
      }
      await drafts.clear()
      writes.push(ledger.put(backup.ledger, 'current'), driveStore.put(drive, 'current'))
      for (const draft of backup.drafts) writes.push(drafts.add(draft))
      await Promise.all(writes)
      for (const [id, draft] of replacedDrafts) {
        if (unsavedDrafts.get(id) === draft) unsavedDrafts.delete(id)
      }
      notifyDrive()
    } catch (error) {
      try { tx.abort() } catch { /* The browser may have already aborted the transaction. */ }
      await Promise.allSettled(writes)
      throw error
    }
  })
}
