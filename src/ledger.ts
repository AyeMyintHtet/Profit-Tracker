import { z } from 'zod'
import { blankLine, newId, newOrderId, orderSchema, stockSchema, today } from './model.ts'
import type { Draft, DraftKind, DraftOf, Ledger, Order, SaleLine, Stock } from './model.ts'
import { deliveryChargeMmk, extended, InputIssue, lineProfitThb, lineTotals, mmkToThb, orderProfitAfterDelivery, readNumber, readQuote, requireText, sum } from './money.ts'

type OrderDraft = DraftOf<'order' | 'editOrder'>

export function orderSubtotalMmk(order: Order) { return sum(order.lines.map(line => line.totalMmk)) }

export function orderMmk(order: Order) {
  return sum([orderSubtotalMmk(order), order.deliveryMmk ?? 0, -(order.discountMmk ?? 0)])
}

export function orderRate<T extends number | string>(rates: readonly (T | null)[]) {
  const entered = new Set(rates.filter(rate => rate !== null && rate !== ''))
  return entered.size === 1 ? [...entered][0] : undefined
}

export function draftOrderRate(draft: OrderDraft) {
  return draft.quotedRate ?? orderRate(draft.lines.map(line => line.rate.trim()))
}

export function pricedDraftLines(draft: OrderDraft) {
  const rate = draftOrderRate(draft)
  const replaceCargo = draft.chargeDelivery && !!draft.deliveryThb?.trim()
  return draft.lines.map(line => ({ ...line, rate: rate ?? line.rate,
    ...(replaceCargo ? { cargoThb: '', cargoMmk: '' } : {}) }))
}

export function draftDeliveryPricing(draft: OrderDraft, original?: Order): {
  actualThb: number | null; chargedThb: number | null; chargedMmk: number | null | undefined; issue?: InputIssue
} {
  let actualThb: number | null = null
  let chargedThb: number | null = null
  try {
    actualThb = readNumber(draft.deliveryThb ?? '', 'thb', 'deliveryThb')
    const includesDelivery = !original || original.deliveryMmk !== undefined || draft.chargeDelivery || actualThb !== (original.deliveryThb ?? null)
    chargedThb = includesDelivery ? actualThb ?? 0 : 0
    if (!includesDelivery) return { actualThb, chargedThb, chargedMmk: undefined }
    const rate = chargedThb === 0 ? null : readNumber(draftOrderRate(draft) ?? '', 'rate', 'quotedRate')
    return { actualThb, chargedThb, chargedMmk: deliveryChargeMmk(chargedThb, rate) }
  } catch (issue) {
    if (!(issue instanceof InputIssue)) throw issue
    return { actualThb, chargedThb, chargedMmk: null, issue }
  }
}

function chargedDeliveryThb(order: Order) {
  return order.deliveryMmk === undefined ? 0 : order.deliveryThb ?? 0
}

function summarizeThb(lines: SaleLine[], deliveryThb: number) {
  const amounts = lines.flatMap(line => line.totalThb === null ? [] : [line.totalThb])
  const hasThb = amounts.length > 0 || deliveryThb > 0
  return {
    value: hasThb ? sum([...amounts, deliveryThb]) : null,
    partial: hasThb && (amounts.length < lines.length || lines.some(line => line.thbPartial)),
  }
}

function discountInThb(mmk: number, rate: number, grossMmk: number, grossThb: number) {
  // MMK is the amount charged. Round the THB equivalent without taking it below zero.
  return mmk === grossMmk ? grossThb : Math.min(grossThb, mmkToThb(mmk, rate))
}

