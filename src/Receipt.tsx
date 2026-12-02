import { createRoot } from 'react-dom/client'
import { flushSync } from 'react-dom'
import html2canvas from '@html2canvas/html2canvas'
import { Phone } from 'lucide-react'
import '@fontsource/noto-sans-myanmar/myanmar-400.css'
import '@fontsource/noto-sans-myanmar/myanmar-700.css'
import type { Order } from './model'
import { amount, money } from './money'
import { receiptData, receiptScale } from './receipt-data'
import type { ReceiptDesign } from './receipt-data'
import artwork from './receipt-artwork.jpg'
import btsArtwork from './receipt-bts-artwork.jpg'
import './receipt.css'
import './receipt-bts.css'

const receiptArtwork: Record<ReceiptDesign, string> = {
  default: artwork,
  bts: btsArtwork,
}

function ReceiptArtwork({ className, src }: { className: string; src: string }) {
  return <div className={'receipt-artwork ' + className} aria-hidden="true"><img src={src} alt="" /></div>
}

export function Receipt({ order, customer, design = 'default' }: { order: Order; customer: string; design?: ReceiptDesign }) {
  const receipt = receiptData(order, customer)
  const source = receiptArtwork[design]
  return <article className="receipt-sheet" data-design={design}>
    <header className="receipt-header">
      <ReceiptArtwork className="receipt-header-art" src={source} />
      <div className="receipt-invoice">#{receipt.number}</div>
      <div className="receipt-date"><span className="receipt-date-label">DATE: </span>{order.date.split('-').reverse().join('.')}</div>
      <div className="receipt-customer">{design === 'bts' && 'Bill To : '}{customer}</div>
    </header>
    <div className="receipt-items">
      <ReceiptArtwork className="receipt-items-art left" src={source} />
      <ReceiptArtwork className="receipt-items-art right" src={source} />
      <table>
        <colgroup><col className="receipt-quantity" /><col /><col className="receipt-price" /></colgroup>
        <thead><tr><th scope="col" aria-label="Quantity">Qty</th><th scope="col">Item</th><th scope="col">{design === 'bts' ? 'Price' : `Price(${receipt.currency})`}</th></tr></thead>
        <tbody>{receipt.items.map(({ line, price }) => <tr key={line.id}>
          <td>{line.quantity}x</td>
          <td><div>{line.product}</div>
            {line.variant && <div>{line.variant}</div>}
            {line.description && <div>{line.description}</div>}</td>
          <td>{amount(price)}</td>
        </tr>)}</tbody>
      </table>
    </div>
    <div className="receipt-summary">
      <ReceiptArtwork className="receipt-summary-art left" src={source} />
      <ReceiptArtwork className="receipt-summary-art right" src={source} />
      <dl>
        <div><dt>Subtotal:</dt><dd>{money(receipt.subtotal, receipt.currency)}</dd></div>
        {receipt.discount > 0 && <div><dt>Discount:</dt><dd>−{money(receipt.discount, receipt.currency)}</dd></div>}
        <div className="receipt-total"><dt>TOTAL:</dt><dd>{money(receipt.total, receipt.currency)}</dd></div>
      </dl>
    </div>
    <footer className="receipt-footer">
      <ReceiptArtwork className="receipt-footer-art" src={source} />
      <div className="receipt-contact">
        <Phone size={18} aria-hidden="true" />
        <span>Contact: +66827570779</span>
      </div>
    </footer>
  </article>
}

export async function createReceiptJpeg(order: Order, customer: string, design: ReceiptDesign = 'default') {
  const host = document.createElement('div')
  host.className = 'receipt-render-host'
  host.setAttribute('aria-hidden', 'true')
  document.body.append(host)
  const root = createRoot(host)
  let canvas: HTMLCanvasElement | undefined
  try {
    flushSync(() => root.render(<Receipt order={order} customer={customer} design={design} />))
    const image = new Image()
    image.src = receiptArtwork[design]
    await Promise.all([image.decode(), document.fonts.ready])

    const sheet = host.firstElementChild as HTMLElement
    const { width, height } = sheet.getBoundingClientRect()
    const scale = receiptScale(width, height)
    canvas = await html2canvas(sheet, {
      width, height, scale, windowWidth: Math.ceil(width), windowHeight: Math.ceil(height),
      scrollX: 0, scrollY: 0, logging: false, backgroundColor: getComputedStyle(sheet).backgroundColor,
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
