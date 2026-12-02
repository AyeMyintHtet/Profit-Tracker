import { z } from 'zod'
import { blankLine, exchangeSchema, expenseSchema, newId, newOrderId, orderSchema, stockSchema, today } from './model.ts'
import type { Draft, DraftKind, DraftLine, DraftOf, Ledger, Order, SaleLine, Stock } from './model.ts'
import { deliveryChargeMmk, extended, InputIssue, lineProfitThb, lineTotals, mmkToThb, orderProfitAfterDelivery, readNumber, readQuote, requireText, sum } from './money.ts'

type OrderDraft = DraftOf<'order' | 'editOrder'>

export function orderSubtotalMmk(order: Order) { return sum(order.lines.map(line => line.totalMmk)) }

export function orderMmk(order: Order) {
  return sum([orderSubtotalMmk(order), orderDelivery(order).chargedMmk, -(order.discountMmk ?? 0), order.roundUpMmk ?? 0])
}

export function orderRate<T extends number | string>(rates: readonly (T | null)[]) {
  const entered = new Set(rates.filter(rate => rate !== null && rate !== ''))
  return entered.size === 1 ? [...entered][0] : undefined
}

export function draftOrderRate(draft: OrderDraft) {
  return draft.quotedRate ?? orderRate(draft.lines.map(line => line.rate.trim()))
}

type Delivery = { deliveryThb: number | null; deliveryMmk?: number }

export function itemDelivery(order: Order, index: number): Delivery {
  const line = order.lines[index]
  if (line.deliveryThb !== undefined) return { deliveryThb: line.deliveryThb, deliveryMmk: line.deliveryMmk }
  // Older orders recorded a single fee. Allocate it once, including expense-only delivery.
  return index === 0 ? { deliveryThb: order.deliveryThb ?? null, deliveryMmk: order.deliveryMmk }
    : { deliveryThb: 0, deliveryMmk: 0 }
}

export function summarizeDelivery(items: Delivery[]) {
  return {
    costThb: sum(items.map(item => item.deliveryThb ?? 0)),
    pending: items.some(item => item.deliveryThb === null),
    chargedThb: sum(items.map(item => item.deliveryMmk === undefined ? 0 : item.deliveryThb ?? 0)),
    chargedMmk: sum(items.map(item => item.deliveryMmk ?? 0)),
  }
}

export function orderDelivery(order: Order) {
  return summarizeDelivery(order.lines.map((_, index) => itemDelivery(order, index)))
}

export function itemTotalWithDelivery(item: { totalMmk: number | null; totalThb: number | null; thbPartial: boolean }, delivery: Delivery) {
  const chargedThb = delivery.deliveryMmk === undefined ? 0 : delivery.deliveryThb ?? 0
  return {
    totalMmk: item.totalMmk === null ? null : sum([item.totalMmk, delivery.deliveryMmk ?? 0]),
    totalThb: item.totalThb === null ? null : sum([item.totalThb, chargedThb]),
    thbPartial: item.thbPartial,
  }
}

export function withItemCharges(draft: OrderDraft, original?: Order): OrderDraft {
  if (draft.deliveryThb === undefined && draft.roundUpMmk === undefined) return draft
  const { deliveryThb, chargeDelivery, roundUpMmk, ...rest } = draft
  const replaceCargo = chargeDelivery && !!deliveryThb?.trim()
  const expenseOnly = deliveryThb !== undefined && original && original.deliveryMmk === undefined && !chargeDelivery &&
    Number(deliveryThb.replace(',', '.')) === (original.deliveryThb ?? 0)
  return { ...rest, lines: draft.lines.map((line, index) => ({
    ...line,
    ...(deliveryThb === undefined ? {} : { deliveryThb: index === 0 ? deliveryThb : '0' }),
    ...(index === 0 && roundUpMmk ? { roundUpMmk } : {}),
    ...(index === 0 && expenseOnly ? { chargeDelivery: false } : {}),
    ...(replaceCargo ? { cargoThb: '', cargoMmk: '' } : {}),
  })) }
}