export function draftDiscountPricing(draft: OrderDraft, grossMmk: number | null, grossThb: number | null): {
  mmk: number | null; thb: number | null; issue?: InputIssue
} {
  try {
    const mmk = readNumber(draft.discountMmk ?? '', 'mmk', 'discountMmk') ?? 0
    if (!mmk) return { mmk, thb: 0 }
    if (grossMmk !== null && mmk > grossMmk) throw new InputIssue('discountMmk', 'Discount cannot exceed the total before discount.')
    const rate = readNumber(draftOrderRate(draft) ?? '', 'rate', 'quotedRate')
    if (rate === null) throw new InputIssue('quotedRate', 'Enter the quoted exchange rate to calculate the discount in THB.')
    return { mmk, thb: grossMmk === null || grossThb === null ? null : discountInThb(mmk, rate, grossMmk, grossThb) }
  } catch (issue) {
    if (!(issue instanceof InputIssue)) throw issue
    return { mmk: null, thb: null, issue }
  }
}

function savedDiscountThb(order: Order, grossThb: number | null) {
  if (!order.discountMmk) return 0
  const rate = orderRate(order.lines.map(line => line.rate))
  if (rate == null || grossThb === null) return null
  return discountInThb(order.discountMmk, rate, sum([orderSubtotalMmk(order), order.deliveryMmk ?? 0]), grossThb)
}

export function orderThb(order: Order) {
  const { value, partial } = summarizeThb(order.lines, chargedDeliveryThb(order))
  const discount = savedDiscountThb(order, value)
  return { value: value === null || discount === null ? null : sum([value, -discount]), partial }
}

export function orderProfitThb(book: Ledger, order: Order) {
  const stock = new Map(book.stock.map(item => [item.id, item]))
  const profits = order.lines.map(line => {
    const purchase = stock.get(line.stockId)
    return !purchase || line.totalThb === null || line.thbPartial ? null : lineProfitThb(line.totalThb, line.quantity, purchase)
  })
  const chargedThb = chargedDeliveryThb(order)
  const discount = savedDiscountThb(order, summarizeThb(order.lines, chargedThb).value)
  return orderProfitAfterDelivery(profits, order.deliveryThb, chargedThb, discount)
}

export function onHand(book: Ledger) {
  const quantities = new Map(book.stock.map(item => [item.id, item.quantity]))
  for (const order of book.orders) {
    for (const line of order.lines) {
      quantities.set(line.stockId, (quantities.get(line.stockId) ?? 0) - line.quantity)
    }
  }
  return quantities
}

export function orderEditContext(book: Ledger, order: Order) {
  const orders = book.orders.filter(item => item.id !== order.id)
  const otherStock = new Set(orders.flatMap(item => item.lines.map(line => line.stockId)))
  const direct = new Map<string, Stock>()
  for (const line of order.lines) {
    if (line.id !== line.stockId || otherStock.has(line.stockId)) continue
    const purchase = book.stock.find(item => item.id === line.stockId)
    if (purchase?.quantity === line.quantity) direct.set(purchase.id, purchase)
  }
  const available = { ...book, orders, stock: book.stock.filter(item => !direct.has(item.id)) }
  const version = JSON.stringify([orderSchema.parse(order), [...direct.values()].map(item => stockSchema.parse(item))])
  return { direct, available, version }
}

export function stockValue(stock: Stock[], quantity: (item: Stock) => number, { includeCargo = true } = {}) {
  const amounts: number[] = []
  let missing = false
  for (const item of stock) {
    const units = quantity(item)
    if (units <= 0) continue
    for (const cost of includeCargo ? [item.buyThb, item.actualCargoThb] : [item.buyThb]) {
      if (cost === null) missing = true
      else amounts.push(extended(cost, units))
    }
  }
  return { value: missing && !amounts.length ? null : sum(amounts), partial: missing && amounts.length > 0 }
}

