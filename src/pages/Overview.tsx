import { useId, useLayoutEffect, useRef, useState } from 'react'
import { Link, useLocation, useNavigate } from 'react-router-dom'
import { ChevronDown, ChevronRight, Clock3, ReceiptText, ShoppingBag, Wallet, WalletCards } from 'lucide-react'
import type { LucideIcon } from 'lucide-react'
import { useTracker } from '../session'
import { dashboard } from '../ledger'
import { amount, money } from '../money'
import { Create, customerName, PageTitle } from '../components'
import { ReceiptDownload } from '../ReceiptDownload'
import type { Ledger } from '../model'

function Metric({ title, icon: Icon, tone, to, value, unit, other, partial }: {
  title: string; icon: LucideIcon; tone: string; to: string; value: number | null;
  unit: 'THB' | 'MMK'; other: string; partial?: boolean
}) {
  return <Link to={to} className={'metric ' + tone}>
    <div className="metric-label"><span className="metric-icon"><Icon size={19} /></span><h2>{title}</h2></div>
    <div className="metric-value">{amount(value)} <span>{unit}</span></div>
    <div className="metric-foot"><span>{other}</span>{partial && <small>Partial</small>}</div>
  </Link>
}

function InvestMetric({ totals }: { totals: ReturnType<typeof dashboard> }) {
  const id = useId()
  const [expanded, setExpanded] = useState(false)
  const breakdown = [
    ['Sold', totals.sold],
    ['Unsold', totals.unsold],
    ['Delivery', { value: totals.deliveryCostsThb, partial: false }],
    ['General cost', { value: totals.generalThb, partial: false }],
  ] as const

  return <div className="metric invest">
    <button type="button" className="invest-toggle" aria-expanded={expanded} aria-controls={id} onClick={() => setExpanded(open => !open)}>
      <span className="metric-label"><span className="metric-icon"><Wallet size={19} /></span><span className="metric-title">Invest</span></span>
      <span className="metric-value">{amount(totals.invest.value)} <span>THB{totals.invest.partial && ' (partial)'}</span></span>
      <span className="metric-foot">Breakdown<ChevronDown size={15} aria-hidden="true" /></span>
    </button>
    <div id={id} className="invest-disclosure" inert={!expanded}>
      <div className="invest-disclosure-content">
        <dl className="facts compact invest-breakdown">
          {breakdown.map(([label, cost]) => <div key={label}><dt>{label}</dt>
            <dd>{money(cost.value, 'THB')}{cost.partial && <small className="muted"> (partial)</small>}</dd></div>)}
        </dl>
        <Link to="/stock?view=all" className="text-action">View purchases<ChevronRight size={15} aria-hidden="true" /></Link>
      </div>
    </div>
  </div>
}

function ReceiptPrompt({ ledger }: { ledger: Ledger }) {
  const { state } = useLocation()
  const navigate = useNavigate()
  const dialog = useRef<HTMLDialogElement>(null)
  const titleId = useId()
  const descriptionId = useId()
  const orderId: unknown = state?.receiptOrderId
  const order = typeof orderId === 'string' ? ledger.orders.find(record => record.id === orderId) : undefined
  const visible = !!order
  useLayoutEffect(() => {
    const prompt = dialog.current
    if (visible && prompt && !prompt.open) prompt.showModal()
  }, [visible])

  if (!order) return null
  return <dialog ref={dialog} className="panel receipt-dialog" aria-labelledby={titleId} aria-describedby={descriptionId}
    onClose={event => { if (event.target === event.currentTarget) navigate('/', { replace: true }) }}>
    <h2 id={titleId}>Order confirmed</h2>
    <p id={descriptionId}>Would you like to download a receipt?</p>
    <form method="dialog" className="receipt-actions">
      <ReceiptDownload key={order.id} order={order} customer={customerName(ledger, order)} prompt />
    </form>
  </dialog>
}

export function Overview() {
  const { data: { ledger } } = useTracker()
  const totals = dashboard(ledger)
  return <>
    <PageTitle title="Overview" action={<Create kind="order" />} />
    <div className="section-label"><span className="label-rule" />Lifetime balances</div>
    <section className="metrics" aria-label="Lifetime balances">
      <InvestMetric totals={totals} />
      <Metric title="Sell" icon={ShoppingBag} tone="sell" to="/orders" unit="MMK" value={totals.sellMmk}
        other={'THB ' + amount(totals.directSalesThb ?? totals.sellThb)} partial={totals.directSalesThb === null && totals.sellPartial} />
      <Metric title="General Cost" icon={ReceiptText} tone="cost" to="/expenses" unit="THB" value={totals.generalThb} other="MMK —" />
      <Metric title="Suspend" icon={Clock3} tone="suspend" to="/orders?status=unpaid" unit="MMK" value={totals.suspendMmk}
        other={'THB ' + amount(totals.directSalesThb === null ? null : totals.suspendThb)} />
      <Link to="/exchanges" className="cash-card">
        <div className="cash-art" aria-hidden="true"><i /><i /><i /><i /></div>
        <div className="cash-content">
          <div className="cash-heading"><span><WalletCards size={21} /></span><h2>Net Profit</h2><ChevronRight size={19} aria-hidden="true" /></div>
          <p className="cash-value">{amount(totals.profitThb)} <span>THB</span></p>
          <p className="cash-caption">{totals.profitThb === null ? 'Investment costs are incomplete' :
            `${money(totals.receivedThb, 'THB')} received − ${money(totals.invest.value, 'THB')} invested`}</p>
          {totals.directReceivedThb > 0 && totals.exchangedThb > 0 && <p className="cash-caption">
            {money(totals.directReceivedThb, 'THB')} from orders · {money(totals.exchangedThb, 'THB')} from exchanges
          </p>}
          <div className="cash-balance"><span>Available to exchange</span><strong>{money(totals.finalMmk, 'MMK')}</strong></div>
        </div>
      </Link>
    </section>
    <footer>
      <p className="section-help">Track orders, stock, expenses, and exchanges on this device. Google Drive backup is optional.</p>
      <nav className="button-row" aria-label="App information">
        <a className="text-action" href={import.meta.env.BASE_URL + 'privacy.html'}>Privacy Policy</a>
        <a className="text-action" href={import.meta.env.BASE_URL + 'terms.html'}>Terms of Service</a>
      </nav>
    </footer>
    <ReceiptPrompt ledger={ledger} />
  </>
}
