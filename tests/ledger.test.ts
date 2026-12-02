import assert from 'node:assert/strict'
import { test } from 'node:test'
import { blankLine, emptyLedger } from '../src/model.ts'
import { dashboard, makeDraft, onHand, orderMmk, orderProfitThb, orderThb, postDraft, stockValue } from '../src/ledger.ts'
import { draftLineProfit, draftLineTotals, formatUnitQuote, InputIssue, lineTotals, numberInputError, readNumber } from '../src/money.ts'
import { encodeBackup, readBackup } from '../src/backup.ts'
import { receiptData } from '../src/receipt-data.ts'

test('purchase, stock sale, partial collection and manual exchange use the lifetime rules', () => {
  const stock = { ...makeDraft('stock', emptyLedger()), product: 'Linen shirt', quantity: '2', buyThb: '100', actualCargoThb: '20' }
  let book = postDraft(emptyLedger(), stock)
  assert.deepEqual(dashboard(book).sold, { value: 0, partial: false })
  assert.deepEqual(dashboard(book).unsold, { value: 240, partial: false })
  assert.deepEqual(stockValue(book.stock, item => item.quantity, { includeCargo: false }), { value: 200, partial: false })
  assert.equal(dashboard(book).profitThb, -240)
  const order = makeDraft('order', book, stock.id)
  Object.assign(order, { customer: 'မေ', payment: 'partial', left: '9950' })
  Object.assign(order.lines[0], { itemThb: '130', cargoThb: '20', rate: '133' })
  book = postDraft(book, order)
  let totals = dashboard(book)
  assert.equal(totals.invest.value, 240)
  assert.equal(totals.sold.value, 120)
  assert.equal(totals.unsold.value, 120)
  assert.equal(onHand(book).get(stock.id), 1)
  assert.equal(totals.sellThb, 150)
  assert.equal(totals.profitThb, -240)
  assert.equal(totals.sellMmk, 19950)
  assert.equal(formatUnitQuote(130, null, 133), '130 THB / 17,290 MMK')
  assert.equal(totals.suspendMmk, 9950)
  assert.equal(totals.finalMmk, 10000)
  const exchange = { ...makeDraft('exchange', book), remaining: '4000', received: '44' }
  book = postDraft(book, exchange)
  book = postDraft(book, { ...makeDraft('expense', book), description: 'Packaging', amount: '8.25' })
  totals = dashboard(book)
  assert.equal(totals.finalMmk, 4000)
  assert.equal(totals.receivedThb, 44)
  assert.equal(totals.generalThb, 8.25)
  assert.equal(totals.invest.value, 248.25)
  assert.equal(totals.profitThb, -204.25)
  const costs = makeDraft('costs', book, stock.id)
  assert.equal(dashboard(postDraft(book, { ...costs, actualCargoThb: '' })).profitThb, null)
  const update = { ...makeDraft('balance', book, book.orders[0].id), left: '0' }
  const paid = postDraft(book, update)
  assert.equal(dashboard(paid).suspendMmk, 0)
  assert.equal(dashboard(paid).finalMmk, 13950)
  assert.equal(dashboard(paid).sellMmk, 19950)
  assert.throws(() => postDraft(paid, update), /balance has changed/)
  assert.throws(() => postDraft(book, { ...update, left: '19950' }), /already been exchanged/)
  const cleared = postDraft(paid, { ...makeDraft('exchange', paid), remaining: '0', received: '200.30' })
  assert.equal(dashboard(cleared).finalMmk, 0)
  assert.equal(dashboard(cleared).receivedThb, 244.3)
  assert.equal(dashboard(cleared).profitThb, -3.95)
})

