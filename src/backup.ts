import { z } from 'zod'
import { draftSchema, ledgerSchema } from './model.ts'
import type { Records } from './model.ts'
import { dashboard, onHand, orderDelivery, orderEditContext, orderMmk, orderRate, orderSubtotalMmk, orderThb } from './ledger.ts'
import { deliveryChargeMmk, lineTotals, sum } from './money.ts'

const schema = z.object({
  format: z.literal('Profit Tracker'), version: z.literal(1), exportedAt: z.iso.datetime(),
  ledger: ledgerSchema, drafts: z.array(draftSchema),
})
export type Backup = z.infer<typeof schema>

function unique(values: (string | number)[]) {
  if (new Set(values).size !== values.length) throw new Error('The backup contains duplicate records.')
}
export function validateBackup(value: unknown): Backup {
  const checked = schema.safeParse(value)
  if (!checked.success) throw new Error('Choose a valid version 1 Profit Tracker backup.')
  const backup = checked.data
  const { ledger, drafts } = backup
  for (const list of [...Object.values(ledger), drafts]) unique(list.map(row => row.id))
  unique(ledger.orders.map(order => order.number))
  const customers = new Set(ledger.customers.map(person => person.id))
  const stock = new Set(ledger.stock.map(item => item.id))
  const orders = new Map(ledger.orders.map(order => [order.id, order]))
  const exchanges = new Set(ledger.exchanges.map(exchange => exchange.id))
  const expenses = new Set(ledger.expenses.map(expense => expense.id))
  const posted = new Set([...stock, ...orders.keys(), ...expenses, ...exchanges])
  const invalid = () => { throw new Error('The backup contains inconsistent stock, prices or balances.') }
  for (const order of ledger.orders) {
    unique(order.lines.map(line => line.id))
    const grossMmk = sum([orderSubtotalMmk(order), orderDelivery(order).chargedMmk])
    const total = orderMmk(order)
    if (!customers.has(order.customerId) || !Number.isSafeInteger(grossMmk) || !Number.isSafeInteger(total) ||
      (order.discountMmk ?? 0) > grossMmk || order.leftMmk > total) invalid()
    const rate = orderRate(order.lines.map(line => line.rate))
    if ((order.discountMmk || order.roundUpMmk) && (rate == null || order.lines.some(line => line.totalThb === null || line.thbPartial))) invalid()
    if (order.receiptCurrency === 'THB') {
      const quote = orderThb(order)
      if (quote.value === null || quote.partial || (order.leftThb !== undefined &&
        (order.leftMmk !== 0 || order.leftThb > quote.value || quote.value > Number.MAX_SAFE_INTEGER / 100))) invalid()
    }
    if (order.leftThb !== undefined && order.receiptCurrency !== 'THB') invalid()
    if ((order.roundUpMmk || order.lines.some(line => line.roundUpMmk)) && (orderThb(order).value ?? 0) > Number.MAX_SAFE_INTEGER / 100) invalid()
    if (order.deliveryMmk !== undefined) {
      if (order.deliveryThb && rate === undefined) invalid()
      if (order.deliveryMmk !== deliveryChargeMmk(order.deliveryThb ?? 0, rate ?? null)) invalid()
    }
    for (const line of order.lines) {
      if (!stock.has(line.stockId)) invalid()
      if (line.deliveryMmk !== undefined && (line.deliveryThb === undefined ||
        line.deliveryMmk !== deliveryChargeMmk(line.deliveryThb ?? 0, line.rate))) invalid()
      const totals = lineTotals(line, line.quantity)
      if (totals.totalMmk !== line.totalMmk || totals.totalThb !== line.totalThb || totals.thbPartial !== line.thbPartial) invalid()
    }
  }
  for (const draft of drafts) {
    if (posted.has(draft.id)) invalid()
    if (draft.kind === 'order' || draft.kind === 'editOrder') {
      unique(draft.lines.map(line => line.id))
      const order = draft.kind === 'editOrder' ? orders.get(draft.orderId) : undefined
      if (draft.kind === 'editOrder' && !order) invalid()
      const direct = order && orderEditContext(ledger, order).direct
      if (draft.lines.some(line => line.stockId ? !stock.has(line.stockId) : stock.has(line.id) && !direct?.has(line.id))) invalid()
    }
    if (draft.kind === 'balance' && !orders.has(draft.orderId)) invalid()
    if ((draft.kind === 'costs' || draft.kind === 'editStock') && !stock.has(draft.stockId)) invalid()
    if (draft.kind === 'editExchange' && !exchanges.has(draft.exchangeId)) invalid()
    if (draft.kind === 'editExpense' && !expenses.has(draft.expenseId)) invalid()
  }
  if ([...onHand(ledger).values()].some(qty => qty < 0)) invalid()
  const totals = dashboard(ledger)
  if (totals.finalMmk < 0 || !Number.isSafeInteger(totals.sellMmk)) invalid()
  return backup
}
export function readBackup(text: string) {
  let data: unknown
  try { data = JSON.parse(text.replace(/^\uFEFF/, '')) }
  catch { throw new Error('This file is not a readable Profit Tracker backup.') }
  return validateBackup(data)
}
export function encodeBackup(records: Records) {
  return JSON.stringify({ format: 'Profit Tracker', version: 1, exportedAt: new Date().toISOString(), ...records }, null, 2) + '\n'
}
