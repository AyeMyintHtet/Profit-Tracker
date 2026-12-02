import { openDB } from 'idb'
import type { DBSchema, IDBPDatabase } from 'idb'
import { emptyLedger, exchangeSchema, expenseSchema, stockSchema } from './model.ts'
import type { Draft, DraftKind, Exchange, Expense, Ledger, Records, Stock } from './model.ts'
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
const unsavedDrafts = new Map<string, Draft>()
function write<T>(action: () => Promise<T>) {
  const result = pending.then(action)
  pending = result.then(() => {}, () => {})
  return result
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
    const tx = db.transaction(['ledger', 'drafts'], 'readwrite')
    const ledgerStore = tx.objectStore('ledger')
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
    await Promise.all([ledgerStore.put({ ...ledger, stock: ledger.stock.filter(stock => stock.id !== item.id) }, 'current'), tx.done])
  })
}
function deleteTransaction(expected: Expense | Exchange) {
  const expense = 'description' in expected
  const name = expense ? 'expense' : 'exchange'
  const schema = expense ? expenseSchema : exchangeSchema
  return write(async () => {
    const db = await database()
    const tx = db.transaction(['ledger', 'drafts'], 'readwrite')
    const ledgerStore = tx.objectStore('ledger')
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
    await Promise.all([ledgerStore.put(updated, 'current'), tx.done])
  })
}
export function deleteExpense(expected: Expense) { return deleteTransaction(expected) }
export function deleteExchange(expected: Exchange) { return deleteTransaction(expected) }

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
      if (removed.size && (await draftStore.getAll()).some(other => other.id !== id && draftStockIds(other).some(id => removed.has(id)))) {
        throw new Error('Another saved draft uses a purchase you removed. Finish or discard that draft before saving this order.')
      }
    }
    await Promise.all([ledgerStore.put(updated, 'current'), draftStore.delete(id), tx.done])
    return { draft, orderId: draft.kind === 'order' ? updated.orders.at(-1)?.id : undefined }
  })
}
export function importBackup(input: Backup) {
  const replacedDrafts = new Map(unsavedDrafts)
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
      for (const [id, draft] of replacedDrafts) {
        if (unsavedDrafts.get(id) === draft) unsavedDrafts.delete(id)
      }
    } catch (error) {
      try { tx.abort() } catch { /* The browser may have already aborted the transaction. */ }
      await Promise.allSettled(writes)
      throw error
    }
  })
}
