import { useId, useLayoutEffect, useRef, useState } from 'react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { ArrowLeftRight, Box, Boxes, CircleDollarSign, ClipboardList, FileSearch, PackageOpen, Pencil, ReceiptText, ShoppingBag, Trash2 } from 'lucide-react'
import { errorMessage, useTracker } from '../session'
import { deleteExchange, deleteExpense, deleteStock } from '../storage'
import type { Exchange, Expense, Stock } from '../model'
import { dashboard, itemDelivery, itemTotalWithDelivery, onHand, orderPayment, orderProfitThb, orderRate, orderThbPricing, stockValue } from '../ledger'
import { amount, formatUnitQuote, money, sum } from '../money'
import { BackPageTitle, Create, customerName, DraftList, Empty, Field, orderNumber, PageTitle, Payment, shortDate } from '../components'
import { OrderPages } from '../OrderPages'
import { ReceiptDownload } from '../ReceiptDownload'

export function Orders() {
  const { data: { ledger, drafts } } = useTracker()
  const [params, setParams] = useSearchParams()
  const [search, setSearch] = useState('')
  const status = params.get('status') ?? 'all'
  const query = search.trim().toLocaleLowerCase()
  const orders = ledger.orders.filter(order =>
    (status === 'unpaid' ? (order.leftThb ?? order.leftMmk) > 0 : status === 'paid' ? (order.leftThb ?? order.leftMmk) === 0 : true) &&
    [customerName(ledger, order), orderNumber(order), ...order.lines.map(line => line.product + ' ' + line.variant)]
      .some(value => value.toLocaleLowerCase().includes(query))).reverse().sort((a, b) => b.date.localeCompare(a.date))
  return <><PageTitle title="Orders" detail={ledger.orders.length + ' confirmed orders'} action={<Create kind="order" />} />
    <DraftList drafts={drafts.filter(d => d.kind === 'order' || d.kind === 'editOrder')} />
    <section className="panel"><OrderPages orders={orders} book={ledger} viewKey={JSON.stringify([status, query])}
      empty={<Empty icon={query ? FileSearch : ClipboardList} title={ledger.orders.length ? 'No matching orders' : 'No orders yet'} />}
      renderTools={pager => <div className="list-tools">
        <Field name="search" label="Search orders" type="search" value={search} onChange={setSearch}
          placeholder="Customer, product or order number" headingAction={pager} />
        <div className="tabs" aria-label="Payment filter">{[['all', 'All orders'], ['unpaid', 'Unpaid'], ['paid', 'Fully paid']].map(([value, label]) =>
          <button key={value} aria-pressed={status === value} onClick={() => setParams(value === 'all' ? {} : { status: value }, { replace: true })}>{label}</button>)}</div>
      </div>} /></section></>
}

