import { z } from 'zod'

const id = z.string().min(1)
const date = z.iso.date()
const whole = z.number().int().nonnegative()
const thb = z.number().nonnegative().max(Number.MAX_SAFE_INTEGER / 100)
  .refine(value => /^\d+(\.\d{1,2})?$/.test(String(value)), 'Invalid THB amount')
const rate = z.number().positive().nullable()
const description = { product: z.string().trim().min(1), variant: z.string(), description: z.string() }
const cost = { buyThb: thb.nullable(), actualCargoThb: thb.nullable() }
const quote = {
  itemThb: thb.nullable(), itemMmk: whole.nullable(),
  cargoThb: thb.nullable(), cargoMmk: whole.nullable(), rate,
  roundUpMmk: whole.optional(),
}
export const stockSchema = z.object({
  id, date, ...description, ...cost, quantity: whole.positive(),
})
const saleLineSchema = z.object({
  id, stockId: id, ...description, ...quote, quantity: whole.positive(),
  totalMmk: whole, totalThb: thb.nullable(), thbPartial: z.boolean(),
  deliveryThb: thb.nullable().optional(), deliveryMmk: whole.optional(),
})
const receiptCurrency = z.enum(['MMK', 'THB']).optional()
export const orderSchema = z.object({
  id, customerId: id, number: whole.positive(), date, lines: z.array(saleLineSchema).min(1),
  receiptCurrency,
  leftMmk: whole, leftThb: thb.optional(), deliveryThb: thb.nullable().optional(), deliveryMmk: whole.optional(), discountMmk: whole.optional(), roundUpMmk: whole.optional(),
})
export const exchangeSchema = z.object({ id, date, mmk: whole.positive(), thb: thb.positive() })
export const expenseSchema = z.object({ id, date, description: z.string().trim().min(1), thb: thb.positive() })
export const ledgerSchema = z.object({
  customers: z.array(z.object({ id, name: z.string().trim().min(1) })),
  stock: z.array(stockSchema),
  orders: z.array(orderSchema),
  expenses: z.array(expenseSchema),
  exchanges: z.array(exchangeSchema),
})

const text = z.string()
const draftBase = { id, date: text, updatedAt: z.iso.datetime(), revision: whole }
const stockInputs = {
  product: text, variant: text, description: text, quantity: text, buyThb: text,
}
const itemInputs = { ...stockInputs, actualCargoThb: text }
const draftLineSchema = z.object({
  id, stockId: text, ...itemInputs, itemThb: text, itemMmk: text, cargoThb: text, cargoMmk: text, rate: text,
  deliveryThb: text.optional(), chargeDelivery: z.boolean().optional(), roundUpMmk: text.optional(),
})
const orderInputs = {
  customer: text, payment: z.enum(['unpaid', 'partial', 'paid']), left: text, receiptCurrency, collectInReceiptCurrency: z.boolean().optional(),
  deliveryThb: text.optional(), quotedRate: text.optional(), chargeDelivery: z.boolean().optional(), discountMmk: text.optional(), roundUpMmk: text.optional(),
}
export const draftSchema = z.discriminatedUnion('kind', [
  z.object({ ...draftBase, kind: z.literal('order'), ...orderInputs, lines: z.array(draftLineSchema) }),
  z.object({ ...draftBase, kind: z.literal('editOrder'), ...orderInputs, lines: z.array(draftLineSchema).min(1), orderId: id, startingVersion: text }),
  z.object({ ...draftBase, kind: z.literal('stock'), ...itemInputs }),
  z.object({ ...draftBase, kind: z.literal('editStock'), ...stockInputs, stockId: id, startingVersion: text }),
  z.object({ ...draftBase, kind: z.literal('costs'), stockId: id, buyThb: text, actualCargoThb: text }),
  z.object({ ...draftBase, kind: z.literal('balance'), orderId: id, left: text, previousLeft: z.union([whole, thb]), paymentCurrency: receiptCurrency }),
  z.object({ ...draftBase, kind: z.literal('expense'), description: text, amount: text }),
  z.object({ ...draftBase, kind: z.literal('editExpense'), expenseId: id, startingVersion: text, description: text, amount: text }),
  z.object({ ...draftBase, kind: z.literal('exchange'), openingMmk: whole, remaining: text, received: text }),
  z.object({ ...draftBase, kind: z.literal('editExchange'), exchangeId: id, startingVersion: text, exchanged: text, received: text }),
])

export type Ledger = z.infer<typeof ledgerSchema>
export type Stock = z.infer<typeof stockSchema>
export type Expense = z.infer<typeof expenseSchema>
export type Exchange = z.infer<typeof exchangeSchema>
export type Order = z.infer<typeof orderSchema>
export type SaleLine = z.infer<typeof saleLineSchema>
export type Draft = z.infer<typeof draftSchema>
export type DraftLine = z.infer<typeof draftLineSchema>
export type DraftKind = Draft['kind']
export type DraftOf<K extends DraftKind> = Extract<Draft, { kind: K }>
export type Records = { ledger: Ledger; drafts: Draft[] }
export type Quote = Pick<SaleLine, 'itemThb' | 'itemMmk' | 'cargoThb' | 'cargoMmk' | 'rate' | 'roundUpMmk'>
export const emptyLedger = (): Ledger => ({ customers: [], stock: [], orders: [], expenses: [], exchanges: [] })

export function newId() {
  return globalThis.crypto.randomUUID?.() ??
    Array.from(globalThis.crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, '0')).join('')
}

const orderIdAlphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'

export function isShortOrderId(value: string) {
  return /^(?=.*[A-Z])(?=.*[0-9])[A-Z0-9]{7}$/.test(value)
}

export function newOrderId(usedIds: readonly string[]) {
  const used = new Set(usedIds.map(value => value.toUpperCase()))
  const bytes = new Uint8Array(7)
  for (let attempt = 0; attempt < 128; attempt++) {
    globalThis.crypto.getRandomValues(bytes)
    const candidate = Array.from(bytes, byte => orderIdAlphabet[byte % orderIdAlphabet.length]).join('')
    if (isShortOrderId(candidate) && !used.has(candidate)) return candidate
  }
  throw new Error('Could not generate a unique order ID. Try confirming the order again.')
}

export function today() {
  const now = new Date()
  return [now.getFullYear(), String(now.getMonth() + 1).padStart(2, '0'), String(now.getDate()).padStart(2, '0')].join('-')
}

export function blankLine(): DraftLine {
  return {
    id: newId(), stockId: '', product: '', variant: '', description: '', quantity: '1',
    buyThb: '', actualCargoThb: '0', itemThb: '', itemMmk: '', cargoThb: '', cargoMmk: '', rate: '', deliveryThb: '',
  }
}
