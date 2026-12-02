import { useContext, useId, useLayoutEffect, useRef, useState } from 'react'
import type { FormEvent, KeyboardEvent, ReactNode } from 'react'
import { useLocation, useNavigate, useParams } from 'react-router-dom'
import { ArrowLeftRight, Box, Check, ChevronDown, ChevronUp, CircleDollarSign, ClipboardList, CloudOff, Package, Pencil, Plus, ReceiptText, Trash2, UserRound, Wallet, X } from 'lucide-react'
import type { LucideIcon } from 'lucide-react'
import { blankLine } from '../model'
import type { Draft, DraftLine, DraftOf, Ledger, Order, Stock } from '../model'
import { dashboard, draftDeliveryPricing, draftOrderPricing, draftOrderRate, draftPaymentCurrency, itemTotalWithDelivery, onHand, orderEditContext, orderPayment, pricedDraftLines, summarizeDelivery, withItemCharges } from '../ledger'
import { draftLineProfit, draftLineTotals, InputIssue, money, orderProfitAfterDelivery, readNumber, sum } from '../money'
import { allowsOfflineConfirmation, autosaveDraft, confirmDraft, discardDraft, saveDraft } from '../storage'
import { errorMessage, useOnline, useTracker } from '../session'
import { BackPageTitle, customerName, Field, IssueContext, kindLabels, orderNumber, QuantityField, shortDate } from '../components'
import { Missing } from './Records'
import { useKeyboardInset } from '../device'