export function OrderDetail() {
  const { id } = useParams()
  const { data: { ledger, drafts } } = useTracker()
  const order = ledger.orders.find(o => o.id === id)
  if (!order) return <Missing />
  const { total, left, currency } = orderPayment(order)
  const quoteThb = orderThbPricing(order)
  const discount = currency === 'THB' ? quoteThb.discount : order.discountMmk ?? 0
  const rate = orderRate(order.lines.map(line => line.rate))
  const profit = orderProfitThb(ledger, order)
  return <div className="detail-page">
    <BackPageTitle to="/orders" title={customerName(ledger, order)} detail={'Order ' + orderNumber(order) + ' · ' + shortDate(order.date)}
      action={<div className="button-row"><Create kind="balance" target={order.id} icon={Pencil} secondary />
        <Create kind="editOrder" target={order.id} icon={Pencil} />
        <ReceiptDownload key={order.id} order={order} customer={customerName(ledger, order)} /></div>} />
    <DraftList drafts={drafts.filter(d => d.kind === 'balance' && d.orderId === order.id)} />
    <section className="panel form-section"><div className="section-head bare"><h2><CircleDollarSign size={19} />Payment</h2><Payment left={left} currency={currency} /></div>
      <dl className="facts">{discount > 0 && <div><dt>Discount</dt><dd>−{money(discount, currency)}</dd></div>}
        <div><dt>Order total</dt><dd>{money(total, currency)}
        {currency === 'MMK' && quoteThb.total !== null && <div className="muted">{money(quoteThb.total, 'THB')}{quoteThb.partial && ' · Partial'}</div>}</dd></div>
        {rate !== undefined && <div><dt>Quoted exchange rate</dt><dd>{rate} MMK/THB</dd></div>}
        <div><dt>Collected</dt><dd>{money(sum([total, -left]), currency)}</dd></div>
        <div><dt>Left to get</dt><dd>{money(left, currency)}</dd></div></dl>
    </section>
    <div className={'subtotal line-profit' + (profit !== null && profit < 0 ? ' line-profit-alert' : '')}>
      <span>Order profit</span><strong>{money(profit, 'THB')}</strong>
    </div>
    <section className="panel"><div className="section-head"><h2><ShoppingBag size={19} />Order items</h2><span className="count">{order.lines.length}</span></div>
      {order.lines.map((line, index) => {
        const delivery = itemDelivery(order, index)
        const total = itemTotalWithDelivery(line, delivery)
        return <article className="item-detail" key={line.id}>
          <div className="spread"><h3>{line.product}</h3><strong>{money(currency === 'THB' ? total.totalThb : total.totalMmk, currency)}</strong></div>
          <p className="muted">{[line.variant, 'Qty ' + line.quantity].filter(Boolean).join(' · ')}</p>
          {line.description && <p className="description">{line.description}</p>}
          <dl className="facts compact"><div><dt>Item / unit</dt><dd>{formatUnitQuote(line.itemThb, line.itemMmk, line.rate)}</dd></div>
            <div><dt>Delivery</dt><dd>{delivery.deliveryThb === null ? 'Pending' : money(delivery.deliveryThb, 'THB')}
              {delivery.deliveryThb !== null && delivery.deliveryMmk !== undefined && ' / ' + money(delivery.deliveryMmk, 'MMK')}</dd></div>
            {!!line.roundUpMmk && <div><dt>Round-up</dt><dd>+{money(line.roundUpMmk, 'MMK')}</dd></div>}
            <div><dt>Total</dt><dd>{money(total.totalThb, 'THB')}{total.thbPartial && ' (partial)'} / {money(total.totalMmk, 'MMK')}</dd></div></dl>
        </article>
      })}</section></div>
}

