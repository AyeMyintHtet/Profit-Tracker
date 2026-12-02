import { createContext, useContext, useEffect, useId, useRef, useState } from 'react'
import type { InputHTMLAttributes, ReactNode } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { CheckCheck, ChevronLeft, FilePenLine, Info, Minus, Plus } from 'lucide-react'
import type { LucideIcon } from 'lucide-react'
import { isShortOrderId } from './model'
import type { Draft, DraftKind, Ledger, Order } from './model'
import { errorMessage, useTracker } from './session'
import { InputIssue, money, numberInputError, readNumber } from './money'
import type { NumberKind } from './money'
import { orderPayment } from './ledger'

export const kindLabels: Record<DraftKind, string> = {
  order: 'New order', editOrder: 'Edit order', stock: 'Add stock', editStock: 'Edit stock', balance: 'Update balance', costs: 'Edit stock costs',
  expense: 'Add expense', editExpense: 'Edit expense', exchange: 'Record exchange', editExchange: 'Edit exchange',
}
export function shortDate(date: string) {
  return new Date(date + 'T12:00:00').toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' })
}
export function orderNumber(order: Order) { return '#' + (isShortOrderId(order.id) ? order.id : String(order.number).padStart(4, '0')) }
export function customerName(book: Ledger, order: Order) {
  return book.customers.find(person => person.id === order.customerId)?.name ?? 'Customer'
}
export function Create({ kind, target, children, secondary, icon: Icon = Plus, iconOnly = false }: {
  kind: DraftKind; target?: string; children?: ReactNode; secondary?: boolean; icon?: LucideIcon; iconOnly?: boolean
}) {
  const { start } = useTracker()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const lock = useRef(false)
  async function open() {
    if (lock.current) return
    lock.current = true
    setBusy(true)
    try { await start(kind, target) }
    catch (e) { setError(errorMessage(e)) }
    finally { lock.current = false; setBusy(false) }
  }
  return <><button type="button" className={iconOnly ? 'icon-button' : 'button ' + (secondary ? 'secondary' : 'primary')}
    aria-label={iconOnly ? kindLabels[kind] : undefined} onClick={() => void open()} disabled={busy}>
    <Icon size={18} aria-hidden="true" />{!iconOnly && (children ?? kindLabels[kind])}</button>
    {error && <span role="alert" className="field-error">{error}</span>}</>
}
export function BackPageTitle({ to, title, detail, action }: { to: string; title: string; detail?: ReactNode; action?: ReactNode }) {
  const navigate = useNavigate()
  return <>
    <div className="back-bar">
      <button type="button" className="back" onClick={() => {
        if (window.history.state?.idx > 0) void navigate(-1)
        else void navigate(to, { replace: true })
      }}><ChevronLeft size={18} aria-hidden="true" />Back</button>
      <h1>{title}</h1>
    </div>
    {(detail || action) && <div className="back-page-meta">
      {detail && <div className="page-detail">{detail}</div>}
      {action && <div className="back-page-actions">{action}</div>}
    </div>}
  </>
}
export function PageTitle({ title, detail, action }: { title: string; detail?: ReactNode; action?: ReactNode }) {
  return <div className="page-title"><div><h1>{title}</h1>{detail && <div className="page-detail">{detail}</div>}</div>{action}</div>
}
export function Empty({ icon: Icon, title, children }: { icon: LucideIcon; title: string; children?: ReactNode }) {
  return <div className="empty"><div className="empty-icon"><Icon size={26} strokeWidth={1.5} /></div>
    <h3>{title}</h3>{children && <div className="empty-action">{children}</div>}</div>
}
export function Payment({ left, currency }: { left: number; currency: 'MMK' | 'THB' }) {
  return left > 0 ? <span className="payment due">Left to get · {money(left, currency)}</span>
    : <span className="payment paid"><CheckCheck size={16} />Fully paid</span>
}
export function OrderRow({ order, book }: { order: Order; book: Ledger }) {
  const customer = customerName(book, order)
  const { left, total, currency } = orderPayment(order)
  const incompleteThb = order.lines.some(line => line.totalThb === null || line.thbPartial)
  return <Link className={'order-row' + (left ? ' outstanding' : '')} to={'/orders/' + order.id}>
    <span className="row-title"><strong>{customer}</strong><small>{orderNumber(order)} · {shortDate(order.date)}</small>
      {incompleteThb && <span className="order-thb-status">Partial THB</span>}</span>
    <span className="order-amount"><b>{money(total, currency)}</b><Payment left={left} currency={currency} /></span>
  </Link>
}
export function DraftList({ drafts }: { drafts: Draft[] }) {
  if (!drafts.length) return null
  return <section className="panel drafts"><div className="section-head"><h2><FilePenLine size={19} />Saved drafts</h2>
    <span className="count">{drafts.length}</span></div>
    {drafts.map(d => <Link className="list-row" key={d.id} to={'/draft/' + d.id}>
      <span className="row-title"><strong>{kindLabels[d.kind]}</strong>
        <small>{((d.kind === 'order' || d.kind === 'editOrder') && d.customer) || ((d.kind === 'stock' || d.kind === 'editStock') && d.product) ||
          ((d.kind === 'expense' || d.kind === 'editExpense') && d.description) || new Date(d.updatedAt).toLocaleDateString()}</small></span>
      <span className="text-action">Resume</span></Link>)}
  </section>
}

export const IssueContext = createContext<InputIssue | null>(null)

