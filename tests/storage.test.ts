import 'fake-indexeddb/auto'
import assert from 'node:assert/strict'
import { beforeEach, test } from 'node:test'
import { encodeBackup, readBackup } from '../src/backup.ts'
import { blankLine, emptyLedger } from '../src/model.ts'
import { dashboard, makeDraft, onHand, postDraft } from '../src/ledger.ts'
import { autosaveDraft, confirmDraft, deleteExchange, deleteExpense, deleteStock, discardDraft, importBackup, readDriveSnapshot, readDriveState, readRecords, readRecoveryCopies, readRecoveryCopy, saveDraft, startDraft, waitForDraftSaves } from '../src/storage.ts'

beforeEach(async () => {
  await importBackup(readBackup(encodeBackup({ ledger: emptyLedger(), drafts: [] })))
})

test('offline edits survive reopening and a new order confirms and queues a backup only once', async () => {
  const draft = await startDraft('order')
  assert.ok(draft.kind === 'order')
  assert.deepEqual(draft.lines, [])
  assert.deepEqual(readBackup(encodeBackup(await readRecords())).drafts, [draft])
  await assert.rejects(confirmDraft(draft.id, 0, () => true), /Add at least one item/)
  const first = { ...draft, revision: 1, customer: 'May' }
  const second = {
    ...first, revision: 2, payment: 'paid' as const,
    lines: [{ ...blankLine(), product: 'Dress', buyThb: '12.50', actualCargoThb: '0', itemMmk: '3500', rate: '100' }],
  }
  await Promise.all([saveDraft(first, 0), saveDraft(second, 1), readRecords().then(records => {
    assert.deepEqual(records.drafts, [second])
    assert.equal(readBackup(encodeBackup(records)).drafts[0].revision, 2)
  })])
  assert.equal(dashboard((await readRecords()).ledger).sellMmk, 0)
  const results = await Promise.allSettled([confirmDraft(draft.id, 2, () => false), confirmDraft(draft.id, 2, () => false)])
  assert.deepEqual(results.map(x => x.status), ['fulfilled', 'rejected'])
  const records = await readRecords()
  assert.equal(records.drafts.length, 0)
  assert.equal(records.ledger.orders.length, 1)
  assert.equal(results[0].status === 'fulfilled' && results[0].value.orderId, records.ledger.orders[0].id)
  assert.equal(records.ledger.stock.length, 1)
  assert.equal(dashboard(records.ledger).finalMmk, 3500)
  assert.equal(dashboard(records.ledger).invest.value, 12.5)
  const drive = await readDriveState()
  assert.ok(drive.revision)
  assert.equal(drive.queued, drive.revision)
  await assert.rejects(saveDraft({ ...second, revision: 3 }, 2), /Reopen/)
  assert.equal((await readRecords()).drafts.length, 0)
})

test('Drive restore checks for changes after preview and retains the device copy atomically', async () => {
  const expense = await startDraft('expense')
  assert.equal(expense.kind, 'expense')
  await saveDraft({ ...expense, description: 'Delivery', amount: '20', revision: 1 }, 0)
  await confirmDraft(expense.id, 1, () => false)
  const incoming = readBackup(encodeBackup({ ledger: emptyLedger(), drafts: [] }))
  const snap = await readDriveSnapshot()
  const restore = {
    expected: snap.records, account: null, deviceRevision: snap.drive.revision,
    baseIds: ['copy-1'], fromDrive: { id: 'copy-1', date: incoming.exportedAt },
  }

  const edit = await startDraft('editExpense', expense.id)
  await assert.rejects(confirmDraft(edit.id, 0, () => false), /back online/)
  await assert.rejects(importBackup(incoming, restore), /Device records changed/)
  assert.equal((await readRecoveryCopies()).length, 0)
  assert.equal((await readRecords()).ledger.expenses[0].id, expense.id)

  const current = await readDriveSnapshot()
  await importBackup(incoming, { ...restore, expected: current.records })
  assert.deepEqual(await readRecords(), { ledger: emptyLedger(), drafts: [] })
  const [copy] = await readRecoveryCopies()
  assert.equal((await readRecoveryCopy(copy.id)).ledger.expenses[0].id, expense.id)
  const stored = await readDriveState()
  assert.deepEqual(stored.baseIds, ['copy-1'])
  assert.equal(stored.lastBackup?.revision, stored.revision)
  assert.equal(stored.queued, null)
})

