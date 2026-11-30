import { openDB } from 'idb'
import type { DBSchema, IDBPDatabase } from 'idb'
import { emptyLedger } from './model.ts'
import type { Draft, DraftKind, Ledger, Records } from './model.ts'
import { makeDraft, postDraft } from './ledger.ts'
import { validateBackup } from './backup.ts'
import type { Backup } from './backup.ts'

interface TrackerDB extends DBSchema {
  ledger: { key: string; value: Ledger }
  drafts: { key: string; value: Draft }
}
let connection: Promise<IDBPDatabase<TrackerDB>> | undefined
function database() {
  if (!connection) {
    connection = openDB<TrackerDB>('profit-tracker', 1, {
      upgrade(db) {
        db.createObjectStore('ledger')
        db.createObjectStore('drafts', { keyPath: 'id' })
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
function write<T>(action: () => Promise<T>) {
  const result = pending.then(action)
  pending = result.then(() => {}, () => {})
  return result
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
export function saveDraft(next: Draft, expected: number) {
  return write(async () => {
    const db = await database()
    const tx = db.transaction('drafts', 'readwrite')
    checkRevision(await tx.store.get(next.id), expected)
    await Promise.all([tx.store.put(next), tx.done])
  })
}
export function discardDraft(id: string, revision: number) {
  return write(async () => {
    const db = await database()
    const tx = db.transaction('drafts', 'readwrite')
    checkRevision(await tx.store.get(id), revision)
    await Promise.all([tx.store.delete(id), tx.done])
  })
}
export function confirmDraft(id: string, revision: number, online = () => navigator.onLine) {
  return write(async () => {
    const db = await database()
    const tx = db.transaction(['ledger', 'drafts'], 'readwrite')
    const draftStore = tx.objectStore('drafts')
    const ledgerStore = tx.objectStore('ledger')
    const [draft, ledger] = await Promise.all([draftStore.get(id), ledgerStore.get('current')])
    checkRevision(draft, revision)
    if (!online()) throw new Error('Your draft is saved. Confirm it when you are back online.')
    const reservedIds = draft.kind === 'order' ? await draftStore.getAllKeys() : []
    const updated = postDraft(ledger ?? emptyLedger(), draft, reservedIds)
    if (draft.kind === 'editOrder' && ledger) {
      const remaining = new Set(updated.stock.map(item => item.id))
      const removed = new Set(ledger.stock.filter(item => !remaining.has(item.id)).map(item => item.id))
      if (removed.size && (await draftStore.getAll()).some(other => other.id !== id && (
        (other.kind === 'costs' && removed.has(other.stockId)) ||
        ((other.kind === 'order' || other.kind === 'editOrder') && other.lines.some(line => removed.has(line.stockId)))
      ))) throw new Error('Another saved draft uses a purchase you removed. Finish or discard that draft before saving this order.')
    }
    await Promise.all([ledgerStore.put(updated, 'current'), draftStore.delete(id), tx.done])
    return { draft, orderId: draft.kind === 'order' ? updated.orders.at(-1)?.id : undefined }
  })
}
export function importBackup(input: Backup) {
  return write(async () => {
    const backup = validateBackup(input)
    const db = await database()
    const tx = db.transaction(['ledger', 'drafts'], 'readwrite')
    const drafts = tx.objectStore('drafts')
    const writes: Promise<unknown>[] = [tx.done]
    try {
      await drafts.clear()
      writes.push(tx.objectStore('ledger').put(backup.ledger, 'current'))
      for (const draft of backup.drafts) writes.push(drafts.add(draft))
      await Promise.all(writes)
    } catch (error) {
      try { tx.abort() } catch { /* The browser may have already aborted the transaction. */ }
      await Promise.allSettled(writes)
      throw error
    }
  })
}