test('an exchange draft requires review if the collected pool changes before confirmation', () => {
  const order = makeDraft('order', emptyLedger())
  order.customer = 'May'
  order.payment = 'partial'
  order.left = '10000'
  order.lines.push({ ...blankLine(), product: 'Scarf', itemMmk: '20000', rate: '100' })
  const first = postDraft(emptyLedger(), order)
  const exchange = { ...makeDraft('exchange', first), remaining: '0', received: '75' }
  const collected = postDraft(first, { ...makeDraft('balance', first, first.orders[0].id), left: '0' })
  assert.throws(() => postDraft(collected, exchange), /Final MMK has changed/)
  assert.throws(() => postDraft(first, { ...exchange, remaining: '10001' }), /less than the available/)
  assert.equal(dashboard(collected).finalMmk, 20000)
})

test('preserves individual quotes, reuses a customer, and counts direct purchases once', () => {
  const book = emptyLedger()
  const draft = makeDraft('order', book)
  draft.customer = '  May  Aye '
  draft.lines = [
    { ...blankLine(), product: 'Tee', variant: 'Green', itemThb: '12.50', rate: '133', buyThb: '10', actualCargoThb: '0' },
    { ...blankLine(), product: 'Tee', variant: 'Green', itemThb: '15', itemMmk: '2400', rate: '133', buyThb: '11', actualCargoThb: '2' },
  ]
  const posted = postDraft(book, draft)
  assert.equal(posted.orders[0].lines[0].totalMmk, 1663)
  assert.equal(posted.orders[0].lines[1].totalMmk, 2400)
  assert.equal(posted.orders[0].leftMmk, 4063)
  assert.equal(dashboard(posted).invest.value, 23)
  assert.equal(dashboard(posted).unsold.value, 0)
  const next = makeDraft('order', posted)
  next.customer = 'may aye'
  next.lines.push({ ...blankLine(), product: 'Bag', itemMmk: '3000', rate: '100', buyThb: '4', actualCargoThb: '0' })
  const updated = postDraft(posted, next)
  assert.equal(updated.customers.length, 1)
  assert.equal(updated.orders[0].customerId, updated.orders[1].customerId)
  assert.equal(dashboard(updated).sellPartial, false)
  assert.equal(dashboard(updated).sellThb, 57.5)
  assert.equal(dashboard(updated).profitThb, -27)
})

test('numeric edits reject nonnumeric input and retain valid decimal drafts', () => {
  assert.equal(numberInputError('', 'quantity'), undefined)
  assert.equal(numberInputError('004', 'mmk'), undefined)
  for (const value of ['3.5', '1,000', '-2', '2e3', '3 units']) {
    assert.equal(numberInputError(value, 'quantity'), 'Enter a whole number.')
  }
  for (const value of ['.', ',5', '12.', '12,50']) {
    assert.equal(numberInputError(value, 'thb'), undefined)
  }
  for (const value of ['1.234', '1.2,3', '1 200', '12 THB']) {
    assert.match(numberInputError(value, 'thb') ?? '', /2 decimal places/)
  }
  assert.equal(numberInputError('133.12345678', 'rate'), undefined)
  assert.match(numberInputError('133.123456789', 'rate') ?? '', /8 decimal places/)
  assert.equal(readNumber(',5', 'thb', 'price'), 0.5)
  assert.throws(() => readNumber('.', 'thb', 'price'), /Enter a number/)
})

