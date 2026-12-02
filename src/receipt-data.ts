import { isShortOrderId } from './model.ts'
import type { Order } from './model.ts'
import { itemDelivery, itemTotalWithDelivery, orderDelivery, orderMmk, orderSubtotalMmk } from './ledger.ts'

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
  const shipping = orderDelivery(order).chargedMmk
  const discount = order.discountMmk ?? 0
  const roundUp = order.roundUpMmk ?? 0
  const subtotal = orderSubtotalMmk(order) + shipping
  const total = orderMmk(order)
  const items = order.lines.map((line, index) => ({
    line, priceMmk: itemTotalWithDelivery(line, itemDelivery(order, index)).totalMmk,
  }))
  return { number, filename: (filenameCustomer.trimEnd() || 'Customer') + suffix, items, shipping, subtotal, discount, roundUp, total }
}

export function receiptScale(width: number, height: number) {
  const scale = Math.min(3, 4096 / Math.max(width, height), Math.sqrt(3_000_000 / (width * height)))
  if (!Number.isFinite(scale) || scale < 1 || width <= 0 || height <= 0) {
    throw new Error('This receipt is too long to save as a readable JPG.')
  }
  return scale
}
