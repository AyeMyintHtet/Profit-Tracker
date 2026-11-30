import 'fake-indexeddb/auto'
import assert from 'node:assert/strict'
import { beforeEach, test } from 'node:test'
import { encodeBackup, readBackup } from '../src/backup.ts'
import { emptyLedger } from '../src/model.ts'
import { dashboard, makeDraft, onHand, postDraft } from '../src/ledger.ts'
import { confirmDraft, discardDraft, importBackup, readRecords, saveDraft, startDraft } from '../src/storage.ts'

beforeEach(async () => {
  await importBackup(readBackup(encodeBackup({ ledger: emptyLedger(), drafts: [] })))
})

test('offline edits survive reopening, export includes the latest keystroke, and reconnect confirms only once', async () => {
  const draft = await startDraft('order')
  assert.ok(draft.kind === 'order')
  const first = { ...draft, revision: 1, customer: 'May' }
  const second = {
    ...first, revision: 2, payment: 'paid' as const,
    lines: [{ ...first.lines[0], product: 'Dress', buyThb: '12.50', actualCargoThb: '0', itemMmk: '3500', rate: '100' }],
  }
  await Promise.all([saveDraft(first, 0), saveDraft(second, 1), readRecords().then(records => {
    assert.deepEqual(records.drafts, [second])
    assert.equal(readBackup(encodeBackup(records)).drafts[0].revision, 2)
  })])
  await assert.rejects(confirmDraft(draft.id, 2, () => false), /back online/)
  assert.equal(dashboard((await readRecords()).ledger).sellMmk, 0)
  const results = await Promise.allSettled([confirmDraft(draft.id, 2, () => true), confirmDraft(draft.id, 2, () => true)])
  assert.deepEqual(results.map(x => x.status), ['fulfilled', 'rejected'])
  const records = await readRecords()
  assert.equal(records.drafts.length, 0)
  assert.equal(records.ledger.orders.length, 1)
  assert.equal(results[0].status === 'fulfilled' && results[0].value.orderId, records.ledger.orders[0].id)
  assert.equal(records.ledger.stock.length, 1)
  assert.equal(dashboard(records.ledger).finalMmk, 3500)
  assert.equal(dashboard(records.ledger).invest.value, 12.5)
  await assert.rejects(saveDraft({ ...second, revision: 3 }, 2), /Reopen/)
  assert.equal((await readRecords()).drafts.length, 0)
})

test('competing stock sales commit atomically and leave the rejected order as a draft', async () => {
  const item = { ...makeDraft('stock', emptyLedger()), product: 'Bag', quantity: '1' }
  const ledger = postDraft(emptyLedger(), item)
  const drafts = ['May', 'Lin'].map(name => {
    const draft = makeDraft('order', ledger, item.id)
    draft.customer = name
    draft.lines[0].itemMmk = '1000'
    draft.lines[0].rate = '100'
    return draft
  })
  await importBackup(readBackup(encodeBackup({ ledger, drafts })))
  const results = await Promise.allSettled(drafts.map(draft => confirmDraft(draft.id, 0, () => true)))
  assert.equal(results.filter(x => x.status === 'fulfilled').length, 1)
  const records = await readRecords()
  assert.equal(records.ledger.orders.length, 1)
  assert.equal(records.ledger.customers.length, 1)
  assert.equal(onHand(records.ledger).get(item.id), 0)
  assert.equal(records.drafts.length, 1)
})

test('concurrent confirmations retry duplicate IDs and assign distinct seven-character order IDs', async ({ mock }) => {
  const drafts = await Promise.all(['May', 'Lin'].map(async customer => {
    const draft = await startDraft('order')
    assert.equal(draft.kind, 'order')
    const filled = { ...draft, customer, quotedRate: '100', revision: 1 }
    Object.assign(filled.lines[0], { product: 'Bag', itemThb: '10' })
    await saveDraft(filled, 0)
    return filled
  }))
  let attempt = 0
  mock.method(globalThis.crypto, 'getRandomValues', (bytes: Uint8Array) => {
    bytes.fill(0)
    bytes[6] = [0, 24, 24, 25][attempt++]
    return bytes
  })

  await Promise.all(drafts.map(draft => confirmDraft(draft.id, 1, () => true)))
  const records = readBackup(encodeBackup(await readRecords()))
  assert.deepEqual(records.ledger.orders.map(order => order.id), ['AAAAAA2', 'AAAAAA3'])
  assert.equal(attempt, 4)
})