export function StockPage() {
  const { data: { ledger, drafts } } = useTracker()
  const [params, setParams] = useSearchParams()
  const all = params.get('view') === 'all'
  const [search, setSearch] = useState('')
  const qty = onHand(ledger)
  const value = stockValue(ledger.stock, item => qty.get(item.id) ?? 0, { includeCargo: false })
  const items = ledger.stock.filter(item => (all || (qty.get(item.id) ?? 0) > 0) &&
    (item.product + ' ' + item.variant).toLocaleLowerCase().includes(search.trim().toLocaleLowerCase())).reverse()
  return <><PageTitle title="Stock" detail={'Unsold stock · ' + money(value.value, 'THB') + (value.partial ? ' · Partial' : '')} action={<Create kind="stock" />} />
    <DraftList drafts={drafts.filter(d => d.kind === 'stock' || d.kind === 'editStock' || d.kind === 'costs')} />
    <section className="panel"><div className="list-tools">
      <Field name="search" label="Search stock" type="search" value={search} onChange={setSearch} placeholder="Product or variant" />
      <div className="tabs" aria-label="Stock filter"><button aria-pressed={!all} onClick={() => setParams({}, { replace: true })}>In stock</button>
        <button aria-pressed={all} onClick={() => setParams({ view: 'all' }, { replace: true })}>All purchases</button></div></div>
      {items.map(item => <Link key={item.id} className="list-row" to={'/stock/' + item.id}>
        <span className="icon-tile"><Box size={19} /></span><span className="row-title grow"><strong>{item.product}</strong><small>{item.variant || shortDate(item.date)}</small></span>
        <span className="quantity">{qty.get(item.id)} / {item.quantity} left</span>
      </Link>)}
      {!items.length && <Empty icon={PackageOpen} title={search ? 'No matching items' : 'No stock here yet'} />}</section></>
}
function DeleteRecordDialog({ open, title, description, label, busy, error, cancel, confirm }: {
  open: boolean; title: string; description: string; label: string; busy: boolean; error: string
  cancel: () => void; confirm: () => void
}) {
  const ref = useRef<HTMLDialogElement>(null)
  const titleId = useId()
  const descriptionId = useId()
  useLayoutEffect(() => {
    const dialog = ref.current
    if (open && dialog && !dialog.open) dialog.showModal()
    if (!open && dialog?.open) dialog.close()
  }, [open])

  return <dialog ref={ref} className="confirm-dialog" aria-labelledby={titleId} aria-describedby={descriptionId}
    onCancel={event => { event.preventDefault(); if (!busy) cancel() }}>
    <div className="confirm-box">
      <strong id={titleId}>{title}</strong>
      <p id={descriptionId}>{description}</p>
      {error && <p className="form-error" role="alert">{error}</p>}
      <div className="button-row">
        <button type="button" className="button secondary" autoFocus disabled={busy} onClick={cancel}>Cancel</button>
        <button type="button" className="button danger" disabled={busy} onClick={confirm}>{busy ? 'Deleting…' : label}</button>
      </div>
    </div>
  </dialog>
}

export function StockDetail() {
  const { id } = useParams()
  const { data: { ledger }, refresh } = useTracker()
  const navigate = useNavigate()
  const [deleteTarget, setDeleteTarget] = useState<Stock | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const deleting = useRef(false)
  const item = ledger.stock.find(item => item.id === id)

  if (!item) return <Missing />
  const qty = onHand(ledger).get(item.id) ?? 0
  const cost = stockValue([item], () => qty, { includeCargo: false })
  const hasSoldUnits = qty < item.quantity
  const boughtForOrder = ledger.orders.some(order => order.lines.some(line => line.id === item.id && line.stockId === item.id))

  async function confirmDelete() {
    if (!deleteTarget || deleting.current) return
    deleting.current = true
    setBusy(true)
    setError('')
    try {
      await deleteStock(deleteTarget)
      await refresh()
      navigate('/stock', { replace: true })
    } catch (e) { setError(errorMessage(e)) }
    finally { deleting.current = false; setBusy(false) }
  }

  return <div className="detail-page"><BackPageTitle to="/stock" title={item.product}
    detail={[item.variant, shortDate(item.date)].filter(Boolean).join(' · ')}
    action={<div className="button-row">
      <Create kind={boughtForOrder ? 'costs' : 'editStock'} target={item.id} icon={Pencil} />
      <button type="button" className="button danger" disabled={hasSoldUnits} onClick={() => {
        setError(''); setDeleteTarget(item)
      }}><Trash2 size={18} />Delete stock</button>
    </div>} />
    <section className="panel form-section"><h2><Boxes size={20} />Stock details</h2>
      {item.description && <p className="description">{item.description}</p>}
      <dl className="facts"><div><dt>Purchased</dt><dd>{item.quantity} units</dd></div><div><dt>On hand</dt><dd>{qty} units</dd></div>
        <div><dt>Buy price / unit</dt><dd>{money(item.buyThb, 'THB')}</dd></div>
        <div><dt>Unsold value</dt><dd>{money(cost.value, 'THB')}{cost.partial && ' · Partial'}</dd></div></dl>
      {qty > 0 && <Create kind="order" target={item.id} secondary>Sell from stock</Create>}
      {hasSoldUnits && <p className="section-help">Stock with sold units cannot be deleted.</p>}
    </section>
    <DeleteRecordDialog open={deleteTarget?.id === item.id} title={`Delete ${deleteTarget?.product ?? item.product} from stock?`}
      description="This permanently removes the purchase from this device." label="Delete stock" busy={busy} error={error}
      cancel={() => { if (!deleting.current) setDeleteTarget(null) }} confirm={() => void confirmDelete()} />
  </div>
}