test('rounds converted MMK once per extended line and keeps unknown currency distinct from zero', () => {
  const base = { itemThb: .05, itemMmk: null, cargoThb: null, cargoMmk: null, rate: 10 }
  assert.equal(lineTotals(base, 3).totalMmk, 2)
  assert.deepEqual(lineTotals({ ...base, itemThb: null, itemMmk: 500, rate: null }, 2),
    { totalMmk: 1000, totalThb: null, thbPartial: false })
  assert.deepEqual(lineTotals({ ...base, itemThb: 10, itemMmk: 500, cargoMmk: 50, rate: null }, 2),
    { totalMmk: 1100, totalThb: 20, thbPartial: true })
  assert.deepEqual(lineTotals({ ...base, itemThb: 0, rate: null }, 1), { totalMmk: 0, totalThb: 0, thbPartial: false })
  const line = { ...blankLine(), itemThb: '12,50' }
  assert.equal(draftLineTotals(line).totalThb, 12.5)
  assert.equal(draftLineTotals(line).totalMmk, null)
  assert.equal(readNumber('', 'thb', 'price'), null)
  assert.throws(() => readNumber('0', 'rate', 'rate'), /greater than zero/)
  assert.throws(() => readNumber('12.50', 'mmk', 'price'), /whole number/)
  assert.throws(() => readNumber('-1', 'thb', 'price'), /Enter a number/)
  assert.throws(() => lineTotals({ ...base, rate: null }, 1), /rate or the MMK/)
})

test('order pricing requires THB amounts or a rate and lets existing partial orders be fixed', () => {
  const book = emptyLedger()
  const line = { ...blankLine(), product: 'Bag', itemMmk: '3000', cargoMmk: '500' }
  const order = { ...makeDraft('order', book), customer: 'May', lines: [line] }
  assert.throws(() => postDraft(book, order), error => error instanceof InputIssue && error.field === 'quotedRate')
  line.itemThb = '30'
  assert.throws(() => postDraft(book, order), error => error instanceof InputIssue && error.field === 'quotedRate')
  line.cargoThb = '5'
  const posted = postDraft(book, order)
  assert.equal(dashboard(posted).sellThb, 35)

  const [saved] = posted.orders[0].lines
  const partial = { ...saved, cargoThb: null }
  posted.orders[0].lines[0] = { ...partial, ...lineTotals(partial, partial.quantity) }
  const { ledger: legacy } = readBackup(encodeBackup({ ledger: posted, drafts: [] }))
  assert.equal(dashboard(legacy).sellPartial, true)
  assert.deepEqual(orderThb(legacy.orders[0]), { value: 30, partial: true })
  const edit = makeDraft('editOrder', legacy, legacy.orders[0].id)
  assert.throws(() => postDraft(legacy, edit), error => error instanceof InputIssue && error.field === 'quotedRate')
  edit.quotedRate = '100'
  const totals = dashboard(postDraft(legacy, edit))
  assert.equal(totals.sellPartial, false)
  assert.equal(totals.sellThb, 35)
  assert.equal(totals.sellMmk, 3500)
})

test('line profit includes cargo and quantity and uses THB costs and the quoted rate', () => {
  const line = { ...blankLine(), quantity: '3', buyThb: '70', actualCargoThb: '10', itemThb: '100', cargoThb: '20' }
  assert.deepEqual(draftLineProfit(line), { value: 120 })
  assert.match(draftLineProfit({ ...line, cargoThb: '', cargoMmk: '2000' }).error ?? '', /exchange rate/)

  const mmk = { ...line, itemThb: '', itemMmk: '10000', cargoThb: '', cargoMmk: '2000' }
  assert.match(draftLineProfit(mmk).error ?? '', /exchange rate/)
  assert.deepEqual(draftLineProfit({ ...mmk, rate: '100' }), { value: 120 })

  const fromStock = { ...line, stockId: 'stock' }
  assert.deepEqual(draftLineProfit(fromStock, { buyThb: 125, actualCargoThb: 0 }), { value: -15 })
  assert.match(draftLineProfit(fromStock, { buyThb: 125, actualCargoThb: null }).error ?? '', /costs in Stock/)
})