test('an order edit survives a backup and replaces the order and its stock allocations', async () => {
  const stock = { ...makeDraft('stock', emptyLedger()), product: 'Bag', quantity: '2' }
  let ledger = postDraft(emptyLedger(), stock)
  const [stockPurchase] = ledger.stock
  const original = { ...makeDraft('order', ledger, stock.id), customer: 'May', payment: 'paid' as const }
  original.lines[0].itemMmk = '1000'
  original.lines[0].rate = '100'
  const purchase = { ...makeDraft('order', ledger).lines[0], product: 'Scarf', itemMmk: '500', buyThb: '3', rate: '100' }
  original.lines.push(purchase)
  ledger = postDraft(ledger, original)
  const originalId = ledger.orders[0].id
  await importBackup(readBackup(encodeBackup({ ledger, drafts: [] })))

  const edit = await startDraft('editOrder', originalId)
  assert.equal((await startDraft('editOrder', originalId)).id, edit.id)
  assert.ok(edit.kind === 'editOrder')
  assert.equal(edit.customer, 'May')
  assert.equal(edit.lines[1].buyThb, '3')
  assert.equal(edit.lines[1].stockId, '')
  assert.deepEqual(readBackup(encodeBackup(await readRecords())).drafts, [edit])
  const updated = { ...edit, revision: 1, date: '2026-01-01', customer: 'Lin', payment: 'partial' as const, left: '800',
    lines: [{ ...edit.lines[0], quantity: '2', itemMmk: '1200' }] }
  await saveDraft(updated, 0)
  const costs = await startDraft('costs', purchase.id)
  await assert.rejects(confirmDraft(edit.id, 1, () => true), /Another saved draft uses a purchase/)
  await discardDraft(costs.id, costs.revision)

  await importBackup(readBackup(encodeBackup(await readRecords())))
  await confirmDraft(edit.id, 1, () => true)
  const saved = await readRecords()
  assert.deepEqual(saved.drafts, [])
  assert.deepEqual(saved.ledger.stock, [stockPurchase])
  assert.equal(onHand(saved.ledger).get(stock.id), 0)
  assert.equal(saved.ledger.orders.length, 1)
  const [order] = saved.ledger.orders
  assert.equal(order.id, originalId)
  assert.equal(order.number, 1)
  assert.equal(order.date, '2026-01-01')
  assert.equal(saved.ledger.customers.find(customer => customer.id === order.customerId)?.name, 'Lin')
  assert.equal(dashboard(saved.ledger).finalMmk, 1600)
})

test('invalid and interrupted imports preserve the complete previous ledger and drafts', async () => {
  const old = postDraft(emptyLedger(), { ...makeDraft('expense', emptyLedger()), description: 'Shipping bags', amount: '12.50' })
  const oldDraft = makeDraft('order', old)
  await importBackup(readBackup(encodeBackup({ ledger: old, drafts: [oldDraft] })))
  const before = await readRecords()
  const nextDraft = makeDraft('expense', emptyLedger())
  const replacement = readBackup(encodeBackup({ ledger: emptyLedger(), drafts: [nextDraft] }))
  const invalid = structuredClone(replacement)
  invalid.ledger.exchanges.push({ id: 'bad', date: '2026-01-01', mmk: 1000, thb: 10 })
  await assert.rejects(importBackup(invalid), /inconsistent/)
  assert.deepEqual(await readRecords(), before)

  const original = IDBObjectStore.prototype.add
  IDBObjectStore.prototype.add = function () { throw new DOMException('Interrupted import', 'QuotaExceededError') }
  try {
    await assert.rejects(importBackup(replacement), /Interrupted import/)
  } finally { IDBObjectStore.prototype.add = original }
  assert.deepEqual(await readRecords(), before)
  await importBackup(replacement)
  await importBackup(replacement)
  assert.deepEqual(await readRecords(), { ledger: emptyLedger(), drafts: [nextDraft] })
})