export function dashboard(book: Ledger) {
  const units = onHand(book)
  const quoted = book.orders.map(orderThb)
  const thb = quoted.flatMap(total => total.value === null ? [] : [total.value])
  const sellThb = quoted.length && !thb.length ? null : sum(thb)
  const sellPartial = thb.length > 0 && quoted.some(total => total.value === null || total.partial)
  const sellMmk = sum(book.orders.map(orderMmk))
  const stockInvest = stockValue(book.stock, item => item.quantity)
  const deliveryCostsThb = sum(book.orders.map(order => order.deliveryThb ?? 0))
  const generalThb = sum(book.expenses.map(cost => cost.thb))
  const hasOtherCosts = deliveryCostsThb > 0 || generalThb > 0
  const invest = {
    value: stockInvest.value === null && !hasOtherCosts ? null : sum([stockInvest.value ?? 0, deliveryCostsThb, generalThb]),
    partial: stockInvest.partial || (stockInvest.value === null && hasOtherCosts),
  }
  const receivedThb = sum(book.exchanges.map(exchange => exchange.thb))
  const profitThb = invest.value === null || invest.partial ? null : sum([receivedThb, -invest.value])
  const suspendMmk = sum(book.orders.map(order => order.leftMmk))
  return {
    invest,
    sold: stockValue(book.stock, item => item.quantity - (units.get(item.id) ?? 0)),
    unsold: stockValue(book.stock, item => units.get(item.id) ?? 0),
    sellMmk, sellThb, sellPartial, generalThb, deliveryCostsThb, profitThb, suspendMmk,
    finalMmk: sellMmk - suspendMmk - sum(book.exchanges.map(exchange => exchange.mmk)),
    receivedThb,
  }
}

export function makeDraft<K extends DraftKind>(kind: K, book: Ledger, target?: string): DraftOf<K>
export function makeDraft(kind: DraftKind, book: Ledger, target?: string): Draft {
  const base = { id: newId(), date: today(), revision: 0, updatedAt: new Date().toISOString() }
  switch (kind) {
    case 'order': {
      const line = blankLine()
      if (target && book.stock.some(item => item.id === target)) line.stockId = target
      return { ...base, kind, customer: '', lines: [line], payment: 'unpaid', left: '', deliveryThb: '' }
    }
    case 'editOrder': {
      const order = book.orders.find(item => item.id === target)
      if (!order) throw new Error('This order is unavailable.')
      const { direct, version } = orderEditContext(book, order)
      const lines = order.lines.map(line => {
        const purchase = direct.get(line.stockId)
        return {
          id: line.id, stockId: purchase ? '' : line.stockId,
          product: line.product, variant: line.variant, description: line.description, quantity: String(line.quantity),
          buyThb: String(purchase?.buyThb ?? ''), actualCargoThb: purchase ? String(purchase.actualCargoThb ?? '') : '0',
          itemThb: String(line.itemThb ?? ''), itemMmk: String(line.itemMmk ?? ''),
          cargoThb: String(line.cargoThb ?? ''), cargoMmk: String(line.cargoMmk ?? ''),
          rate: line.rate !== null && line.rate < 1e-6 ? line.rate.toFixed(8).replace(/0+$/, '') : String(line.rate ?? ''),
        }
      })
      const payment = order.leftMmk === 0 ? 'paid' : order.leftMmk === orderMmk(order) ? 'unpaid' : 'partial'
      return { ...base, kind, date: order.date, customer: book.customers.find(item => item.id === order.customerId)?.name ?? '',
        lines, payment, left: String(order.leftMmk), deliveryThb: String(order.deliveryThb ?? ''),
        discountMmk: String(order.discountMmk ?? ''), orderId: order.id, startingVersion: version }
    }
    case 'stock':
      return { ...base, kind, product: '', description: '', variant: '', quantity: '1', buyThb: '', actualCargoThb: '0' }
    case 'expense':
      return { ...base, kind, description: '', amount: '' }
    case 'exchange':
      return { ...base, kind, openingMmk: dashboard(book).finalMmk, remaining: '', received: '' }
    case 'balance': {
      const order = book.orders.find(order => order.id === target)
      if (!order) throw new Error('This order is unavailable.')
      return { ...base, kind, orderId: order.id, previousLeft: order.leftMmk, left: String(order.leftMmk) }
    }
    case 'costs': {
      const stock = book.stock.find(stock => stock.id === target)
      if (!stock) throw new Error('This stock item is unavailable.')
      return { ...base, kind, stockId: stock.id, buyThb: String(stock.buyThb ?? ''), actualCargoThb: String(stock.actualCargoThb ?? '') }
    }
  }
}