function FieldHelp({ id, label, text }: { id: string; label: string; text: string }) {
  const container = useRef<HTMLSpanElement>(null)
  const [state, setState] = useState<'closed' | 'preview' | 'pinned'>('closed')
  const open = state !== 'closed'
  useEffect(() => {
    if (!open) return
    const dismissOutside = (event: PointerEvent) => {
      if (event.target instanceof Node && !container.current?.contains(event.target)) setState('closed')
    }
    const dismissOnEscape = (event: KeyboardEvent) => { if (event.key === 'Escape') setState('closed') }
    document.addEventListener('pointerdown', dismissOutside)
    document.addEventListener('keydown', dismissOnEscape)
    return () => {
      document.removeEventListener('pointerdown', dismissOutside)
      document.removeEventListener('keydown', dismissOnEscape)
    }
  }, [open])

  function preview() { setState(current => current === 'pinned' ? current : 'preview') }
  return <span ref={container} className="field-help" onBlur={() => setState('closed')}
    onPointerEnter={event => { if (event.pointerType === 'mouse') preview() }}
    onPointerLeave={event => {
      if (event.pointerType === 'mouse' && !event.currentTarget.querySelector(':focus-visible')) {
        setState(current => current === 'pinned' ? current : 'closed')
      }
    }}>
    <button className="help-button" type="button" aria-label={'Help for ' + label} aria-describedby={id}
      aria-expanded={open} aria-controls={id} onFocus={preview}
      onClick={() => setState(current => current === 'pinned' ? 'closed' : 'pinned')}>
      <Info size={16} aria-hidden="true" />
    </button>
    <span id={id} role="tooltip" className="field-tooltip" hidden={!open}>{text}</span>
  </span>
}

type FieldProps = {
  name: string; label: string; value: string; onChange: (value: string) => void; unit?: string;
  numeric?: NumberKind; hint?: string; tooltip?: string; required?: boolean; disabled?: boolean; type?: InputHTMLAttributes<HTMLInputElement>['type'];
  placeholder?: string; list?: string; autoComplete?: string; actions?: ReactNode; headingAction?: ReactNode; validationMessage?: string
}
export function Field({ name, label, value, onChange, unit, numeric, hint, tooltip, required, disabled, type = 'text',
  placeholder, list, autoComplete = 'off', actions, headingAction, validationMessage }: FieldProps) {
  const id = useId()
  const [localError, setLocalError] = useState<{ value: string; message: string } | null>(null)
  const issue = useContext(IssueContext)
  const error = issue?.field === name ? issue.message : (localError?.value === value ? localError.message : validationMessage)
  const inputMode = numeric ? numeric === 'thb' || numeric === 'rate' ? 'decimal' : 'numeric' : undefined
  function blur() {
    try {
      if (numeric) readNumber(value, numeric, name, required)
      else if (required && !value.trim()) throw new Error('Enter a value.')
      setLocalError(null)
    } catch (e) { setLocalError({ value, message: errorMessage(e) }) }
  }
  const props = {
    id, name, value, placeholder, autoComplete, disabled, 'aria-required': required, 'aria-invalid': !!error,
    'aria-describedby': error || hint ? id + '-info' : tooltip ? id + '-help' : undefined, onBlur: blur,
    onChange: (e: React.ChangeEvent<HTMLInputElement>) => {
      const next = e.target.value
      const formatError = numeric && numberInputError(next, numeric)
      // Let users erase invalid characters from a draft saved before input validation.
      const deleting = e.nativeEvent instanceof InputEvent && e.nativeEvent.inputType.startsWith('delete')
      if (formatError && !deleting) {
        setLocalError({ value, message: formatError })
        return
      }
      setLocalError(null)
      onChange(next)
    },
  }
  const fieldLabel = <label htmlFor={id}>{label}{unit && <span className="sr-only"> ({unit})</span>}</label>
  return <div className="field">{tooltip || headingAction ? <div className="field-heading">{fieldLabel}
    {tooltip && <FieldHelp id={id + '-help'} label={label} text={tooltip} />}{headingAction}</div> : fieldLabel}
    <div className={'input-wrap' + (error ? ' invalid' : '')}>
      <input {...props} type={type} list={list}
        inputMode={inputMode} pattern={inputMode === 'numeric' ? '[0-9]*' : undefined}
        enterKeyHint={type === 'search' ? 'search' : type === 'date' ? undefined : 'next'} />
      {unit && <span className="unit" aria-hidden="true">{unit}</span>}
      {actions}
    </div>{(error || hint) && <small id={id + '-info'} className={error ? 'field-error' : 'hint'}>{error || hint}</small>}
  </div>
}

export function QuantityField({ name, value, onChange, max, itemLabel }: Pick<FieldProps, 'name' | 'value' | 'onChange'> & {
  max?: number; itemLabel?: string
}) {
  let count = 0
  try { count = readNumber(value, 'quantity', name) ?? 0 } catch { /* The increase button can replace an invalid quantity. */ }
  const availability = max === undefined ? undefined : `${max} available for this item`
  const controlLabel = itemLabel ? `quantity for ${itemLabel}` : 'quantity'

  return <Field name={name} label="Quantity" numeric="quantity" required value={value} onChange={onChange}
    hint={availability} validationMessage={max !== undefined && count > max ? `Only ${availability}` : undefined}
    actions={<span className="quantity-controls">
      <button type="button" aria-label={'Decrease ' + controlLabel} disabled={count <= 1}
        onClick={() => onChange(String(count - 1))}><Minus size={17} /></button>
      <button type="button" aria-label={'Increase ' + controlLabel} disabled={count >= (max ?? Number.MAX_SAFE_INTEGER)}
        onClick={() => onChange(String(count + 1))}><Plus size={17} /></button>
    </span>} />
}
