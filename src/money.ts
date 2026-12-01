import { Decimal } from 'decimal.js'
import type { DraftLine, Quote, Stock } from './model.ts'

export type NumberKind = 'mmk' | 'thb' | 'rate' | 'quantity'
export class InputIssue extends Error {
  field: string
  constructor(field: string, message: string) {
    super(message)
    this.field = field
  }
}
export function requireText(value: string, field: string, message: string) {
  if (!value.trim()) throw new InputIssue(field, message)
  return value.trim()
}

export function numberInputError(value: string, kind: NumberKind) {
  const precision = kind === 'thb' ? 2 : kind === 'rate' ? 8 : 0
  if (!precision) return /^\d*$/.test(value) ? undefined : 'Enter a whole number.'
  const match = /^\d*(?:[.,](\d*))?$/.exec(value)
  if (!match || (match[1]?.length ?? 0) > precision) {
    return 'Enter a number with up to ' + precision + ' decimal places.'
  }
}

// Draft strings keep the original decimal separator, trailing zeroes and caret position.
export function readNumber(raw: string, kind: NumberKind, field: string, required: true): number
export function readNumber(raw: string, kind: NumberKind, field: string, required?: boolean): number | null
export function readNumber(raw: string, kind: NumberKind, field: string, required = false) {
  const value = raw.trim()
  if (!value) {
    if (required) throw new InputIssue(field, 'Enter a value.')
    return null
  }
  const formatError = numberInputError(value, kind)
  if (formatError) throw new InputIssue(field, formatError)
  if (value === '.' || value === ',') throw new InputIssue(field, 'Enter a number.')
  const decimal = new Decimal(value.replace(',', '.'))
  const limit = kind === 'thb' ? Number.MAX_SAFE_INTEGER / 100 : Number.MAX_SAFE_INTEGER
  if (decimal.gt(limit) || !decimal.eq(new Decimal(decimal.toNumber()))) throw new InputIssue(field, 'This amount is too large.')
  if ((kind === 'quantity' || kind === 'rate') && decimal.isZero()) throw new InputIssue(field, 'Enter a value greater than zero.')
  return decimal.toNumber()
}

export function readQuote(line: DraftLine): Quote {
  const key = line.id + '.'
  const roundUpMmk = readNumber(line.roundUpMmk ?? '', 'mmk', key + 'roundUpMmk')
  return {
    itemThb: readNumber(line.itemThb, 'thb', key + 'itemThb'),
    itemMmk: readNumber(line.itemMmk, 'mmk', key + 'itemMmk'),
    cargoThb: readNumber(line.cargoThb, 'thb', key + 'cargoThb'),
    cargoMmk: readNumber(line.cargoMmk, 'mmk', key + 'cargoMmk'),
    rate: readNumber(line.rate, 'rate', key + 'rate'),
    ...(roundUpMmk ? { roundUpMmk } : {}),
  }
}

function quotedPair(thb: number | null, mmk: number | null, rate: number | null) {
  const toMmk = thb === null || (!rate && thb !== 0) ? null : new Decimal(thb).times(rate ?? 0)
  const toThb = mmk === null || (!rate && mmk !== 0) ? null : new Decimal(mmk).div(rate ?? 1)
  return {
    mmk: mmk === null ? toMmk : new Decimal(mmk),
    thb: thb === null ? toThb : new Decimal(thb),
  }
}
function quotedTotals(quote: Quote, quantity: number, prefix: string) {
  const parts = [quotedPair(quote.itemThb, quote.itemMmk, quote.rate)]
  if (quote.cargoThb !== null || quote.cargoMmk !== null) parts.push(quotedPair(quote.cargoThb, quote.cargoMmk, quote.rate))
  const mmk = parts.flatMap(p => p.mmk === null ? [] : [p.mmk])
  const thb = parts.flatMap(p => p.thb === null ? [] : [p.thb])
  const roundUp = quote.roundUpMmk ?? 0
  if (roundUp && !quote.rate) throw new InputIssue('quotedRate', 'Enter the quoted exchange rate for the item round-up.')
  const roundUpThb = roundUp && quote.rate ? mmkToThb(roundUp, quote.rate) : 0
  const totalMmk = mmk.length === parts.length ? Decimal.sum(...mmk).times(quantity).toDecimalPlaces(0).plus(roundUp).toNumber() : null
  const totalThb = thb.length ? Decimal.sum(...thb).times(quantity).toDecimalPlaces(2).plus(roundUpThb).toNumber() : null
  if ((totalMmk !== null && !Number.isSafeInteger(totalMmk)) || (totalThb !== null && totalThb > Number.MAX_SAFE_INTEGER / 100)) {
    if (roundUp) throw new InputIssue(prefix + 'roundUpMmk', 'The round-up would make the item total too large.')
    throw new InputIssue(prefix + 'quantity', 'The line total is too large.')
  }
  return { totalMmk, totalThb, thbPartial: thb.length > 0 && thb.length < parts.length }
}
export function lineTotals(quote: Quote, quantity: number, prefix = '') {
  if (quote.itemMmk === null && quote.itemThb === null) throw new InputIssue(prefix + 'itemThb', 'Enter an item price in THB or MMK.')
  const totals = quotedTotals(quote, quantity, prefix)
  if (totals.totalMmk === null) throw new InputIssue(prefix + 'rate', 'Enter a rate or the MMK price to confirm this line.')
  return { ...totals, totalMmk: totals.totalMmk }
}