export function Transactions({ kind }: { kind: 'expense' | 'exchange' }) {
  const { data: { ledger, drafts }, refresh } = useTracker()
  const [deleteTarget, setDeleteTarget] = useState<((Expense | Exchange) & { label: string; value: string }) | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const deleting = useRef(false)
  const totals = dashboard(ledger)
  const expense = kind === 'expense'
  const deleteLabel = expense ? 'Delete expense' : 'Delete exchange'
  const editKind = expense ? 'editExpense' : 'editExchange'
  const rows = expense ? ledger.expenses.map(row => ({ ...row, label: row.description, value: money(row.thb, 'THB') })) :
    ledger.exchanges.map(row => ({ ...row, label: money(row.mmk, 'MMK') + ' exchanged', value: money(row.thb, 'THB') + ' received' }))
  const Icon = expense ? ReceiptText : ArrowLeftRight

  async function confirmDelete() {
    if (!deleteTarget || deleting.current) return
    deleting.current = true
    setBusy(true)
    setError('')
    try {
      if ('description' in deleteTarget) await deleteExpense(deleteTarget)
      else await deleteExchange(deleteTarget)
      setDeleteTarget(null)
      await refresh()
    } catch (issue) { setError(errorMessage(issue)) }
    finally { deleting.current = false; setBusy(false) }
  }

  return <div className="detail-page"><BackPageTitle to="/" title={expense ? 'General costs' : 'Exchanges'}
    detail={expense ? 'Lifetime expenses · ' + money(totals.generalThb, 'THB') : 'Available to exchange · ' + money(totals.finalMmk, 'MMK')}
    action={<Create kind={kind} />} />
    <DraftList drafts={drafts.filter(d => d.kind === kind || d.kind === editKind)} />
    {error && !deleteTarget && <p className="form-error" role="alert">{error}</p>}
    <section className="panel"><div className="section-head"><h2><Icon size={19} />{expense ? 'Expenses' : 'Exchange history'}</h2>
      {!expense && <span className="quantity">{amount(totals.exchangedThb)} THB received</span>}</div>
      {rows.reverse().sort((a, b) => b.date.localeCompare(a.date)).map(row => <div key={row.id} className="list-row">
        <span className="row-title"><strong>{row.label}</strong><small>{shortDate(row.date)}</small></span><b>{row.value}</b>
        <div className="button-row">
          <Create kind={editKind} target={row.id} icon={Pencil} iconOnly />
          <button type="button" className="icon-button" aria-label={`${deleteLabel} ${row.label}`}
            aria-haspopup="dialog" onClick={() => { setError(''); setDeleteTarget(row) }}><Trash2 size={18} aria-hidden="true" /></button>
        </div>
      </div>)}
      {!rows.length && <Empty icon={Icon} title={expense ? 'No expenses yet' : 'No exchanges yet'} />}</section>
    <DeleteRecordDialog open={!!deleteTarget} title={`${deleteLabel}?`}
      description={deleteTarget ? `${deleteTarget.label} · ${deleteTarget.value} · ${shortDate(deleteTarget.date)}` : ''}
      label={deleteLabel} busy={busy} error={error} cancel={() => { if (!deleting.current) setDeleteTarget(null) }}
      confirm={() => void confirmDelete()} />
  </div>
}
export function Missing() {
  return <section className="panel"><Empty icon={FileSearch} title="Record unavailable"><Link className="button secondary" to="/">Go to overview</Link></Empty></section>
}
