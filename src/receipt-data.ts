import { isShortOrderId } from './model.ts'
import type { Order } from './model.ts'
import { itemDelivery, itemTotalWithDelivery, orderDelivery, orderMmk, orderSubtotalMmk, orderThbPricing } from './ledger.ts'

export const receiptDesigns = [
  { value: 'default', label: 'Default' },
  { value: 'bts', label: 'BTS design' },
] as const
export type ReceiptDesign = (typeof receiptDesigns)[number]['value']

export function receiptData(order: Order, customer: string) {
  const number = `HC-${isShortOrderId(order.id) ? order.id : String(order.number).padStart(4, '0')}`
  const suffix = ` - ${number}.jpg`
  const safeCustomer = customer.normalize('NFC').replace(/[<>:"/\\|?*\x00-\x1f\x7f]+/g, ' ')
    .replace(/\s+/g, ' ').replace(/^[. ]+|[. ]+$/g, '')
  const encoder = new TextEncoder()
  let bytesLeft = 255 - encoder.encode(suffix).length
  let filenameCustomer = ''
  for (const character of safeCustomer) {
    bytesLeft -= encoder.encode(character).length
    if (bytesLeft < 0) break
    filenameCustomer += character
  }
  const currency = order.receiptCurrency ?? 'MMK'
  const thb = currency === 'THB' ? orderThbPricing(order) : null
  if (thb && (thb.partial || thb.subtotal === null || thb.total === null)) {
    throw new Error('Complete the THB pricing before downloading a THB receipt.')
  }
  const shipping = thb?.shipping ?? orderDelivery(order).chargedMmk
  const subtotal = thb?.subtotal ?? orderSubtotalMmk(order) + shipping
  const discount = thb?.discount ?? order.discountMmk ?? 0
  const roundUp = thb?.roundUp ?? order.roundUpMmk ?? 0
  const total = thb?.total ?? orderMmk(order)
  const items = order.lines.map((line, index) => {
    const totals = itemTotalWithDelivery(line, itemDelivery(order, index))
    return { line, price: currency === 'THB' ? totals.totalThb : totals.totalMmk }
  })
  return { number, filename: (filenameCustomer.trimEnd() || 'Customer') + suffix, currency, items, shipping, subtotal, discount, roundUp, total }
}

export function receiptScale(width: number, height: number) {
  const scale = Math.min(3, 4096 / Math.max(width, height), Math.sqrt(3_000_000 / (width * height)))
  if (!Number.isFinite(scale) || scale < 1 || width <= 0 || height <= 0) {
    throw new Error('This receipt is too long to save as a readable JPG.')
  }
  return scale
}
