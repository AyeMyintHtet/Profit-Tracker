import { useContext, useId, useLayoutEffect, useRef, useState } from 'react'
import type { FormEvent, KeyboardEvent, ReactNode } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { ArrowLeftRight, Box, Check, ChevronDown, ChevronUp, CircleDollarSign, ClipboardList, CloudOff, FilePenLine, Package, Plus, ReceiptText, Trash2, UserRound, Wallet } from 'lucide-react'
import type { LucideIcon } from 'lucide-react'
import { blankLine } from '../model'
import type { Draft, DraftLine, DraftOf, Ledger, Order, Stock } from '../model'
import { dashboard, draftDeliveryPricing, draftOrderPricing, draftOrderRate, itemTotalWithDelivery, onHand, orderEditContext, orderMmk, pricedDraftLines, summarizeDelivery, withItemCharges } from '../ledger'
import { draftLineProfit, draftLineTotals, InputIssue, money, orderProfitAfterDelivery, readNumber, sum } from '../money'
import { confirmDraft, discardDraft, saveDraft } from '../storage'
import { errorMessage, useOnline, useTracker } from '../session'
import { Back, customerName, Field, IssueContext, kindLabels, orderNumber, PageTitle, QuantityField } from '../components'
import { Missing } from './Records'
import { useKeyboardInset } from '../device'