function Section({ title, icon: Icon, children, matchesField }: {
  title: string; icon: LucideIcon; children: ReactNode; matchesField?: (field: string) => boolean
}) {
  const id = useId()
  const [expanded, setExpanded] = useState(true)
  const issue = useContext(IssueContext)
  const hasIssue = !!issue && !!matchesField?.(issue.field)
  useLayoutEffect(() => {
    if (hasIssue) setExpanded(true)
  }, [hasIssue])

  return <section className="panel form-section">
    <div className="section-head bare"><h2><Icon size={19} />{title}</h2>
      {matchesField && <button type="button" className="icon-button" aria-label={`${expanded ? 'Collapse' : 'Expand'} ${title}`}
          aria-expanded={expanded} aria-controls={id} onClick={() => setExpanded(!expanded)}>
          {expanded ? <ChevronUp size={18} /> : <ChevronDown size={18} />}
        </button>}
    </div>
    {matchesField ? <div id={id} className="section-fields" hidden={!expanded}>{children}</div> : children}
  </section>
}
type ProductValues = Pick<DraftLine, 'product' | 'variant' | 'description' | 'quantity' | 'buyThb'>
function BuyPriceField({ name = 'buyThb', value, onChange }: { name?: string; value: string; onChange: (value: string) => void }) {
  return <Field name={name} label="Buy price / unit" numeric="thb" unit="THB" placeholder="" value={value} onChange={onChange} />
}
function ProductFields({ values, change, prefix = '', includeQuantity = true }: {
  values: ProductValues; change: (patch: Partial<ProductValues>) => void; prefix?: string; includeQuantity?: boolean
}) {
  return <><div className="fields two"><Field name={prefix + 'product'} label="Product name" value={values.product} required onChange={product => change({ product })} />
    <Field name={prefix + 'variant'} label="Variant or color" value={values.variant} onChange={variant => change({ variant })} placeholder="Optional" /></div>
    <Field name={prefix + 'description'} label="Description" value={values.description.replace(/[\r\n]+/g, ' ')}
      onChange={description => change({ description })} placeholder="Optional" />
    {includeQuantity && <QuantityField name={prefix + 'quantity'} value={values.quantity} onChange={quantity => change({ quantity })} />}
    <BuyPriceField name={prefix + 'buyThb'} value={values.buyThb} onChange={buyThb => change({ buyThb })} /></>
}
function preview(line: DraftLine) {
  try { return draftLineTotals(line) } catch { return null }
}
function QuoteSubtotal({ label, totals }: { label: string; totals: ReturnType<typeof preview> }) {
  return <div className="subtotal"><span>{label}</span>
    <strong>{money(totals?.totalThb ?? null, 'THB')}{totals?.thbPartial && ' (partial)'} / {money(totals?.totalMmk ?? null, 'MMK')}</strong>
  </div>
}
function PopupItemSource({ name, value, options, selected, change }: {
  name: string; value: string; options: { item: Stock; available: number }[]; selected: Stock | undefined
  change: (stockId: string) => void
}) {
  const id = useId()
  const trigger = useRef<HTMLButtonElement>(null)
  const [expanded, setExpanded] = useState(false)

  function close() {
    setExpanded(false)
    trigger.current?.focus()
  }
  function choose(stockId: string) {
    if (stockId !== value) change(stockId)
    close()
  }

  return <div className="field" onKeyDown={event => {
    if (!expanded || event.key !== 'Escape') return
    event.preventDefault()
    event.stopPropagation()
    close()
  }}>
    <label id={id + '-label'} htmlFor={id}>Item source</label>
    <button ref={trigger} id={id} name={name} type="button" className="item-source-trigger"
      aria-labelledby={`${id}-label ${id}-value`} aria-expanded={expanded} aria-controls={id + '-options'}
      onClick={() => setExpanded(!expanded)}>
      <span id={id + '-value'}>{selected ? 'From stock' : value ? 'Stock item unavailable' : 'Buy for this order'}</span>
      {expanded ? <ChevronUp size={18} aria-hidden="true" /> : <ChevronDown size={18} aria-hidden="true" />}
    </button>
    <div id={id + '-options'} className="item-source-options" hidden={!expanded}>
      <button type="button" aria-pressed={!value} onClick={() => choose('')}>Buy for this order{!value && <Check size={18} aria-hidden="true" />}</button>
      <div className="item-source-group">From stock</div>
      {options.map(({ item, available }) => <button type="button" className="item-source-stock" key={item.id} aria-pressed={value === item.id} onClick={() => choose(item.id)}>
        <span><strong>{[item.product, item.variant].filter(Boolean).join(' · ')}</strong>
          <small>{shortDate(item.date)} · {available} available</small></span>
        <span className="item-source-price">
          <span><strong>{item.buyThb === null ? 'Pending' : money(item.buyThb, 'THB')}</strong><small>Buy price / unit</small></span>
          {value === item.id && <Check size={18} aria-hidden="true" />}
        </span>
      </button>)}
      {!options.length && <p className="item-source-group">No items available</p>}
    </div>
  </div>
}
function LineEditor({ line, index, stock, available, quantity, totals, profit, delivery, change }: {
  line: DraftLine; index: number; stock: Stock[]; available: (stockId: string) => number; quantity: number | null;
  totals: ReturnType<typeof preview>; profit: ReturnType<typeof draftLineProfit>;
  delivery: ReturnType<typeof draftDeliveryPricing>;
  change: (patch: Partial<DraftLine>) => void
}) {
  const prefix = line.id + '.'
  const selected = stock.find(item => item.id === line.stockId)
  const itemTitle = 'Item ' + (index + 1)
  const stockOptions = stock.map(item => ({ item, available: available(item.id) }))
    .filter(option => option.available > 0 || option.item.id === line.stockId)
  const stockLimit = selected ? available(selected.id) : undefined
  return <div className="section-fields">
    <PopupItemSource name={prefix + 'stockId'} value={line.stockId} options={stockOptions} selected={selected}
      change={stockId => change({ stockId })} />
    <QuantityField name={prefix + 'quantity'} value={line.quantity} onChange={quantity => change({ quantity })}
      max={stockLimit} itemLabel={'item ' + (index + 1)} />
    {selected ? <div className="stock-source">
      <Box size={18} aria-hidden="true" />
      <div className="stock-source-details"><b>{selected.product}</b>
        <small>{[selected.variant, selected.description].filter(Boolean).join(' · ')}</small></div>
      <div className="stock-source-price"><small>Buy price / unit</small>
        <strong>{selected.buyThb === null ? 'Pending' : money(selected.buyThb, 'THB')}</strong></div>
    </div> :
      <ProductFields prefix={prefix} values={line} change={change} includeQuantity={false} />}
    <div className="subheading"><h3>Customer price per unit</h3><p>Use THB or MMK. Clear the amount to switch currencies.</p></div>
    <div className="fields two"><Field name={prefix + 'itemThb'} label="Item price" numeric="thb" unit="THB" value={line.itemThb}
      disabled={!!line.itemMmk.trim() && !line.itemThb.trim()} onChange={itemThb => change({ itemThb })} />
      <Field name={prefix + 'itemMmk'} label="Item price" numeric="mmk" unit="MMK" value={line.itemMmk}
        disabled={!!line.itemThb.trim() && !line.itemMmk.trim()} onChange={itemMmk => change({ itemMmk })} /></div>
    <div className="fields item-charges">
      <Field name={prefix + 'deliveryThb'} label="Delivery" numeric="thb" unit="THB" value={line.deliveryThb ?? ''}
        tooltip="Total delivery for this item, across all units. Leave blank if pending, or enter 0 if free."
        validationMessage={delivery.issue?.message} onChange={deliveryThb => change({ deliveryThb, chargeDelivery: true })} />
      <Field name={prefix + 'roundUpMmk'} label="Round-up amount" numeric="mmk" unit="MMK" placeholder="Optional"
        value={line.roundUpMmk ?? ''} onChange={roundUpMmk => change({ roundUpMmk })}
        tooltip={totals?.totalMmk != null ? money(totals.totalMmk - Number(line.roundUpMmk || 0), 'MMK') + ' before round-up.' : 'Enter the amount to add to this item.'} />
    </div>
    <div className="line-totals">
      <QuoteSubtotal label="One unit" totals={preview({ ...line, quantity: '1', roundUpMmk: '' })} />
      <QuoteSubtotal label={quantity === null ? 'Total' : `Total · ${quantity} ${quantity === 1 ? 'unit' : 'units'}`} totals={totals} />
      <div className={'subtotal line-profit' + (profit.error || (profit.value ?? 0) < 0 ? ' line-profit-alert' : '')}>
        <span>Profit before delivery</span><strong>{profit.error ?? money(profit.value, 'THB')}</strong>
      </div>
    </div>
  </div>
}
function OrderFields({ draft: saved, book, original, update, error }: {
  draft: DraftOf<'order' | 'editOrder'>; book: Ledger; original?: Order; update: (draft: Draft) => void; error: string
}) {
  const listId = useId()
  const popupTitle = useId()
  const popup = useRef<HTMLDialogElement>(null)
  const deleteTitle = useId()
  const deleteDescription = useId()
  const deletePopup = useRef<HTMLDialogElement>(null)
  const addItemButton = useRef<HTMLButtonElement>(null)
  const issue = useContext(IssueContext)
  const [editingLine, setEditingLine] = useState<DraftLine | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<{ id: string; title: string } | null>(null)
  useLayoutEffect(() => {
    if (!issue) return
    const invalidLine = saved.lines.find(line => issue.field.startsWith(line.id + '.'))
    if (invalidLine) setEditingLine(invalidLine)
  }, [issue, saved.lines])

  useLayoutEffect(() => {
    const dialog = popup.current
    if (editingLine && dialog && !dialog.open) dialog.showModal()
    if (!editingLine && dialog?.open) dialog.close()
  }, [editingLine])

  useLayoutEffect(() => {
    const dialog = deletePopup.current
    if (deleteTarget && dialog && !dialog.open) dialog.showModal()
  }, [deleteTarget])

  const draft = withItemCharges(saved, original)
  const paymentCurrency = draftPaymentCurrency(draft, original)
  const units = onHand(book)
  const rate = draftOrderRate(draft)
  const lines = pricedDraftLines(draft)
  const editingIndex = editingLine ? lines.findIndex(line => line.id === editingLine.id) : -1
  const popupIndex = editingIndex === -1 ? lines.length : editingIndex
  const popupLine = editingLine && (lines[editingIndex] ?? { ...editingLine, rate: rate ?? editingLine.rate })
  const quantities = draft.lines.map(line => {
    try { return readNumber(line.quantity, 'quantity', line.id + '.quantity', true) } catch { return null }
  })
  function availableForLine(stockId: string, index: number) {
    return draft.lines.reduce((remaining, line, i) => i !== index && line.stockId === stockId
      ? Math.max(0, remaining - (quantities[i] ?? 0)) : remaining, units.get(stockId) ?? 0)
  }
  const deliveries = lines.map(draftDeliveryPricing)
  const totals = lines.map((line, index) => {
    const items = preview(line)
    return items && !deliveries[index].issue ? itemTotalWithDelivery(items, deliveries[index]) : null
  })
  const mmk = totals.flatMap(total => total?.totalMmk == null ? [] : [total.totalMmk])
  const thb = totals.flatMap(total => total?.totalThb == null || total.thbPartial ? [] : [total.totalThb])
  const stockById = new Map(book.stock.map(item => [item.id, item]))
  const profits = lines.map(line => draftLineProfit(line, stockById.get(line.stockId)))
  const delivery = summarizeDelivery(deliveries)
  const grossMmk = totals.length > 0 && mmk.length === totals.length ? sum(mmk) : null
  const grossThb = totals.length > 0 && thb.length === totals.length ? sum(thb) : null
  const pricing = draftOrderPricing(draft, grossMmk, grossThb)
  const orderProfit = lines.length ? orderProfitAfterDelivery(profits.map(profit => profit.value),
    delivery.pending ? null : delivery.costThb, delivery.chargedThb, pricing.changeThb) : null

  function changeLine(line: DraftLine, patch: Partial<DraftLine>) {
    if (editingIndex === -1) {
      update({ ...draft, lines: [...draft.lines, { ...line, ...patch }] })
    } else {
      update({ ...draft, lines: draft.lines.map(item => item.id === line.id ? { ...item, ...patch } : item) })
    }
  }

  function closeDelete() {
    deletePopup.current?.close()
    setDeleteTarget(null)
  }
  function deleteLine() {
    if (!deleteTarget) return
    closeDelete()
    update({ ...draft, lines: draft.lines.filter(line => line.id !== deleteTarget.id) })
    addItemButton.current?.focus()
  }

  return <><Section title="Customer" icon={UserRound} matchesField={field => field === 'customer' || field === 'date' || field === 'quotedRate'}>
    <Field name="customer" label="Customer name" required value={draft.customer} list={listId} onChange={customer => update({ ...draft, customer })} />
    <datalist id={listId}>{book.customers.map(person => <option key={person.id} value={person.name} />)}</datalist>
    <Field name="date" type="date" label="Order date" required value={draft.date} onChange={date => update({ ...draft, date })} />
    <Field name="quotedRate" label="Quoted exchange rate" numeric="rate" unit="MMK/THB" value={rate ?? ''}
      validationMessage={pricing.issue?.field === 'quotedRate' ? pricing.issue.message : undefined}
      onChange={quotedRate => update({ ...draft, quotedRate })} />
    </Section>
    {lines.map((line, index) => {
      const { product, variant } = stockById.get(line.stockId) ?? line
      const title = [product.trim() || `Item ${index + 1}`, variant.trim()].filter(Boolean).join(' · ')
      return <div className="panel order-item-row" key={line.id}>
        <div className="order-item-name"><Package size={18} aria-hidden="true" /><strong>{title}</strong></div>
        <div className="button-row order-item-actions">
          {(draft.kind !== 'editOrder' || lines.length > 1) && <button type="button" className="icon-button" aria-label={'Delete item ' + (index + 1)}
            aria-haspopup="dialog" onClick={() => setDeleteTarget({ id: line.id, title })}><Trash2 size={18} /></button>}
          <button type="button" className="icon-button" aria-label={'Edit ' + title} aria-haspopup="dialog"
            onClick={() => setEditingLine(draft.lines[index])}><Pencil size={18} /></button>
        </div>
      </div>
    })}
    <button ref={addItemButton} type="button" name="items" className="button add-line" aria-haspopup="dialog" onClick={() => setEditingLine(blankLine())}>
      <Plus size={18} />{lines.length ? 'Add another item' : 'Add item'}</button>
    <dialog ref={popup} className="order-item-dialog" aria-labelledby={popupTitle} onCancel={event => {
      event.preventDefault()
      setEditingLine(null)
    }}>
      {editingLine && popupLine && <>
        <div className="order-item-header"><h2 id={popupTitle}>Item {popupIndex + 1}</h2>
          <button type="button" className="icon-button" aria-label="Close item" autoFocus onClick={() => setEditingLine(null)}><X size={20} /></button>
        </div>
        <div className="order-item-content">
          <LineEditor key={popupLine.id} line={popupLine} index={popupIndex} stock={book.stock} available={stockId => availableForLine(stockId, popupIndex)}
            quantity={editingIndex === -1 ? 1 : quantities[editingIndex]} totals={totals[editingIndex] ?? null}
            profit={profits[editingIndex] ?? { value: null }} delivery={deliveries[editingIndex] ?? { deliveryThb: null }}
            change={patch => changeLine(editingLine, patch)} />
        </div>
        <div className="order-item-footer">
          {error && <p className="form-error" role="alert">{error}</p>}
          <button type="button" className="button primary" data-next-control onClick={() => setEditingLine(null)}><Check size={18} />Done</button>
        </div>
      </>}
    </dialog>
    <dialog ref={deletePopup} className="confirm-dialog" aria-labelledby={deleteTitle} aria-describedby={deleteDescription} onCancel={event => {
      event.preventDefault()
      closeDelete()
    }}>
      <div className="confirm-box">
        <strong id={deleteTitle}>Delete {deleteTarget?.title ?? 'this item'}?</strong>
        <p id={deleteDescription}>This removes the item from the order draft.</p>
        <div className="button-row">
          <button type="button" className="button secondary" autoFocus onClick={closeDelete}>Cancel</button>
          <button type="button" className="button danger" onClick={deleteLine}>Delete item</button>
        </div>
      </div>
    </dialog>
    <Section title="Payment" icon={Wallet} matchesField={field => field === 'left' || field === 'discountMmk'}>
      <Field name="discountMmk" label="Discount" numeric="mmk" unit="MMK" placeholder="Optional" value={draft.discountMmk ?? ''}
        validationMessage={pricing.issue?.field === 'discountMmk' ? pricing.issue.message : undefined} onChange={discountMmk => update({ ...draft, discountMmk })} />
      <QuoteSubtotal label="Order total" totals={{ totalThb: pricing.totalThb, totalMmk: pricing.totalMmk, thbPartial: false }} />
      <fieldset className="choice-group"><legend>Customer payment</legend><div className="choices">
        {([['unpaid', 'Unpaid'], ['partial', 'Partly paid'], ['paid', 'Fully paid']] as const).map(([value, label]) =>
          <label key={value}><input type="radio" name="payment" value={value} checked={draft.payment === value}
            onChange={() => update({ ...draft, payment: value })} /><span>{label}</span></label>)}</div></fieldset>
      <fieldset className="choice-group"><legend>Receipt currency</legend><div className="choices">
        {(['MMK', 'THB'] as const).map(receiptCurrency => <label key={receiptCurrency}>
          <input type="radio" name="receiptCurrency" value={receiptCurrency} checked={(draft.receiptCurrency ?? 'MMK') === receiptCurrency}
            onChange={() => update({ ...draft, receiptCurrency, collectInReceiptCurrency: true,
              left: receiptCurrency === paymentCurrency ? draft.left : '' })} /><span>{receiptCurrency}</span>
        </label>)}
      </div></fieldset>
      {draft.receiptCurrency === 'THB' && paymentCurrency === 'MMK' ? <div>
        <p className="section-help">This order currently uses MMK for payments.</p>
        <button type="button" className="button secondary" onClick={() => update({ ...draft, collectInReceiptCurrency: true, left: '' })}>
          Record payments in THB
        </button>
      </div> : <p className="hint">Customer payments are recorded in this currency.</p>}
      {draft.payment === 'partial' && <Field name="left" label="Left to get" numeric={paymentCurrency === 'THB' ? 'thb' : 'mmk'}
        unit={paymentCurrency} required value={draft.left} onChange={left => update({ ...draft, left })} />}
    </Section>
    <div className={'subtotal line-profit' + (orderProfit !== null && orderProfit < 0 ? ' line-profit-alert' : '')}>
      <span>Order profit</span><strong>{money(orderProfit, 'THB')}</strong>
    </div>
  </>
}