export function draftLineTotals(line: DraftLine) {
  return quotedTotals(readQuote(line), readNumber(line.quantity, 'quantity', line.id + '.quantity', true), line.id + '.')
}

type UnitCosts = Pick<Stock, 'buyThb' | 'actualCargoThb'>

export function lineProfitThb(totalThb: number, quantity: number, { buyThb, actualCargoThb }: UnitCosts) {
  if (buyThb === null || actualCargoThb === null) return null
  const cost = new Decimal(buyThb).plus(actualCargoThb).times(quantity)
  return new Decimal(totalThb).minus(cost).toNumber()
}

export function draftLineProfit(line: DraftLine, stock?: UnitCosts): { value: number | null; error?: string } {
  const prefix = line.id + '.'
  if (line.stockId && !stock) return { value: null }
  try {
    const quote = readQuote(line)
    if (quote.itemThb === null && quote.itemMmk === null) return { value: null }
    const requiresRate = (quote.itemThb === null && (quote.itemMmk ?? 0) > 0) ||
      (quote.cargoThb === null && (quote.cargoMmk ?? 0) > 0)
    if (requiresRate && quote.rate === null) return { value: null, error: 'Enter the quoted exchange rate.' }

    const quantity = readNumber(line.quantity, 'quantity', prefix + 'quantity', true)
    const { totalThb } = quotedTotals(quote, quantity, prefix)
    if (totalThb === null) return { value: null }
    const costs = stock ?? {
      buyThb: readNumber(line.buyThb, 'thb', prefix + 'buyThb'),
      actualCargoThb: readNumber(line.actualCargoThb, 'thb', prefix + 'actualCargoThb'),
    }
    const value = lineProfitThb(totalThb, quantity, costs)
    return value === null
      ? { value, error: stock ? 'Complete the purchase costs in Stock.' : 'Complete the purchase costs for this item.' }
      : { value }
  } catch (issue) {
    const error = issue instanceof InputIssue && issue.field === 'quotedRate' ? issue.message :
      issue instanceof InputIssue && issue.field === prefix + 'rate' ? 'Enter a valid quoted exchange rate.' : undefined
    return { value: null, error }
  }
}

export function deliveryChargeMmk(deliveryThb: number, rate: number | null, field = 'deliveryThb') {
  if (deliveryThb === 0) return 0
  if (rate === null) throw new InputIssue('quotedRate', 'Enter the quoted exchange rate to calculate delivery in MMK.')
  const amount = new Decimal(deliveryThb).times(rate).toDecimalPlaces(0).toNumber()
  if (!Number.isSafeInteger(amount)) throw new InputIssue(field, 'The delivery amount is too large in MMK.')
  return amount
}

export function mmkToThb(mmk: number, rate: number) {
  return new Decimal(mmk).div(rate).toDecimalPlaces(2).toNumber()
}

export function orderProfitAfterDelivery(lineProfits: (number | null)[], deliveryThb: number | null | undefined, chargedThb = 0, adjustmentThb: number | null = 0) {
  if (deliveryThb == null || adjustmentThb === null || !lineProfits.every(profit => profit !== null)) return null
  return sum([...lineProfits, chargedThb, -deliveryThb, adjustmentThb])
}

export function sum(values: number[]) {
  return values.reduce((total, value) => total.plus(value), new Decimal(0)).toNumber()
}
export function extended(value: number, quantity: number) {
  return new Decimal(value).times(quantity).toNumber()
}
const format = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 })
export function amount(value: number | null) { return value === null ? '—' : format.format(value) }
export function money(value: number | null, unit: 'MMK' | 'THB') {
  return value === null ? '—' : amount(value) + ' ' + unit
}
export function formatUnitQuote(thb: number | null, mmk: number | null, rate: number | null) {
  if (thb === null && mmk === null) return '—'
  const pair = quotedPair(thb, mmk, rate)
  return money(pair.thb?.toNumber() ?? null, 'THB') + ' / ' + money(pair.mmk?.toNumber() ?? null, 'MMK')
}