function Section({ title, collapsedTitle = title, icon: Icon, children, action, matchesField }: {
  title: string; collapsedTitle?: string; icon: LucideIcon; children: ReactNode; action?: ReactNode; matchesField?: (field: string) => boolean
}) {
  const id = useId()
  const [expanded, setExpanded] = useState(true)
  const heading = expanded ? title : collapsedTitle
  const issue = useContext(IssueContext)
  const hasIssue = !!issue && !!matchesField?.(issue.field)
  useLayoutEffect(() => {
    if (hasIssue) setExpanded(true)
  }, [hasIssue])

  return <section className="panel form-section">
    <div className="section-head bare"><h2><Icon size={19} />{heading}</h2>
      {matchesField ? <div className="button-row">{action}
        <button type="button" className="icon-button" aria-label={`${expanded ? 'Collapse' : 'Expand'} ${heading}`}
          aria-expanded={expanded} aria-controls={id} onClick={() => setExpanded(!expanded)}>
          {expanded ? <ChevronUp size={18} /> : <ChevronDown size={18} />}
        </button></div> : action}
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
    <Field name={prefix + 'description'} label="Description" value={values.description} onChange={description => change({ description })} multiline placeholder="Optional" />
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
function LineEditor({ line, index, stock, available, quantity, totals, profit, delivery, change, remove }: {
  line: DraftLine; index: number; stock: Stock[]; available: (stockId: string) => number; quantity: number | null;
  totals: ReturnType<typeof preview>; profit: ReturnType<typeof draftLineProfit>;
  delivery: ReturnType<typeof draftDeliveryPricing>;
  change: (patch: Partial<DraftLine>) => void; remove?: () => void
}) {
  const id = useId()
  const prefix = line.id + '.'
  const selected = stock.find(item => item.id === line.stockId)
  const itemTitle = 'Item ' + (index + 1)
  const { product, variant } = selected ?? line
  const collapsedTitle = [product.trim() || itemTitle, variant.trim()].filter(Boolean).join(' · ')
  const stockOptions = stock.map(item => ({ item, available: available(item.id) }))
    .filter(option => option.available > 0 || option.item.id === line.stockId)
  const stockLimit = selected ? available(selected.id) : undefined
  return <Section title={itemTitle} collapsedTitle={collapsedTitle} icon={Package} matchesField={field => field.startsWith(prefix)}
    action={remove && <button type="button" className="icon-button" aria-label={'Remove item ' + (index + 1)} onClick={remove}><Trash2 size={18} /></button>}>
    <div className="field"><label htmlFor={id}>Item source</label><select id={id} name={prefix + 'stockId'} value={line.stockId}
      onChange={e => change({ stockId: e.target.value })}><option value="">Buy for this order</option>
      <optgroup label="From stock">{stockOptions.map(({ item, available }) =>
        <option value={item.id} key={item.id}>{[item.product, item.variant, item.date].filter(Boolean).join(' · ')} ({available} available)</option>)}</optgroup>
    </select></div>
    <QuantityField name={prefix + 'quantity'} value={line.quantity} onChange={quantity => change({ quantity })}
      max={stockLimit} itemLabel={'item ' + (index + 1)} />
    {selected ? <div className="stock-source"><Box size={18} /><div><b>{selected.product}</b>
      <small>{[selected.variant, selected.description].filter(Boolean).join(' · ')}</small></div></div> :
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
  </Section>
}
function OrderFields({ draft: saved, book, original, update }: {
  draft: DraftOf<'order' | 'editOrder'>; book: Ledger; original?: Order; update: (draft: Draft) => void
}) {
  const listId = useId()
  const draft = withItemCharges(saved, original)
  const units = onHand(book)
  const rate = draftOrderRate(draft)
  const lines = pricedDraftLines(draft)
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
  const grossMmk = mmk.length === totals.length ? sum(mmk) : null
  const grossThb = thb.length === totals.length ? sum(thb) : null
  const pricing = draftOrderPricing(draft, grossMmk, grossThb)
  const orderProfit = orderProfitAfterDelivery(profits.map(profit => profit.value), delivery.pending ? null : delivery.costThb, delivery.chargedThb, pricing.changeThb)
  return <><Section title="Customer" icon={UserRound} matchesField={field => field === 'customer' || field === 'date' || field === 'quotedRate'}>
    <Field name="customer" label="Customer name" required value={draft.customer} list={listId} onChange={customer => update({ ...draft, customer })} />
    <datalist id={listId}>{book.customers.map(person => <option key={person.id} value={person.name} />)}</datalist>
    <Field name="date" type="date" label="Order date" required value={draft.date} onChange={date => update({ ...draft, date })} />
    <Field name="quotedRate" label="Quoted exchange rate" numeric="rate" unit="MMK/THB" value={rate ?? ''}
      validationMessage={pricing.issue?.field === 'quotedRate' ? pricing.issue.message : undefined}
      onChange={quotedRate => update({ ...draft, quotedRate })} />
    </Section>
    {lines.map((line, index) => <LineEditor key={line.id} line={line} index={index} stock={book.stock}
      available={stockId => availableForLine(stockId, index)} quantity={quantities[index]} totals={totals[index]} profit={profits[index]} delivery={deliveries[index]}
      change={patch => update({ ...draft, lines: draft.lines.map(item => item.id === line.id ? { ...item, ...patch } : item) })}
      remove={draft.lines.length === 1 ? undefined : () => update({ ...draft, lines: draft.lines.filter(item => item.id !== line.id) })} />)}
    <button type="button" className="button add-line" onClick={() => update({ ...draft, lines: [...draft.lines, blankLine()] })}><Plus size={18} />Add another item</button>
    <Section title="Payment" icon={Wallet} matchesField={field => field === 'left' || field === 'discountMmk'}>
      <Field name="discountMmk" label="Discount" numeric="mmk" unit="MMK" placeholder="Optional" value={draft.discountMmk ?? ''}
        validationMessage={pricing.issue?.field === 'discountMmk' ? pricing.issue.message : undefined} onChange={discountMmk => update({ ...draft, discountMmk })} />
      <QuoteSubtotal label="Order total" totals={{ totalThb: pricing.totalThb, totalMmk: pricing.totalMmk, thbPartial: false }} />
      <fieldset className="choice-group"><legend>Customer payment</legend><div className="choices">
        {([['unpaid', 'Unpaid'], ['partial', 'Partly paid'], ['paid', 'Fully paid']] as const).map(([value, label]) =>
          <label key={value}><input type="radio" name="payment" value={value} checked={draft.payment === value}
            onChange={() => update({ ...draft, payment: value })} /><span>{label}</span></label>)}</div></fieldset>
      {draft.payment === 'partial' && <Field name="left" label="Left to get" numeric="mmk" unit="MMK" required value={draft.left}
        onChange={left => update({ ...draft, left })} />}
    </Section>
    <div className={'subtotal line-profit' + (orderProfit !== null && orderProfit < 0 ? ' line-profit-alert' : '')}>
      <span>Order profit</span><strong>{money(orderProfit, 'THB')}</strong>
    </div>
  </>
}

function Fields({ draft, book, update }: { draft: Draft; book: Ledger; update: (draft: Draft) => void }) {
  switch (draft.kind) {
    case 'order': return <OrderFields draft={draft} book={book} update={update} />
    case 'editOrder': {
      const order = book.orders.find(item => item.id === draft.orderId)
      if (!order) return <Missing />
      return <OrderFields draft={draft} book={orderEditContext(book, order).available} original={order} update={update} />
    }
    case 'stock': return <Section title="Stock purchase" icon={Box}>
      <Field name="date" label="Purchase date" type="date" required value={draft.date} onChange={date => update({ ...draft, date })} />
      <ProductFields values={draft} change={patch => update({ ...draft, ...patch })} /></Section>
    case 'costs': {
      const stock = book.stock.find(item => item.id === draft.stockId)
      return <Section title={stock?.product ?? 'Stock item'} icon={Box}>
        {stock?.variant && <p className="muted">{stock.variant}</p>}
        <BuyPriceField value={draft.buyThb} onChange={buyThb => update({ ...draft, buyThb })} /></Section>
    }
    case 'expense': return <Section title="Expense details" icon={ReceiptText}>
      <Field name="description" label="Description" required value={draft.description} onChange={description => update({ ...draft, description })} />
      <div className="fields two"><Field name="amount" label="Amount paid" numeric="thb" unit="THB" required value={draft.amount} onChange={amount => update({ ...draft, amount })} />
        <Field name="date" label="Expense date" type="date" required value={draft.date} onChange={date => update({ ...draft, date })} /></div></Section>
    case 'balance': {
      const order = book.orders.find(item => item.id === draft.orderId)
      if (!order) return <Missing />
      return <Section title={customerName(book, order)} icon={CircleDollarSign}>
        <div className="subtotal"><span>Order {orderNumber(order)}</span><strong>{money(orderMmk(order), 'MMK')}</strong></div>
        {order.leftMmk !== draft.previousLeft && <button type="button" className="button secondary" onClick={() =>
          update({ ...draft, left: String(order.leftMmk), previousLeft: order.leftMmk })}>Refresh starting balance</button>}
        <Field name="left" label="Left to get" numeric="mmk" unit="MMK" required value={draft.left} onChange={left => update({ ...draft, left })} />
        <button type="button" className="button secondary" onClick={() => update({ ...draft, left: '0' })}><Check size={17} />Mark fully paid</button></Section>
    }
    case 'exchange': {
      const available = dashboard(book).finalMmk
      return <Section title="Exchange details" icon={ArrowLeftRight}>
        <div className="subtotal"><span>Available to exchange</span><strong>{money(available, 'MMK')}</strong></div>
        {draft.openingMmk !== available && <button type="button" className="button secondary"
          onClick={() => update({ ...draft, openingMmk: available, remaining: '' })}>Refresh starting balance</button>}
        <Field name="remaining" label="MMK remaining after exchange" numeric="mmk" unit="MMK" required value={draft.remaining}
          onChange={remaining => update({ ...draft, remaining })} hint="Enter 0 if you exchanged the entire balance." />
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

  function update(value: Draft) {
    const previous = current.current.revision
    const next = { ...value, revision: previous + 1, updatedAt: new Date().toISOString() }
    current.current = next
    setDraft(next)
    setError('')
    setIssue(null)
    latestWrite.current = saveDraft(next, previous).then(() => { saved.current = next.revision; setSavedRevision(next.revision) })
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
      navigate('/', { replace: true, state: confirmed?.orderId ? { receiptOrderId: confirmed.orderId } : null })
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
  function submit(event: FormEvent) { event.preventDefault(); void finish(online ? 'confirm' : 'keep') }
  function nextField(event: KeyboardEvent<HTMLFormElement>) {
    const input = event.target
    if (event.key !== 'Enter' || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229 ||
      !(input instanceof HTMLInputElement) || input.type !== 'text') return
    event.preventDefault()
    const controls = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('input:not([type=radio]), select, textarea, input[type=radio]:checked, button[type=submit]'))
      .filter(control => !control.matches(':disabled') && !control.closest('[hidden]'))
    controls[controls.indexOf(input) + 1]?.focus()
  }
  const saveStatus = savedRevision === draft.revision ? 'Draft saved on this device' : error ? 'Draft has unsaved changes' : 'Saving draft…'
  return <div className="entry-page"><Back to={draft.kind === 'editOrder' ? '/orders/' + draft.orderId : '/'}>Back</Back><PageTitle title={kindLabels[draft.kind]} detail={<><FilePenLine size={15} />{saveStatus}</>} />
    {!online && <div className="notice"><CloudOff size={18} />Offline. You can finish this draft and confirm after reconnecting.</div>}
    <IssueContext.Provider value={issue}><form ref={form} onSubmit={submit} onKeyDown={nextField} noValidate><fieldset className="form-body" disabled={busy}>
      <Fields draft={draft} book={book} update={update} />
      {error && <div className="form-error" role="alert">{error}</div>}
      {discarding ? <div className="confirm-box"><strong>Discard this draft?</strong><div className="button-row">
        <button type="button" className="button secondary" onClick={() => setDiscarding(false)}>Keep draft</button>
        <button type="button" className="button danger" onClick={() => void finish('discard')}>Discard draft</button></div></div> :
        <div className="form-footer"><button type="button" className="quiet-button" onClick={() => setDiscarding(true)}>Discard draft</button>
          <button className="button primary" type="submit">{online ? <Check size={18} /> : <ClipboardList size={18} />}
            {busy ? 'Saving…' : online ? draft.kind === 'order' ? 'Confirm order' : 'Save changes' : 'Save draft'}</button></div>}
    </fieldset></form></IssueContext.Provider></div>
}
export function Entry() {
  const { data } = useTracker()
  const { id } = useParams()
  const draft = data.drafts.find(d => d.id === id)
  return draft ? <Editor key={draft.id} seed={draft} book={data.ledger} /> : <Missing />
}
