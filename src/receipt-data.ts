import { isShortOrderId } from './model.ts'
import type { Order } from './model.ts'
import { orderMmk, orderSubtotalMmk } from './ledger.ts'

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
  const shipping = order.deliveryMmk ?? 0
  const discount = order.discountMmk ?? 0
  const total = orderMmk(order)
  return { number, filename: (filenameCustomer.trimEnd() || 'Customer') + suffix, shipping, subtotal: orderSubtotalMmk(order), discount, total }
}

export function receiptScale(width: number, height: number) {
  const scale = Math.min(3, 4096 / Math.max(width, height), Math.sqrt(3_000_000 / (width * height)))
  if (!Number.isFinite(scale) || scale < 1 || width <= 0 || height <= 0) {
    throw new Error('This receipt is too long to save as a readable JPG.')
  }
  return scale
}