test('an app update waits for the latest draft and blocks if that save fails', async () => {
  const draft = await startDraft('order')
  assert.ok(draft.kind === 'order')
  const first = { ...draft, revision: 1, customer: 'May' }
  const latest = { ...first, revision: 2, customer: 'May Lin' }
  await Promise.all([
    autosaveDraft(first, 0),
    autosaveDraft(latest, 1),
    waitForDraftSaves().then(async () => assert.deepEqual((await readRecords()).drafts, [latest])),
  ])

  const unsaved = { ...latest, revision: 3, customer: 'May Lin Aye' }
  await Promise.all([
    assert.rejects(autosaveDraft(unsaved, 1), /draft changed elsewhere/),
    assert.rejects(waitForDraftSaves(), /unsaved changes/),
  ])
  assert.deepEqual((await readRecords()).drafts, [latest])
  await saveDraft(unsaved, 2)
  await waitForDraftSaves()
  assert.deepEqual((await readRecords()).drafts, [unsaved])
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

test('stock edits survive backups and respect units sold after the draft opened', async () => {
  const stock = { ...makeDraft('stock', emptyLedger()), product: 'Bag', quantity: '4', actualCargoThb: '12' }
  const ledger = postDraft(emptyLedger(), stock)
  await importBackup(readBackup(encodeBackup({ ledger, drafts: [] })))

  const edit = await startDraft('editStock', stock.id)
  assert.ok(edit.kind === 'editStock')
  assert.equal(edit.product, 'Bag')
  assert.equal(edit.quantity, '4')
  assert.equal((await startDraft('editStock', stock.id)).id, edit.id)
  const updated = { ...edit, revision: 1, product: 'Tote', variant: 'Blue', description: 'Canvas',
    quantity: '1', date: '2026-01-15', buyThb: '25.50' }
  await saveDraft(updated, edit.revision)

  const sale = await startDraft('order', stock.id)
  assert.ok(sale.kind === 'order')
  Object.assign(sale.lines[0], { quantity: '2', itemMmk: '1000', rate: '100' })
  await saveDraft({ ...sale, customer: 'May', revision: 1 }, sale.revision)
  await confirmDraft(sale.id, 1, () => true)
  const records = readBackup(encodeBackup(await readRecords()))
  await importBackup(records)

  await assert.rejects(confirmDraft(edit.id, 1, () => true), /2 units already sold/)
  assert.deepEqual(await readRecords(), { ledger: records.ledger, drafts: [updated] })
  await saveDraft({ ...updated, revision: 2, quantity: '3' }, 1)
  await confirmDraft(edit.id, 2, () => true)
  const saved = await readRecords()
  assert.deepEqual(saved.drafts, [])
  assert.deepEqual(saved.ledger.stock, [{ id: stock.id, product: 'Tote', variant: 'Blue', description: 'Canvas',
    quantity: 3, date: '2026-01-15', buyThb: 25.5, actualCargoThb: 12 }])
  assert.deepEqual(saved.ledger.orders, records.ledger.orders)
  assert.equal(onHand(saved.ledger).get(stock.id), 1)
})

test('only unreferenced stock can be deleted, even when a draft changes concurrently', async () => {
  const book = emptyLedger()
  const first = { ...makeDraft('stock', book), product: 'Tote', quantity: '2' }
  const second = { ...makeDraft('stock', book), product: 'Hat' }
  const ledger = postDraft(postDraft(book, first), second)
  const [tote, hat] = ledger.stock
  await importBackup(readBackup(encodeBackup({ ledger, drafts: [] })))

  const sale = await startDraft('order', tote.id)
  assert.ok(sale.kind === 'order')
  await assert.rejects(deleteStock(tote), /A saved draft uses this stock/)
  Object.assign(sale.lines[0], { itemMmk: '1000', rate: '100' })
  await saveDraft({ ...sale, customer: 'May', revision: 1 }, 0)
  await confirmDraft(sale.id, 1, () => true)
  await assert.rejects(deleteStock(tote), /sold units/)

  const draft = await startDraft('order')
  assert.ok(draft.kind === 'order')
  await assert.rejects(deleteStock({ ...hat, product: 'Old name' }), /stock item changed/)
  const deletion = deleteStock(hat)
  const selectDeleted = saveDraft({ ...draft, revision: 1, lines: [{ ...blankLine(), stockId: hat.id }] }, 0)
  await Promise.all([deletion, assert.rejects(selectDeleted, /stock item is unavailable/)])

  const saved = readBackup(encodeBackup(await readRecords()))
  assert.deepEqual(saved.ledger.stock, [tote])
  assert.equal(saved.ledger.orders[0].lines[0].stockId, tote.id)
  assert.deepEqual(saved.drafts, [draft])
})

test('concurrent confirmations retry duplicate IDs and assign distinct seven-character order IDs', async ({ mock }) => {
  const drafts = await Promise.all(['May', 'Lin'].map(async customer => {
    const draft = await startDraft('order')
    assert.equal(draft.kind, 'order')
    const filled = { ...draft, customer, quotedRate: '100', revision: 1,
      lines: [{ ...blankLine(), product: 'Bag', itemThb: '10' }] }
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
  const purchase = { ...blankLine(), product: 'Scarf', itemMmk: '500', buyThb: '3', rate: '100' }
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

test('an exchange edit survives a backup and replaces its entry within the available MMK', async () => {
  const empty = emptyLedger()
  let ledger = postDraft(empty, {
    ...makeDraft('order', empty), customer: 'May', payment: 'paid',
    lines: [{ ...blankLine(), product: 'Bag', itemMmk: '10000', rate: '100' }],
  })
  ledger = postDraft(ledger, { ...makeDraft('exchange', ledger), remaining: '4000', received: '60' })
  ledger = postDraft(ledger, { ...makeDraft('exchange', ledger), remaining: '2000', received: '20' })
  const [original, other] = ledger.exchanges
  await importBackup(readBackup(encodeBackup({ ledger, drafts: [] })))

  const draft = await startDraft('editExchange', original.id)
  assert.ok(draft.kind === 'editExchange')
  assert.equal((await startDraft('editExchange', original.id)).id, draft.id)
  assert.deepEqual([draft.date, draft.exchanged, draft.received], [original.date, '6000', '60'])

  const changed = { ...draft, revision: 1, date: '2026-01-15', exchanged: '8001', received: '75.25' }
  await saveDraft(changed, 0)
  await importBackup(readBackup(encodeBackup(await readRecords())))
  await assert.rejects(confirmDraft(draft.id, 1, () => true), /exceeds the MMK available/)
  assert.deepEqual((await readRecords()).ledger.exchanges, [original, other])

  await saveDraft({ ...changed, revision: 2, exchanged: '7500' }, 1)
  await confirmDraft(draft.id, 2, () => true)
  const saved = await readRecords()
  assert.deepEqual(saved.drafts, [])
  assert.deepEqual(saved.ledger.exchanges, [{ ...original, date: '2026-01-15', mmk: 7500, thb: 75.25 }, other])
  assert.equal(dashboard(saved.ledger).finalMmk, 500)
  assert.equal(dashboard(saved.ledger).receivedThb, 95.25)
  assert.throws(() => postDraft(saved.ledger, draft), /exchange changed/)
})

test('an expense edit survives a backup and updates the same entry and lifetime costs', async () => {
  const empty = emptyLedger()
  let ledger = postDraft(empty, { ...makeDraft('expense', empty), description: 'Packaging', amount: '12.50' })
  ledger = postDraft(ledger, { ...makeDraft('expense', ledger), description: 'Transport', amount: '5' })
  const [original, other] = ledger.expenses
  await importBackup(readBackup(encodeBackup({ ledger, drafts: [] })))

  const draft = await startDraft('editExpense', original.id)
  assert.ok(draft.kind === 'editExpense')
  assert.equal((await startDraft('editExpense', original.id)).id, draft.id)
  assert.deepEqual([draft.date, draft.description, draft.amount], [original.date, 'Packaging', '12.5'])

  const changed = { ...draft, revision: 1, date: '2026-01-15', description: 'Boxes', amount: '0' }
  await saveDraft(changed, 0)
  await importBackup(readBackup(encodeBackup(await readRecords())))
  await assert.rejects(confirmDraft(draft.id, 1, () => true), /greater than zero/)
  assert.deepEqual((await readRecords()).ledger.expenses, [original, other])

  await saveDraft({ ...changed, revision: 2, amount: '18.25' }, 1)
  await confirmDraft(draft.id, 2, () => true)
  const saved = await readRecords()
  assert.deepEqual(saved.drafts, [])
  assert.deepEqual(saved.ledger.expenses, [{ ...original, date: '2026-01-15', description: 'Boxes', thb: 18.25 }, other])
  assert.equal(dashboard(saved.ledger).generalThb, 23.25)
  assert.equal(dashboard(saved.ledger).profitThb, -23.25)
  assert.throws(() => postDraft(saved.ledger, draft), /expense changed/)
})

test('deleting an expense protects pending edits and recalculates lifetime costs', async () => {
  const empty = emptyLedger()
  let ledger = postDraft(empty, { ...makeDraft('expense', empty), description: 'Packaging', amount: '12.50' })
  ledger = postDraft(ledger, { ...makeDraft('expense', ledger), description: 'Transport', amount: '5' })
  const [packaging, transport] = ledger.expenses
  await importBackup(readBackup(encodeBackup({ ledger, drafts: [] })))

  const draft = await startDraft('editExpense', packaging.id)
  await assert.rejects(deleteExpense(packaging), /A saved draft edits this expense/)
  await discardDraft(draft.id, draft.revision)
  await assert.rejects(deleteExpense({ ...packaging, thb: 8 }), /expense changed/)
  assert.deepEqual((await readRecords()).ledger.expenses, [packaging, transport])

  await deleteExpense(packaging)
  await assert.rejects(deleteExpense(packaging), /expense is unavailable/)
  const saved = readBackup(encodeBackup(await readRecords()))
  assert.deepEqual(saved.ledger.expenses, [transport])
  assert.equal(dashboard(saved.ledger).generalThb, 5)
  assert.equal(dashboard(saved.ledger).profitThb, -5)
})

test('deleting an exchange returns its MMK to the available pool and removes its THB proceeds', async () => {
  const empty = emptyLedger()
  let ledger = postDraft(empty, { ...makeDraft('order', empty), customer: 'May', payment: 'paid',
    lines: [{ ...blankLine(), product: 'Bag', itemMmk: '10000', rate: '100', buyThb: '10' }] })
  ledger = postDraft(ledger, { ...makeDraft('order', ledger), customer: 'Lin', payment: 'paid', receiptCurrency: 'THB',
    lines: [{ ...blankLine(), product: 'Scarf', itemThb: '60', rate: '100', buyThb: '25' }] })
  ledger = postDraft(ledger, { ...makeDraft('exchange', ledger), remaining: '6000', received: '40' })
  ledger = postDraft(ledger, { ...makeDraft('exchange', ledger), remaining: '4000', received: '20' })
  const [original, other] = ledger.exchanges
  await importBackup(readBackup(encodeBackup({ ledger, drafts: [] })))

  const edit = await startDraft('editExchange', original.id)
  await assert.rejects(deleteExchange(original), /A saved draft edits this exchange/)
  await discardDraft(edit.id, edit.revision)
  await assert.rejects(deleteExchange({ ...original, thb: 41 }), /exchange changed/)
  const pendingExchange = await startDraft('exchange')
  await deleteExchange(original)
  await assert.rejects(confirmDraft(pendingExchange.id, pendingExchange.revision, () => true), /Final MMK has changed/)

  const saved = readBackup(encodeBackup(await readRecords()))
  assert.deepEqual(saved.ledger.exchanges, [other])
  const totals = dashboard(saved.ledger)
  assert.deepEqual([totals.finalMmk, totals.exchangedThb, totals.directReceivedThb, totals.invest.value, totals.profitThb],
    [8000, 20, 60, 35, 45])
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