test('each item charges its own delivery once across all units at the quoted order rate', () => {
  const book = emptyLedger()
  const draft = { ...makeDraft('order', book), customer: 'May', quotedRate: '100' }
  draft.lines.push({ ...blankLine(), product: 'Bag', quantity: '2', itemThb: '50', buyThb: '30', deliveryThb: '6.25' })
  draft.lines.push({ ...blankLine(), product: 'Scarf', itemMmk: '30000', buyThb: '200', deliveryThb: '3.75' })
  const posted = postDraft(book, draft)
  const [order] = posted.orders
  assert.deepEqual(order.lines.map(line => [line.rate, line.totalThb]), [[100, 100], [100, 300]])
  assert.deepEqual(order.lines.map(line => [line.deliveryThb, line.deliveryMmk]), [[6.25, 625], [3.75, 375]])
  const receipt = receiptData(order, 'May')
  assert.deepEqual(receipt.items.map(item => item.price), [10625, 30375])
  assert.equal(receipt.subtotal, 41000)
  assert.equal(orderMmk(order), 41000)
  assert.equal(order.leftMmk, 41000)
  assert.deepEqual(orderThb(order), { value: 410, partial: false })
  assert.equal(dashboard(posted).sellThb, 410)
  assert.equal(orderProfitThb(posted, order), 140)
  const edit = makeDraft('editOrder', posted, order.id)
  assert.deepEqual(edit.lines.map(line => line.deliveryThb), ['6.25', '3.75'])
  edit.lines[0].deliveryThb = ''
  const pending = postDraft(posted, edit)
  assert.equal(orderProfitThb(pending, pending.orders[0]), null)
  assert.equal(dashboard(pending).deliveryCostsThb, 3.75)
  edit.lines[0].deliveryThb = '0'
  const edited = postDraft(posted, edit)
  assert.equal(orderProfitThb(edited, edited.orders[0]), 140)
  assert.equal(orderMmk(edited.orders[0]), 40375)
  assert.equal(dashboard(edited).deliveryCostsThb, 3.75)
  edit.lines = edit.lines.slice(1)
  assert.equal(orderMmk(postDraft(posted, edit).orders[0]), 30375)
  const paid = postDraft(posted, { ...makeDraft('balance', posted, order.id), left: '0' })
  assert.equal(dashboard(paid).finalMmk, 41000)
  assert.deepEqual(readBackup(encodeBackup({ ledger: paid, drafts: [] })).ledger, paid)
  const exchanged = postDraft(paid, { ...makeDraft('exchange', paid), remaining: '0', received: '410' })
  const totals = dashboard(exchanged)
  assert.equal(totals.deliveryCostsThb, 10)
  assert.deepEqual(totals.invest, { value: 270, partial: false })
  assert.equal(totals.sold.value, 260)
  assert.equal(totals.unsold.value, 0)
  assert.equal(totals.profitThb, 140)
  const withExpense = dashboard(postDraft(exchanged, { ...makeDraft('expense', exchanged), description: 'Packaging', amount: '5' }))
  assert.equal(withExpense.invest.value, 275)
  assert.equal(withExpense.profitThb, 135)
  const incomplete = dashboard({ ...exchanged, stock: exchanged.stock.map(item => ({ ...item, buyThb: null, actualCargoThb: null })) })
  assert.deepEqual(incomplete.invest, { value: 10, partial: true })
  assert.equal(incomplete.profitThb, null)
})