function Fields({ draft, book, update, error }: { draft: Draft; book: Ledger; update: (draft: Draft) => void; error: string }) {
  switch (draft.kind) {
    case 'order': return <OrderFields draft={draft} book={book} update={update} error={error} />
    case 'editOrder': {
      const order = book.orders.find(item => item.id === draft.orderId)
      if (!order) return <Missing />
      return <OrderFields draft={draft} book={orderEditContext(book, order).available} original={order} update={update} error={error} />
    }
    case 'stock':
    case 'editStock': return <Section title="Stock purchase" icon={Box}>
      <Field name="date" label="Purchase date" type="date" required value={draft.date} onChange={date => update({ ...draft, date })} />
      <ProductFields values={draft} change={patch => update({ ...draft, ...patch })} /></Section>
    case 'costs': {
      const stock = book.stock.find(item => item.id === draft.stockId)
      return <Section title={stock?.product ?? 'Stock item'} icon={Box}>
        {stock?.variant && <p className="muted">{stock.variant}</p>}
        <BuyPriceField value={draft.buyThb} onChange={buyThb => update({ ...draft, buyThb })} /></Section>
    }
    case 'expense':
    case 'editExpense': return <Section title="Expense details" icon={ReceiptText}>
      <Field name="description" label="Description" required value={draft.description} onChange={description => update({ ...draft, description })} />
      <div className="fields two"><Field name="amount" label="Amount paid" numeric="thb" unit="THB" required value={draft.amount} onChange={amount => update({ ...draft, amount })} />
        <Field name="date" label="Expense date" type="date" required value={draft.date} onChange={date => update({ ...draft, date })} /></div></Section>
    case 'balance': {
      const order = book.orders.find(item => item.id === draft.orderId)
      if (!order) return <Missing />
      const payment = orderPayment(order)
      return <Section title={customerName(book, order)} icon={CircleDollarSign}>
        <div className="subtotal"><span>Order {orderNumber(order)}</span><strong>{money(payment.total, payment.currency)}</strong></div>
        {(payment.left !== draft.previousLeft || payment.currency !== (draft.paymentCurrency ?? 'MMK')) &&
          <button type="button" className="button secondary" onClick={() =>
            update({ ...draft, left: String(payment.left), previousLeft: payment.left, paymentCurrency: payment.currency })}>Refresh starting balance</button>}
        <Field name="left" label="Left to get" numeric={payment.currency === 'THB' ? 'thb' : 'mmk'} unit={payment.currency}
          required value={draft.left} onChange={left => update({ ...draft, left })} />
        <button type="button" className="button secondary" onClick={() => update({ ...draft, left: '0' })}><Check size={17} />Mark fully paid</button></Section>
    }
    case 'exchange':
    case 'editExchange': {
      const exchange = draft.kind === 'editExchange' ? book.exchanges.find(item => item.id === draft.exchangeId) : undefined
      if (draft.kind === 'editExchange' && !exchange) return <Missing />
      const available = dashboard(book).finalMmk
      return <Section title="Exchange details" icon={ArrowLeftRight}>
        <div className="subtotal"><span>{exchange ? 'Maximum MMK for this exchange' : 'Available to exchange'}</span>
          <strong>{money(available + (exchange?.mmk ?? 0), 'MMK')}</strong></div>
        {draft.kind === 'editExchange' ? <Field name="exchanged" label="MMK exchanged" numeric="mmk" unit="MMK" required value={draft.exchanged}
          onChange={exchanged => update({ ...draft, exchanged })} /> : <>
          {draft.openingMmk !== available && <button type="button" className="button secondary"
            onClick={() => update({ ...draft, openingMmk: available, remaining: '' })}>Refresh starting balance</button>}
          <Field name="remaining" label="MMK remaining after exchange" numeric="mmk" unit="MMK" required value={draft.remaining}
            onChange={remaining => update({ ...draft, remaining })} hint="Enter 0 if you exchanged the entire balance." />
        </>}
        <Field name="received" label="Actual THB received" numeric="thb" unit="THB" required value={draft.received} onChange={received => update({ ...draft, received })} />
        <Field name="date" label="Exchange date" type="date" required value={draft.date} onChange={date => update({ ...draft, date })} /></Section>
    }
  }
}