export function pricedDraftLines(draft: OrderDraft) {
  const rate = draftOrderRate(draft)
  return draft.lines.map(line => ({ ...line, rate: rate ?? line.rate,
    ...(line.chargeDelivery && line.deliveryThb?.trim() ? { cargoThb: '', cargoMmk: '' } : {}) }))
}

export function draftDeliveryPricing(line: DraftLine): Delivery & { issue?: InputIssue } {
  const field = line.id + '.deliveryThb'
  try {
    const deliveryThb = readNumber(line.deliveryThb ?? '', 'thb', field)
    if (line.chargeDelivery === false) return { deliveryThb }
    const rate = deliveryThb ? readNumber(line.rate, 'rate', 'quotedRate') : null
    return { deliveryThb, deliveryMmk: deliveryChargeMmk(deliveryThb ?? 0, rate, field) }
  } catch (issue) {
    if (!(issue instanceof InputIssue)) throw issue
    return { deliveryThb: null, issue }
  }
}

function summarizeThb(lines: SaleLine[], deliveryThb: number) {
  const amounts = lines.flatMap(line => line.totalThb === null ? [] : [line.totalThb])
  const hasThb = amounts.length > 0 || deliveryThb > 0
  return {
    value: hasThb ? sum([...amounts, deliveryThb]) : null,
    partial: hasThb && (amounts.length < lines.length || lines.some(line => line.thbPartial)),
  }
}

function adjustmentsThb(discount: number, roundUp: number, rate: number | null, grossMmk: number | null, grossThb: number | null) {
  if (!discount && !roundUp) return { discount: 0, roundUp: 0 }
  if (rate === null || grossMmk === null || grossThb === null) return null
  // A full discount clears the entire quoted THB amount, including any conversion rounding.
  const discountThb = !discount ? 0 : discount === grossMmk ? grossThb : Math.min(grossThb, mmkToThb(discount, rate))
  return { discount: discountThb, roundUp: mmkToThb(roundUp, rate) }
}

export function draftOrderPricing(draft: OrderDraft, grossMmk: number | null, grossThb: number | null) {
  try {
    const discountMmk = readNumber(draft.discountMmk ?? '', 'mmk', 'discountMmk') ?? 0
    if (grossMmk !== null && discountMmk > grossMmk) throw new InputIssue('discountMmk', 'Discount cannot exceed the total before discount.')
    const rate = discountMmk ? readNumber(draftOrderRate(draft) ?? '', 'rate', 'quotedRate') : null
    if (discountMmk && rate === null) throw new InputIssue('quotedRate', 'Enter the quoted exchange rate for the discount.')
    const adjustment = adjustmentsThb(discountMmk, 0, rate, grossMmk, grossThb)
    const changeThb = adjustment === null ? null : 0 - adjustment.discount
    const totalMmk = grossMmk === null ? null : sum([grossMmk, -discountMmk])
    const totalThb = grossThb === null || changeThb === null ? null : sum([grossThb, changeThb])
    return { discountMmk, totalMmk, totalThb, changeThb }
  } catch (issue) {
    if (!(issue instanceof InputIssue)) throw issue
    return { discountMmk: null, totalMmk: null, totalThb: null, changeThb: null, issue }
  }
}

function savedAdjustmentsThb(order: Order, grossThb: number | null) {
  return adjustmentsThb(order.discountMmk ?? 0, order.roundUpMmk ?? 0, orderRate(order.lines.map(line => line.rate)) ?? null,
    sum([orderSubtotalMmk(order), orderDelivery(order).chargedMmk]), grossThb)
}

export function orderThbPricing(order: Order) {
  const shipping = orderDelivery(order).chargedThb
  const { value: subtotal, partial } = summarizeThb(order.lines, shipping)
  const adjustment = savedAdjustmentsThb(order, subtotal)
  const total = subtotal === null || adjustment === null ? null : sum([subtotal, adjustment.roundUp, -adjustment.discount])
  return { subtotal, total, partial, shipping, discount: adjustment?.discount ?? 0, roundUp: adjustment?.roundUp ?? 0 }
}