function stockCosts(input: { buyThb: string; actualCargoThb: string }, prefix = '') {
  return {
    buyThb: readNumber(input.buyThb, 'thb', prefix + 'buyThb'),
    actualCargoThb: readNumber(input.actualCargoThb, 'thb', prefix + 'actualCargoThb'),
  }
}
function leftToGet(raw: string, max: number) {
  const left = readNumber(raw, 'mmk', 'left', true)
  if (left > max) throw new InputIssue('left', 'Left to get cannot exceed the order total.')
  return left
}

function confirmOrder(book: Ledger, draft: OrderDraft, original?: Order, reservedIds: readonly string[] = []): Ledger {
  const customerName = requireText(draft.customer, 'customer', 'Enter a customer name.').normalize('NFC').replace(/\s+/g, ' ')
  const existing = book.customers.find(person => person.name.toLocaleLowerCase() === customerName.toLocaleLowerCase())
  const customer = existing ?? { id: draft.id, name: customerName }
  const units = onHand(book)
  const purchases: Stock[] = []
  const lines: SaleLine[] = pricedDraftLines(draft).map(input => {
    const prefix = input.id + '.'
    const quantity = readNumber(input.quantity, 'quantity', prefix + 'quantity', true)
    let lot: Stock
    if (input.stockId) {
      const existing = book.stock.find(item => item.id === input.stockId)
      if (!existing) throw new InputIssue(prefix + 'stockId', 'Select an available stock item.')
      const available = units.get(existing.id) ?? 0
      if (quantity > available) throw new InputIssue(prefix + 'quantity', `There are not enough units of ${existing.product} in stock. ${available} available for this item.`)
      units.set(existing.id, available - quantity)
      lot = existing
    } else {
      lot = {
        id: input.id, date: draft.date, product: requireText(input.product, prefix + 'product', 'Enter a product name.'),
        description: input.description.trim(), variant: input.variant.trim(), quantity, ...stockCosts(input, prefix),
      }
      if (units.has(lot.id)) throw new Error('This purchase already exists.')
      units.set(lot.id, 0)
      purchases.push(lot)
    }
    try {
      const quote = readQuote(input)
      const totals = lineTotals(quote, quantity, prefix)
      if (totals.totalThb === null || totals.thbPartial) {
        throw new InputIssue('quotedRate', 'Enter the quoted exchange rate to calculate the THB amount.')
      }
      return {
        id: input.id, stockId: lot.id, product: lot.product, description: lot.description, variant: lot.variant,
        quantity, ...quote, ...totals,
      }
    } catch (issue) {
      if (issue instanceof InputIssue && issue.field === prefix + 'rate') throw new InputIssue('quotedRate', issue.message)
      throw issue
    }
  })
  const { actualThb: deliveryThb, chargedMmk: deliveryMmk, chargedThb, issue } = draftDeliveryPricing(draft, original)
  if (issue) throw issue
  const grossMmk = sum([...lines.map(line => line.totalMmk), deliveryMmk ?? 0])
  const discount = draftDiscountPricing(draft, grossMmk, summarizeThb(lines, chargedThb ?? 0).value)
  if (discount.issue) throw discount.issue
  const total = sum([grossMmk, -(discount.mmk ?? 0)])
  if (!Number.isSafeInteger(grossMmk) || !Number.isSafeInteger(dashboard(book).sellMmk + total)) {
    throw new InputIssue('customer', 'The order would exceed the supported MMK total.')
  }
  const leftMmk = draft.payment === 'unpaid' ? total : draft.payment === 'paid' ? 0 : leftToGet(draft.left, total)
  const number = original?.number ?? book.orders.reduce((highest, order) => Math.max(highest, order.number), 0) + 1
  const id = original?.id ?? newOrderId([...book.orders.map(order => order.id), ...reservedIds, draft.id])
  const order: Order = { id, customerId: customer.id, number, date: draft.date, lines, leftMmk, deliveryThb,
    ...(deliveryMmk == null ? {} : { deliveryMmk }), ...(discount.mmk ? { discountMmk: discount.mmk } : {}) }
  return {
    ...book, customers: existing ? book.customers : [...book.customers, customer],
    stock: [...book.stock, ...purchases], orders: [...book.orders, order],
  }
}