function Editor({ seed, book }: { seed: Draft; book: Ledger }) {
  useKeyboardInset()
  const { refresh } = useTracker()
  const online = useOnline()
  const navigate = useNavigate()
  const location = useLocation()
  const [draft, setDraft] = useState(seed)
  const [issue, setIssue] = useState<InputIssue | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [savedRevision, setSavedRevision] = useState(seed.revision)
  const [discarding, setDiscarding] = useState(false)
  const form = useRef<HTMLFormElement>(null)
  const current = useRef(seed)
  const saved = useRef(seed.revision)
  const latestWrite = useRef(Promise.resolve())
  const lock = useRef(false)
  const canConfirm = online || allowsOfflineConfirmation(draft.kind)
  const returnTo = draft.kind === 'editStock' ? '/stock/' + draft.stockId :
    draft.kind === 'editExchange' ? '/exchanges' : draft.kind === 'editExpense' ? '/expenses' : undefined

  function update(value: Draft) {
    const previous = current.current.revision
    const next = { ...value, revision: previous + 1, updatedAt: new Date().toISOString() }
    current.current = next
    setDraft(next)
    setError('')
    setIssue(null)
    latestWrite.current = autosaveDraft(next, previous).then(() => { saved.current = next.revision; setSavedRevision(next.revision) })
      .catch(e => setError('Draft could not be saved. ' + errorMessage(e)))
  }
  async function finish(action: 'confirm' | 'keep' | 'discard') {
    if (lock.current) return
    lock.current = true
    setBusy(true)
    setError('')
    setIssue(null)
    try {
      await latestWrite.current
      const value = current.current
      if (saved.current !== value.revision) {
        await saveDraft(value, saved.current)
        saved.current = value.revision
        setSavedRevision(value.revision)
      }
      if (action === 'discard') await discardDraft(value.id, value.revision)
      const confirmed = action === 'confirm' ? await confirmDraft(value.id, value.revision) : undefined
      await refresh()
      if (returnTo && location.state?.from === returnTo) navigate(-1)
      else navigate(returnTo ?? '/', { replace: true, state: confirmed?.orderId ? { receiptOrderId: confirmed.orderId } : null })
    } catch (e) {
      if (e instanceof InputIssue) {
        setIssue(e)
        void refresh().catch(storageError => setError(errorMessage(storageError)))
        requestAnimationFrame(() => {
          const field = form.current?.elements.namedItem(e.field)
          if (field instanceof HTMLElement) { field.focus(); field.scrollIntoView({ block: 'center' }) }
        })
      }
      setError(errorMessage(e))
    } finally { lock.current = false; setBusy(false) }
  }
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!event.currentTarget.querySelector('dialog[open]')) void finish(canConfirm ? 'confirm' : 'keep')
  }
  function nextField(event: KeyboardEvent<HTMLFormElement>) {
    const input = event.target
    if (event.key !== 'Enter' || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229 ||
      !(input instanceof HTMLInputElement) || input.type !== 'text') return
    event.preventDefault()
    const scope = input.closest('dialog') ?? event.currentTarget
    const controls = Array.from(scope.querySelectorAll<HTMLElement>('input:not([type=radio]), input[type=radio]:checked, button[type=submit], [data-next-control]'))
      .filter(control => !control.matches(':disabled') && !control.closest('[hidden], dialog:not([open])'))
    controls[controls.indexOf(input) + 1]?.focus()
  }
  const saveStatus = savedRevision === draft.revision ? 'Draft saved on this device' : error ? 'Draft has unsaved changes' : 'Saving draft…'
  const back = draft.kind === 'editOrder' ? '/orders/' + draft.orderId : returnTo ?? '/'
  return <div className="entry-page">
    <BackPageTitle to={back} title={draft.kind === 'order' ? 'New Order' : kindLabels[draft.kind]} detail={saveStatus} />
    {!online && <div className="notice"><CloudOff size={18} />{canConfirm ? 'Offline. New records are saved on this device.' : 'Offline. You can finish this draft and confirm after reconnecting.'}</div>}
    <IssueContext.Provider value={issue}><form ref={form} onSubmit={submit} onKeyDown={nextField} noValidate><fieldset className="form-body" disabled={busy}>
      <Fields draft={draft} book={book} update={update} error={error} />
      {error && <div className="form-error" role="alert">{error}</div>}
      {discarding ? <div className="confirm-box"><strong>Discard this draft?</strong><div className="button-row">
        <button type="button" className="button secondary" onClick={() => setDiscarding(false)}>Keep draft</button>
        <button type="button" className="button danger" onClick={() => void finish('discard')}>Discard draft</button></div></div> :
        <div className="form-footer"><button type="button" className="quiet-button" onClick={() => setDiscarding(true)}>Discard draft</button>
          <div className="button-row">
            {!online && canConfirm && <button type="button" className="button secondary" onClick={() => void finish('keep')}>Save draft</button>}
            <button className="button primary" type="submit">{canConfirm ? <Check size={18} /> : <ClipboardList size={18} />}
              {busy ? 'Saving…' : canConfirm ? draft.kind === 'order' ? 'Confirm order' : 'Save changes' : 'Save draft'}</button>
          </div></div>}
    </fieldset></form></IssueContext.Provider></div>
}
export function Entry() {
  const { data } = useTracker()
  const { id } = useParams()
  const draft = data.drafts.find(d => d.id === id)
  return draft ? <Editor key={draft.id} seed={draft} book={data.ledger} /> : <Missing />
}