export function orderThb(order: Order) {
  const { total, partial } = orderThbPricing(order)
  return { value: total, partial }
}

export function orderPayment(order: Order) {
  if (order.leftThb === undefined) return { currency: 'MMK' as const, total: orderMmk(order), left: order.leftMmk }
  const { value, partial } = orderThb(order)
  if (value === null || partial) throw new Error('This order is missing its THB total.')
  return { currency: 'THB' as const, total: value, left: order.leftThb }
}

export function draftPaymentCurrency(draft: OrderDraft, original?: Order) {
  const currency = draft.receiptCurrency ?? original?.receiptCurrency ?? 'MMK'
  // Older THB receipts still collected MMK unless the user explicitly changes the payment currency.
  if (currency === 'THB' && !draft.collectInReceiptCurrency && original?.leftThb === undefined) return 'MMK'
  return currency
}

export function orderProfitThb(book: Ledger, order: Order) {
  const stock = new Map(book.stock.map(item => [item.id, item]))
  const profits = order.lines.map(line => {
    const purchase = stock.get(line.stockId)
    return !purchase || line.totalThb === null || line.thbPartial ? null : lineProfitThb(line.totalThb, line.quantity, purchase)
  })
  const delivery = orderDelivery(order)
  const adjustment = savedAdjustmentsThb(order, summarizeThb(order.lines, delivery.chargedThb).value)
  const change = adjustment === null ? null : sum([adjustment.roundUp, -adjustment.discount])
  return orderProfitAfterDelivery(profits, delivery.pending ? null : delivery.costThb, delivery.chargedThb, change)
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
  const mmkOrders = book.orders.filter(order => order.leftThb === undefined)
  const thbOrders = book.orders.filter(order => order.leftThb !== undefined)
  const sellMmk = sum(mmkOrders.map(orderMmk))
  const directSalesThb = thbOrders.length ? sum(thbOrders.map(order => orderPayment(order).total)) : null
  const stockInvest = stockValue(book.stock, item => item.quantity)
  const deliveryCostsThb = sum(book.orders.map(order => orderDelivery(order).costThb))
  const generalThb = sum(book.expenses.map(cost => cost.thb))
  const hasOtherCosts = deliveryCostsThb > 0 || generalThb > 0
  const invest = {
    value: stockInvest.value === null && !hasOtherCosts ? null : sum([stockInvest.value ?? 0, deliveryCostsThb, generalThb]),
    partial: stockInvest.partial || (stockInvest.value === null && hasOtherCosts),
  }
  const suspendThb = sum(thbOrders.map(order => order.leftThb ?? 0))
  const directReceivedThb = sum([directSalesThb ?? 0, -suspendThb])
  const exchangedThb = sum(book.exchanges.map(exchange => exchange.thb))
  const receivedThb = sum([directReceivedThb, exchangedThb])
  const profitThb = invest.value === null || invest.partial ? null : sum([receivedThb, -invest.value])
  const suspendMmk = sum(mmkOrders.map(order => order.leftMmk))
  return {
    invest,
    sold: stockValue(book.stock, item => item.quantity - (units.get(item.id) ?? 0)),
    unsold: stockValue(book.stock, item => units.get(item.id) ?? 0),
    sellMmk, sellThb, sellPartial, directSalesThb, generalThb, deliveryCostsThb, profitThb, suspendMmk, suspendThb,
    finalMmk: sellMmk - suspendMmk - sum(book.exchanges.map(exchange => exchange.mmk)),
    receivedThb, directReceivedThb, exchangedThb,
  }
}