test('order discounts reduce payment, sales and profit and appear separately on the receipt', () => {
  const book = emptyLedger()
  const draft = { ...makeDraft('order', book), customer: 'May', quotedRate: '100',
    discountMmk: '1500', payment: 'partial' as const, left: '2000' }
  draft.lines.push({ ...blankLine(), product: 'Bag', quantity: '2', itemThb: '50', buyThb: '30', deliveryThb: '10' })
  const saved = postDraft(book, draft)
  const [order] = saved.orders
  assert.equal(order.lines[0].totalMmk, 10000)
  assert.equal(orderMmk(order), 9500)
  assert.equal(order.leftMmk, 2000)
  assert.deepEqual(orderThb(order), { value: 95, partial: false })
  assert.equal(orderProfitThb(saved, order), 25)
  assert.equal(dashboard(saved).sellMmk, 9500)
  assert.equal(dashboard(saved).sellThb, 95)
  assert.equal(dashboard(saved).finalMmk, 7500)
  const { subtotal, shipping, discount, total } = receiptData(order, 'May')
  assert.deepEqual({ subtotal, shipping, discount, total }, { subtotal: 11000, shipping: 1000, discount: 1500, total: 9500 })

  const edit = makeDraft('editOrder', saved, order.id)
  assert.equal(edit.discountMmk, '1500')
  const backup = readBackup(encodeBackup({ ledger: saved, drafts: [edit] }))
  assert.equal(backup.ledger.orders[0].discountMmk, 1500)
  assert.deepEqual(backup.drafts, [edit])
  const edited = postDraft(saved, { ...edit, discountMmk: '' })
  assert.equal(orderMmk(edited.orders[0]), 11000)
  assert.equal(receiptData(edited.orders[0], 'May').discount, 0)
  assert.throws(() => postDraft(saved, { ...makeDraft('balance', saved, order.id), left: '9501' }), /cannot exceed the order total/)
  const exchanged = postDraft(saved, { ...makeDraft('exchange', saved), remaining: '0', received: '75' })
  assert.throws(() => postDraft(exchanged, { ...makeDraft('editOrder', exchanged, order.id), discountMmk: '1600' }), /already been exchanged/)

  assert.throws(() => postDraft(book, { ...draft, discountMmk: '11001' }), /Discount cannot exceed/)
  assert.throws(() => postDraft(book, { ...draft, left: '9501' }), /cannot exceed the order total/)
  const free = postDraft(book, { ...draft, discountMmk: '11000', payment: 'unpaid' })
  assert.equal(free.orders[0].leftMmk, 0)
  assert.equal(orderThb(free.orders[0]).value, 0)
  assert.equal(orderProfitThb(free, free.orders[0]), -70)
  order.discountMmk = 11001
  assert.throws(() => readBackup(encodeBackup({ ledger: saved, drafts: [] })), /inconsistent/)
})

test('each item round-up applies once across its units and follows the item through receipts, edits and restore', () => {
  const book = emptyLedger()
  const draft = { ...makeDraft('order', book), customer: 'May', quotedRate: '100' }
  draft.lines.push({ ...blankLine(), product: 'Bag', quantity: '3', itemMmk: '12961', buyThb: '60', deliveryThb: '1', roundUpMmk: '17' })
  draft.lines.push({ ...blankLine(), product: 'Scarf', quantity: '2', itemMmk: '1499', buyThb: '5', deliveryThb: '0', roundUpMmk: '2' })
  const posted = postDraft(book, draft)
  const [order] = posted.orders
  assert.equal(orderMmk(order), 42000)
  assert.equal(order.leftMmk, 42000)
  assert.equal(orderThb(order).value, 420)
  assert.equal(orderProfitThb(posted, order), 229)
  const receipt = receiptData(order, 'May')
  assert.deepEqual(receipt.items.map(item => [item.price, item.line.roundUpMmk]), [[39000, 17], [3000, 2]])
  assert.deepEqual([receipt.subtotal, receipt.roundUp, receipt.total], [42000, 0, 42000])
  const edit = makeDraft('editOrder', posted, order.id)
  assert.deepEqual(edit.lines.map(line => line.roundUpMmk), ['17', '2'])
  const backup = readBackup(encodeBackup({ ledger: posted, drafts: [edit] }))
  assert.deepEqual(backup.drafts, [edit])
  assert.equal(orderMmk(backup.ledger.orders[0]), 42000)
  const discounted = postDraft(backup.ledger, { ...edit, discountMmk: '1000' })
  assert.equal(orderMmk(discounted.orders[0]), 41000)
  assert.equal(orderProfitThb(discounted, discounted.orders[0]), 219)
  const paid = postDraft(discounted, { ...makeDraft('balance', discounted, order.id), left: '0' })
  assert.equal(dashboard(paid).finalMmk, 41000)
  assert.equal(dashboard(paid).sellThb, 410)
  for (const roundUpMmk of ['', '0']) {
    edit.lines[0].roundUpMmk = roundUpMmk
    const cleared = postDraft(posted, edit).orders[0]
    assert.deepEqual(receiptData(cleared, 'May').items.map(item => item.price), [38983, 3000])
    assert.equal(cleared.leftMmk, 41983)
  }
  assert.equal(orderMmk(postDraft(posted, { ...edit, lines: edit.lines.slice(1) }).orders[0]), 3000)
  for (const roundUpMmk of ['-1', '0.5', String(Number.MAX_SAFE_INTEGER)]) {
    draft.lines[1].roundUpMmk = roundUpMmk
    assert.throws(() => postDraft(book, draft), error => error instanceof InputIssue && error.field === draft.lines[1].id + '.roundUpMmk')
  }
})

