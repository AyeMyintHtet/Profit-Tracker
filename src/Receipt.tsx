import { createRoot } from 'react-dom/client'
import { flushSync } from 'react-dom'
import html2canvas from '@html2canvas/html2canvas'
import { Phone } from 'lucide-react'
import '@fontsource/noto-sans-myanmar/myanmar-400.css'
import '@fontsource/noto-sans-myanmar/myanmar-700.css'
import type { Order } from './model'
import { amount, money } from './money'
import { receiptData, receiptScale } from './receipt-data'
import artwork from './receipt-artwork.jpg'
import './receipt.css'

function ReceiptArtwork({ className }: { className: string }) {
  return <div className={'receipt-artwork ' + className} aria-hidden="true"><img src={artwork} alt="" /></div>
}

export function Receipt({ order, customer }: { order: Order; customer: string }) {
  const receipt = receiptData(order, customer)
  return <article className="receipt-sheet">
    <header className="receipt-header">
      <ReceiptArtwork className="receipt-header-art" />
      <div className="receipt-invoice">#{receipt.number}</div>
      <div className="receipt-date">DATE: {order.date.replaceAll('-', '.')}</div>
      <div className="receipt-customer">{customer}</div>
    </header>
    <div className="receipt-items">
      <ReceiptArtwork className="receipt-items-art left" />
      <ReceiptArtwork className="receipt-items-art right" />
      <table>
        <colgroup><col className="receipt-quantity" /><col /><col className="receipt-price" /></colgroup>
        <thead><tr><th aria-label="Quantity" /><th scope="col">Item</th><th scope="col">Price(mmk)</th></tr></thead>
        <tbody>{receipt.items.map(({ line, priceMmk }) => <tr key={line.id}>
          <td>{line.quantity}x</td>
          <td><div>{line.product}</div>
            {line.variant && <div>{line.variant}</div>}
            {line.description && <div>{line.description}</div>}
            {!!line.roundUpMmk && <div>Round-up +{money(line.roundUpMmk, 'MMK')}</div>}</td>
          <td>{amount(priceMmk)}</td>
        </tr>)}</tbody>
      </table>
    </div>
    <div className="receipt-summary">
      <ReceiptArtwork className="receipt-summary-art left" />
      <ReceiptArtwork className="receipt-summary-art right" />
      <dl>
        <div><dt>Subtotal:</dt><dd>{money(receipt.subtotal, 'MMK')}</dd></div>
        {receipt.discount > 0 && <div><dt>Discount:</dt><dd>−{money(receipt.discount, 'MMK')}</dd></div>}
        {receipt.roundUp > 0 && <div><dt>Round-up:</dt><dd>+{money(receipt.roundUp, 'MMK')}</dd></div>}
        <div className="receipt-total"><dt>TOTAL:</dt><dd>{money(receipt.total, 'MMK')}</dd></div>
      </dl>
    </div>
    <footer className="receipt-footer">
      <ReceiptArtwork className="receipt-footer-art" />
      <div className="receipt-contact">
        <Phone size={18} aria-hidden="true" />
        <span>Contact: +66827570779</span>
      </div>
    </footer>
  </article>
}

export async function createReceiptJpeg(order: Order, customer: string) {
  const host = document.createElement('div')
  host.className = 'receipt-render-host'
  host.setAttribute('aria-hidden', 'true')
  document.body.append(host)
  const root = createRoot(host)
  let canvas: HTMLCanvasElement | undefined
  try {
    flushSync(() => root.render(<Receipt order={order} customer={customer} />))
    const image = new Image()
    image.src = artwork
    await Promise.all([image.decode(), document.fonts.ready])

    const sheet = host.firstElementChild as HTMLElement
    const { width, height } = sheet.getBoundingClientRect()
    const scale = receiptScale(width, height)
    canvas = await html2canvas(sheet, {
      width, height, scale, windowWidth: Math.ceil(width), windowHeight: Math.ceil(height),
      scrollX: 0, scrollY: 0, logging: false, backgroundColor: '#f4d9d8',
      imageSmoothingQuality: 'high',
      onclone: (_document, element) => { element.parentElement?.classList.remove('receipt-render-host') },
    })
    return await new Promise<Blob>((resolve, reject) => canvas!.toBlob(blob => {
      if (blob?.type === 'image/jpeg' && blob.size > 0) resolve(blob)
      else reject(new Error('The browser could not export this receipt as a JPG.'))
    }, 'image/jpeg', 0.95))
  } finally {
    if (canvas) { canvas.width = 0; canvas.height = 0 }
    root.unmount()
    host.remove()
  }
}