export function makeDraft<K extends DraftKind>(kind: K, book: Ledger, target?: string): DraftOf<K>
export function makeDraft(kind: DraftKind, book: Ledger, target?: string): Draft {
  const base = { id: newId(), date: today(), revision: 0, updatedAt: new Date().toISOString() }
  switch (kind) {
    case 'order': {
      const lines = target && book.stock.some(item => item.id === target) ? [{ ...blankLine(), stockId: target }] : []
      return { ...base, kind, customer: '', lines, payment: 'unpaid', left: '', receiptCurrency: 'MMK', collectInReceiptCurrency: true }
    }
    case 'editOrder': {
      const order = book.orders.find(item => item.id === target)
      if (!order) throw new Error('This order is unavailable.')
      const { direct, version } = orderEditContext(book, order)
      const lines = order.lines.map((line, index) => {
        const purchase = direct.get(line.stockId)
        const delivery = itemDelivery(order, index)
        return {
          id: line.id, stockId: purchase ? '' : line.stockId,
          product: line.product, variant: line.variant, description: line.description, quantity: String(line.quantity),
          buyThb: String(purchase?.buyThb ?? ''), actualCargoThb: purchase ? String(purchase.actualCargoThb ?? '') : '0',
          itemThb: String(line.itemThb ?? ''), itemMmk: String(line.itemMmk ?? ''),
          cargoThb: String(line.cargoThb ?? ''), cargoMmk: String(line.cargoMmk ?? ''),
          deliveryThb: String(delivery.deliveryThb ?? ''),
          roundUpMmk: String(line.roundUpMmk ?? (index === 0 ? order.roundUpMmk : undefined) ?? ''),
          ...(delivery.deliveryMmk === undefined && delivery.deliveryThb != null ? { chargeDelivery: false } : {}),
          rate: line.rate !== null && line.rate < 1e-6 ? line.rate.toFixed(8).replace(/0+$/, '') : String(line.rate ?? ''),
        }
      })
      const { left, total } = orderPayment(order)
      const payment = left === 0 ? 'paid' : left === total ? 'unpaid' : 'partial'
      return { ...base, kind, date: order.date, customer: book.customers.find(item => item.id === order.customerId)?.name ?? '',
        lines, payment, left: String(left), receiptCurrency: order.receiptCurrency ?? 'MMK',
        discountMmk: String(order.discountMmk ?? ''), orderId: order.id, startingVersion: version }
    }
    case 'stock':
      return { ...base, kind, product: '', description: '', variant: '', quantity: '1', buyThb: '', actualCargoThb: '0' }
    case 'editStock': {
      const stock = book.stock.find(item => item.id === target)
      if (!stock) throw new Error('This stock item is unavailable.')
      return { ...base, kind, stockId: stock.id, startingVersion: JSON.stringify(stockSchema.parse(stock)),
        date: stock.date, product: stock.product, variant: stock.variant, description: stock.description,
        quantity: String(stock.quantity), buyThb: String(stock.buyThb ?? '') }
    }
    case 'expense':
      return { ...base, kind, description: '', amount: '' }
    case 'editExpense': {
      const expense = book.expenses.find(item => item.id === target)
      if (!expense) throw new Error('This expense is unavailable.')
      return { ...base, kind, expenseId: expense.id, startingVersion: JSON.stringify(expenseSchema.parse(expense)),
        date: expense.date, description: expense.description, amount: String(expense.thb) }
    }
    case 'exchange':
      return { ...base, kind, openingMmk: dashboard(book).finalMmk, remaining: '', received: '' }
    case 'editExchange': {
      const exchange = book.exchanges.find(item => item.id === target)
      if (!exchange) throw new Error('This exchange is unavailable.')
      return { ...base, kind, exchangeId: exchange.id, startingVersion: JSON.stringify(exchangeSchema.parse(exchange)),
        date: exchange.date, exchanged: String(exchange.mmk), received: String(exchange.thb) }
    }
    case 'balance': {
      const order = book.orders.find(order => order.id === target)
      if (!order) throw new Error('This order is unavailable.')
      const { currency, left } = orderPayment(order)
      return { ...base, kind, orderId: order.id, previousLeft: left, left: String(left), paymentCurrency: currency }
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
function leftToGet(raw: string, max: number, currency: 'THB' | 'MMK') {
  const left = readNumber(raw, currency === 'THB' ? 'thb' : 'mmk', 'left', true)
  if (left > max) throw new InputIssue('left', 'Left to get cannot exceed the order total.')
  return left
}

function readExchangeReceived(raw: string) {
  const received = readNumber(raw, 'thb', 'received', true)
  if (!received) throw new InputIssue('received', 'Enter the actual THB received.')
  return received
}

function confirmOrder(book: Ledger, draft: OrderDraft, original?: Order, reservedIds: readonly string[] = []): Ledger {
  if (!draft.lines.length) throw new InputIssue('items', 'Add at least one item before confirming the order.')
  const customerName = requireText(draft.customer, 'customer', 'Enter a customer name.').normalize('NFC').replace(/\s+/g, ' ')
  const existing = book.customers.find(person => person.name.toLocaleLowerCase() === customerName.toLocaleLowerCase())
  const customer = existing ?? { id: draft.id, name: customerName }
  const units = onHand(book)
  const purchases: Stock[] = []
  const lines = pricedDraftLines(withItemCharges(draft, original)).map(input => {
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
      const { deliveryThb, deliveryMmk, issue } = draftDeliveryPricing(input)
      if (issue) throw issue
      return {
        id: input.id, stockId: lot.id, product: lot.product, description: lot.description, variant: lot.variant,
        quantity, ...quote, ...totals, deliveryThb, ...(deliveryMmk === undefined ? {} : { deliveryMmk }),
      }
    } catch (issue) {
      if (issue instanceof InputIssue && issue.field === prefix + 'rate') throw new InputIssue('quotedRate', issue.message)
      throw issue
    }
  })
  const delivery = summarizeDelivery(lines)
  const grossMmk = sum([...lines.map(line => line.totalMmk), delivery.chargedMmk])
  const pricing = draftOrderPricing(draft, grossMmk, summarizeThb(lines, delivery.chargedThb).value)
  if (pricing.issue) throw pricing.issue
  const total = pricing.totalMmk
  if (total === null) throw new InputIssue('customer', 'The order total is incomplete.')
  const currency = draftPaymentCurrency(draft, original)
  const paymentTotal = currency === 'THB' ? pricing.totalThb : total
  if (paymentTotal === null) throw new InputIssue('quotedRate', 'Complete the THB total before confirming the order.')
  if ((currency === 'THB' || lines.some(line => line.roundUpMmk)) && pricing.totalThb !== null && pricing.totalThb > Number.MAX_SAFE_INTEGER / 100) {
    throw new InputIssue('customer', 'The order would exceed the supported THB total.')
  }
  if (!Number.isSafeInteger(grossMmk) || (currency === 'MMK' && !Number.isSafeInteger(dashboard(book).sellMmk + total))) {
    throw new InputIssue('customer', 'The order would exceed the supported MMK total.')
  }
  const left = draft.payment === 'unpaid' ? paymentTotal : draft.payment === 'paid' ? 0 : leftToGet(draft.left, paymentTotal, currency)
  const number = original?.number ?? book.orders.reduce((highest, order) => Math.max(highest, order.number), 0) + 1
  const id = original?.id ?? newOrderId([...book.orders.map(order => order.id), ...reservedIds, draft.id])
  const order: Order = { id, customerId: customer.id, number, date: draft.date, lines, leftMmk: currency === 'MMK' ? left : 0,
    ...(currency === 'THB' ? { leftThb: left } : {}),
    receiptCurrency: draft.receiptCurrency ?? original?.receiptCurrency ?? 'MMK',
    ...(pricing.discountMmk ? { discountMmk: pricing.discountMmk } : {}) }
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
    case 'stock':
    case 'editStock': {
      const details = {
        date: draft.date, product: requireText(draft.product, 'product', 'Enter a product name.'),
        variant: draft.variant.trim(), description: draft.description.trim(),
        quantity: readNumber(draft.quantity, 'quantity', 'quantity', true),
        buyThb: readNumber(draft.buyThb, 'thb', 'buyThb'),
      }
      if (draft.kind === 'stock') {
        const actualCargoThb = readNumber(draft.actualCargoThb, 'thb', 'actualCargoThb')
        return { ...book, stock: [...book.stock, { id: draft.id, ...details, actualCargoThb }] }
      }
      const original = book.stock.find(item => item.id === draft.stockId)
      if (!original) throw new Error('This stock item is unavailable.')
      if (draft.startingVersion !== JSON.stringify(stockSchema.parse(original))) {
        throw new Error('This stock item changed. Discard this draft and reopen the item to edit it.')
      }
      const sold = original.quantity - (onHand(book).get(original.id) ?? 0)
      if (details.quantity < sold) throw new InputIssue('quantity', `Purchase quantity must cover the ${sold} units already sold.`)
      return { ...book, stock: book.stock.map(item => item.id === original.id ? { ...original, ...details } : item) }
    }
    case 'costs': {
      if (!book.stock.some(item => item.id === draft.stockId)) throw new Error('This stock item is unavailable.')
      const costs = stockCosts(draft)
      return { ...book, stock: book.stock.map(item => item.id === draft.stockId ? { ...item, ...costs } : item) }
    }
    case 'balance': {
      const order = book.orders.find(item => item.id === draft.orderId)
      if (!order) throw new Error('This order is unavailable.')
      const payment = orderPayment(order)
      if (payment.left !== draft.previousLeft || payment.currency !== (draft.paymentCurrency ?? 'MMK')) {
        throw new InputIssue('left', 'The balance has changed. Refresh the starting balance.')
      }
      const left = leftToGet(draft.left, payment.total, payment.currency)
      if (payment.currency === 'MMK' && dashboard(book).finalMmk + payment.left - left < 0) {
        throw new InputIssue('left', 'This would take back MMK that has already been exchanged.')
      }
      const balance = payment.currency === 'THB' ? { leftThb: left } : { leftMmk: left }
      return { ...book, orders: book.orders.map(item => item.id === order.id ? { ...item, ...balance } : item) }
    }
    case 'expense':
    case 'editExpense': {
      const description = requireText(draft.description, 'description', 'Enter an expense description.')
      const thb = readNumber(draft.amount, 'thb', 'amount', true)
      if (!thb) throw new InputIssue('amount', 'Enter an expense greater than zero.')
      const details = { date: draft.date, description, thb }
      if (draft.kind === 'expense') return { ...book, expenses: [...book.expenses, { id: draft.id, ...details }] }

      const original = book.expenses.find(item => item.id === draft.expenseId)
      if (!original) throw new Error('This expense is unavailable.')
      if (draft.startingVersion !== JSON.stringify(expenseSchema.parse(original))) {
        throw new Error('This expense changed. Discard this draft and reopen the expense to edit it.')
      }
      return { ...book, expenses: book.expenses.map(item => item.id === original.id ? { ...original, ...details } : item) }
    }
    case 'exchange': {
      const available = dashboard(book).finalMmk
      if (draft.openingMmk !== available) throw new InputIssue('remaining', 'Final MMK has changed. Refresh the starting balance.')
      const remaining = readNumber(draft.remaining, 'mmk', 'remaining', true)
      const mmk = available - remaining
      if (mmk <= 0) throw new InputIssue('remaining', 'MMK remaining must be less than the available balance.')
      const thb = readExchangeReceived(draft.received)
      return { ...book, exchanges: [...book.exchanges, { id: draft.id, date: draft.date, mmk, thb }] }
    }
    case 'editExchange': {
      const original = book.exchanges.find(item => item.id === draft.exchangeId)
      if (!original) throw new Error('This exchange is unavailable.')
      if (draft.startingVersion !== JSON.stringify(exchangeSchema.parse(original))) {
        throw new Error('This exchange changed. Discard this draft and reopen the exchange to edit it.')
      }
      const mmk = readNumber(draft.exchanged, 'mmk', 'exchanged', true)
      if (!mmk) throw new InputIssue('exchanged', 'Enter an amount greater than zero.')
      if (mmk > dashboard(book).finalMmk + original.mmk) {
        throw new InputIssue('exchanged', 'The amount exceeds the MMK available for this exchange.')
      }
      const thb = readExchangeReceived(draft.received)
      return { ...book, exchanges: book.exchanges.map(item => item.id === original.id ? { ...original, date: draft.date, mmk, thb } : item) }
    }
  }
}