test('earlier delivery expenses preserve quoted totals until delivery is edited', () => {
  const stock = { ...makeDraft('stock', emptyLedger()), product: 'Bag', quantity: '3', buyThb: '70' }
  let book = postDraft(emptyLedger(), stock)
  assert.deepEqual(dashboard(book).invest, { value: 210, partial: false })

  const first = { ...makeDraft('order', book, stock.id), customer: 'May' }
  Object.assign(first.lines[0], { quantity: '2', itemThb: '100', cargoThb: '20', rate: '100' })
  first.lines.push({ ...blankLine(), product: 'Scarf', buyThb: '20', itemThb: '30', rate: '100' })
  book = postDraft(book, first)
  book.orders[0].id = first.id
  for (const line of book.orders[0].lines) {
    delete line.deliveryThb
    delete line.deliveryMmk
  }
  book.orders[0].deliveryThb = 25.25
  book.orders[0].leftMmk = 27000
  assert.equal(orderProfitThb(book, book.orders[0]), 84.75)
  book = postDraft(book, makeDraft('editOrder', book, book.orders[0].id))
  assert.equal(book.orders[0].id, first.id)
  assert.equal(orderMmk(book.orders[0]), 27000)
  assert.equal(orderProfitThb(book, book.orders[0]), 84.75)

  const next = { ...makeDraft('order', book, stock.id), customer: 'Lin' }
  Object.assign(next.lines[0], { itemThb: '100', cargoThb: '20', rate: '100' })
  book = postDraft(book, next)
  assert.equal(book.orders[1].lines[0].deliveryThb, null)
  assert.equal(orderProfitThb(book, book.orders[1]), null)
  const edit = makeDraft('editOrder', book, book.orders[1].id)
  Object.assign(edit.lines[0], { deliveryThb: '9', chargeDelivery: true })
  book = postDraft(book, edit)

  const { ledger: restored } = readBackup(encodeBackup({ ledger: book, drafts: [] }))
  assert.equal(restored.orders[0].lines[0].deliveryThb, 25.25)
  assert.equal(orderMmk(restored.orders[1]), 10900)
  assert.equal(orderProfitThb(restored, restored.orders[1]), 30)
  assert.equal(dashboard(restored).deliveryCostsThb, 34.25)
  assert.equal(dashboard(restored).sold.value, 230)
  assert.equal(dashboard(restored).invest.value, 264.25)
})