// A sale consumes stock through its committed line references. The two can never be posted separately.
export function postDraft(book: Ledger, draft: Draft, reservedIds: readonly string[] = []): Ledger {
  if (!z.iso.date().safeParse(draft.date).success) throw new InputIssue('date', 'Choose a valid date.')
  switch (draft.kind) {
    case 'order': return confirmOrder(book, draft, undefined, reservedIds)
    case 'editOrder': {
      const original = book.orders.find(order => order.id === draft.orderId)
      if (!original) throw new Error('This order is unavailable.')
      const { available, version } = orderEditContext(book, original)
      if (draft.startingVersion !== version) throw new Error('This order or its purchase costs changed. Discard this draft and reopen the order to edit it.')
      const changed = confirmOrder(available, draft, original)
      if (dashboard(changed).finalMmk < 0) {
        throw new InputIssue('left', 'This would take back MMK that has already been exchanged.')
      }
      const updated = changed.orders[changed.orders.length - 1]
      return { ...changed, orders: book.orders.map(order => order.id === original.id ? updated : order) }
    }
    case 'stock': {
      const item = {
        id: draft.id, date: draft.date, product: requireText(draft.product, 'product', 'Enter a product name.'),
        variant: draft.variant.trim(), description: draft.description.trim(),
        quantity: readNumber(draft.quantity, 'quantity', 'quantity', true), ...stockCosts(draft),
      }
      return { ...book, stock: [...book.stock, item] }
    }
    case 'costs': {
      if (!book.stock.some(item => item.id === draft.stockId)) throw new Error('This stock item is unavailable.')
      const costs = stockCosts(draft)
      return { ...book, stock: book.stock.map(item => item.id === draft.stockId ? { ...item, ...costs } : item) }
    }
    case 'balance': {
      const order = book.orders.find(item => item.id === draft.orderId)
      if (!order) throw new Error('This order is unavailable.')
      if (order.leftMmk !== draft.previousLeft) throw new InputIssue('left', 'The balance has changed. Refresh the starting balance.')
      const leftMmk = leftToGet(draft.left, orderMmk(order))
      if (dashboard(book).finalMmk + order.leftMmk - leftMmk < 0) {
        throw new InputIssue('left', 'This would take back MMK that has already been exchanged.')
      }
      return { ...book, orders: book.orders.map(item => item.id === order.id ? { ...item, leftMmk } : item) }
    }
    case 'expense': {
      const description = requireText(draft.description, 'description', 'Enter an expense description.')
      const thb = readNumber(draft.amount, 'thb', 'amount', true)
      if (!thb) throw new InputIssue('amount', 'Enter an expense greater than zero.')
      return { ...book, expenses: [...book.expenses, { id: draft.id, date: draft.date, description, thb }] }
    }
    case 'exchange': {
      const available = dashboard(book).finalMmk
      if (draft.openingMmk !== available) throw new InputIssue('remaining', 'Final MMK has changed. Refresh the starting balance.')
      const remaining = readNumber(draft.remaining, 'mmk', 'remaining', true)
      const mmk = available - remaining
      if (mmk <= 0) throw new InputIssue('remaining', 'MMK remaining must be less than the available balance.')
      const thb = readNumber(draft.received, 'thb', 'received', true)
      if (!thb) throw new InputIssue('received', 'Enter the actual THB received.')
      return { ...book, exchanges: [...book.exchanges, { id: draft.id, date: draft.date, mmk, thb }] }
    }
  }
}