test('stock costs can be filled after shipment and quantity is checked across all order lines', () => {
  const item = { ...makeDraft('stock', emptyLedger()), product: 'Coat', quantity: '2', buyThb: '100', actualCargoThb: '' }
  let book = postDraft(emptyLedger(), item)
  assert.deepEqual(dashboard(book).unsold, { value: 200, partial: true })
  book = postDraft(book, { ...makeDraft('costs', book, item.id), actualCargoThb: '20' })
  assert.equal(dashboard(book).unsold.value, 240)
  const draft = makeDraft('order', book, item.id)
  draft.customer = 'May'
  Object.assign(draft.lines[0], { itemMmk: '100', rate: '100', quantity: '2' })
  draft.lines.push({ ...blankLine(), stockId: item.id, itemMmk: '120', rate: '100' })
  const before = structuredClone(book)
  assert.throws(() => postDraft(book, draft), error => error instanceof InputIssue &&
    error.field === draft.lines[1].id + '.quantity' && error.message.includes('0 available'))
  assert.deepEqual(book, before)
  const allSold = postDraft(book, { ...draft, lines: draft.lines.slice(0, 1) })
  assert.equal(onHand(allSold).get(item.id), 0)
  assert.equal(dashboard(allSold).sellMmk, 200)
  assert.equal(dashboard(allSold).sellThb, 2)
  draft.lines.shift()
  const sold = postDraft(book, draft)
  assert.equal(dashboard(sold).unsold.value, 120)
  assert.equal(dashboard(sold).invest.value, 240)
})

test('order edits protect exchanged money and detect stale purchase costs', () => {
  const draft = { ...makeDraft('order', emptyLedger()), customer: 'May', payment: 'paid' as const }
  draft.lines.push({ ...blankLine(), product: 'Hat', quantity: '2', itemMmk: '500', rate: '100', buyThb: '3', actualCargoThb: '0' })
  const book = postDraft(emptyLedger(), draft)
  const edit = makeDraft('editOrder', book, book.orders[0].id)
  Object.assign(edit.lines[0], { quantity: '1', product: 'Cap', buyThb: '4' })
  const updated = postDraft(book, edit)
  assert.equal(updated.stock.length, 1)
  assert.equal(updated.stock[0].quantity, 1)
  assert.equal(updated.stock[0].product, 'Cap')
  assert.equal(dashboard(updated).invest.value, 4)

  const exchange = { ...makeDraft('exchange', book), remaining: '250', received: '5' }
  const exchanged = postDraft(book, exchange)
  assert.throws(() => postDraft(exchanged, edit), /already been exchanged/)
  const costs = { ...makeDraft('costs', book, draft.lines[0].id), buyThb: '5' }
  assert.throws(() => postDraft(postDraft(book, costs), edit), /purchase costs changed/)
})

test('receipt currency survives confirmation, backups and edits', () => {
  const book = emptyLedger()
  const draft = { ...makeDraft('order', book), customer: 'May', quotedRate: '100', discountMmk: '1250',
    receiptCurrency: 'THB' as const, lines: [{ ...blankLine(), product: 'Tote', quantity: '2', itemThb: '50', deliveryThb: '2.5' }] }
  const ledger = postDraft(book, draft)
  const { ledger: restored } = readBackup(encodeBackup({ ledger, drafts: [] }))
  const [order] = restored.orders
  const { currency, items, shipping, subtotal, discount, total } = receiptData(order, 'May')
  assert.deepEqual({ currency, prices: items.map(item => item.price), shipping, subtotal, discount, total },
    { currency: 'THB', prices: [102.5], shipping: 2.5, subtotal: 102.5, discount: 12.5, total: 90 })
  assert.equal(order.leftThb, 90)
  assert.equal(order.leftMmk, 0)
  const edit = makeDraft('editOrder', restored, order.id)
  assert.equal(edit.receiptCurrency, 'THB')
  const mmk = postDraft(restored, { ...edit, receiptCurrency: 'MMK' }).orders[0]
  assert.equal(mmk.leftMmk, 9000)
  assert.equal(receiptData(mmk, 'May').total, 9000)
  const legacy = receiptData({ ...order, receiptCurrency: undefined }, 'May')
  assert.equal(legacy.currency, 'MMK')
  assert.equal(legacy.total, 9000)
})

test('direct THB payments and exchanges count toward profit without double counting orders', () => {
  const book = emptyLedger()
  const kyatOrder = { ...makeDraft('order', book), customer: 'May', payment: 'paid' as const,
    lines: [{ ...blankLine(), product: 'Tote', itemMmk: '10000', rate: '100', buyThb: '30', deliveryThb: '0' }] }
  let ledger = postDraft(book, kyatOrder)
  ledger = postDraft(ledger, { ...makeDraft('exchange', ledger), remaining: '6000', received: '40' })
  const bahtOrder = { ...makeDraft('order', ledger), customer: 'Lin', receiptCurrency: 'THB' as const,
    payment: 'partial' as const, left: '100.25', quotedRate: '100', discountMmk: '1000',
    lines: [{ ...blankLine(), product: 'Shirt', itemThb: '250', buyThb: '90', deliveryThb: '10' }] }
  assert.throws(() => postDraft(ledger, { ...bahtOrder, left: '250.01' }), /cannot exceed the order total/)
  const oldDraft = { ...bahtOrder, collectInReceiptCurrency: undefined, left: '10025' }
  const oldDraftLedger = postDraft(ledger, oldDraft)
  assert.equal(oldDraftLedger.orders[1].leftMmk, 10025)
  assert.equal(dashboard(oldDraftLedger).directReceivedThb, 0)
  ledger = postDraft(ledger, bahtOrder)
  const restored = readBackup(encodeBackup({ ledger, drafts: [] })).ledger
  const [mmk, thb] = restored.orders
  const totals = dashboard(restored)
  assert.deepEqual([thb.leftMmk, thb.leftThb, totals.suspendMmk, totals.suspendThb], [0, 100.25, 0, 100.25])
  assert.deepEqual([totals.sellMmk, totals.directSalesThb, totals.finalMmk], [10000, 250, 6000])
  assert.deepEqual([totals.invest.value, totals.directReceivedThb, totals.exchangedThb, totals.receivedThb, totals.profitThb],
    [130, 149.75, 40, 189.75, 59.75])

  const balance = makeDraft('balance', restored, thb.id)
  assert.equal(balance.paymentCurrency, 'THB')
  assert.equal(balance.previousLeft, 100.25)
  const unpaid = dashboard(postDraft(restored, { ...balance, left: '250' }))
  assert.deepEqual([unpaid.directReceivedThb, unpaid.finalMmk, unpaid.profitThb], [0, 6000, -90])
  const paid = dashboard(postDraft(restored, { ...balance, left: '0' }))
  assert.deepEqual([paid.directReceivedThb, paid.finalMmk, paid.profitThb], [250, 6000, 160])

  const legacy = { ...restored, orders: [{ ...mmk, receiptCurrency: 'THB' as const }, thb] }
  const edit = makeDraft('editOrder', legacy, mmk.id)
  assert.equal(dashboard(postDraft(legacy, edit)).finalMmk, 6000)
  assert.throws(() => postDraft(legacy, { ...edit, collectInReceiptCurrency: true }), /already been exchanged/)
})

test('a readable UTF-8 backup round-trips raw drafts and rejects inconsistent or unsupported records', () => {
  const stock = { ...makeDraft('stock', emptyLedger()), product: 'အင်္ကျီ', variant: 'အစိမ်း' }
  const ledger = postDraft(emptyLedger(), stock)
  const draft = makeDraft('order', ledger, stock.id)
  draft.lines[0].itemThb = '12.50'
  const text = encodeBackup({ ledger, drafts: [draft] })
  const backup = readBackup('\uFEFF' + text)
  assert.deepEqual(backup.ledger, ledger)
  assert.equal(backup.drafts[0].kind === 'order' && backup.drafts[0].lines[0].itemThb, '12.50')
  assert.match(text, /အင်္ကျီ/)
  assert.throws(() => readBackup('garbage'), /readable/)
  assert.throws(() => readBackup(JSON.stringify({ ...backup, version: 2 })), /version 1/)
  backup.ledger.stock = []
  assert.throws(() => readBackup(JSON.stringify(backup)), /inconsistent/)
})
