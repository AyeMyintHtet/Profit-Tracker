import { useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import type { ReactElement, ReactNode, TouchEvent } from 'react'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import { OrderRow } from './components'
import type { Ledger, Order } from './model'

const mobile = window.matchMedia('(max-width: 799px)')
const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)')
function subscribeToMobile(change: () => void) {
  mobile.addEventListener('change', change)
  return () => mobile.removeEventListener('change', change)
}

type PageSelection = {
  viewKey: string
  anchor: number
  slide?: { direction: 'next' | 'previous'; outgoing: ReactElement[] }
}

export function OrderPages({ orders, book, viewKey, renderTools, empty }: {
  orders: Order[]; book: Ledger; viewKey: string; renderTools: (pager?: ReactNode) => ReactNode; empty: ReactNode
}) {
  const isMobile = useSyncExternalStore(subscribeToMobile, () => mobile.matches)
  const rows = useMemo(() => orders.map(order => <OrderRow key={order.id} order={order} book={book} />), [orders, book])
  const list = useRef<HTMLDivElement>(null)
  const probe = useRef<HTMLDivElement>(null)
  const swipeArea = useRef<HTMLDivElement>(null)
  const touch = useRef<{ id: number; x: number; y: number } | null>(null)
  const swiped = useRef(false)
  const [{ starts, height }, setLayout] = useState<{ starts: number[]; height?: number }>({ starts: [0] })
  const [selection, setSelection] = useState<PageSelection>({ viewKey, anchor: 0 })

  useLayoutEffect(() => {
    const surface = list.current
    const measurements = probe.current
    if (!isMobile || !surface || !measurements) return

    const header = document.querySelector('.topbar')
    const navigation = document.querySelector('.bottom-nav')
    const workspace = surface.closest('main')
    const viewport = window.visualViewport
    let heights = measureRows()
    let frame = 0

    function measureRows() {
      return Array.from(measurements!.children, row => row.getBoundingClientRect().height)
    }
    function measurePages() {
      frame = 0
      const viewportBottom = viewport?.height ?? window.innerHeight
      const navigationBounds = navigation?.getBoundingClientRect()
      const bottom = Math.min(viewportBottom, navigationBounds?.top ?? viewportBottom)
      workspace?.style.setProperty('--orders-nav-height', `${navigationBounds?.height ?? 0}px`)
      const headerHeight = header?.getBoundingClientRect().height ?? 0
      // Measure from the document position so scrolling or swapping pages cannot change the available height.
      const top = Math.max(surface!.getBoundingClientRect().top + window.scrollY, headerHeight)
      const available = Math.floor(bottom - top - 1)
      const minimum = Math.min(Math.ceil(heights[0] ?? 0), Math.max(0, Math.floor(bottom - headerHeight - 1)))
      const height = Math.max(available, minimum)
      const next = [0]
      let used = 0
      heights.forEach((rowHeight, index) => {
        if (used > 0 && used + rowHeight > height) {
          next.push(index)
          used = 0
        }
        used += rowHeight
      })
      setLayout(previous => previous.height === height && previous.starts.length === next.length &&
        previous.starts.every((start, index) => start === next[index]) ? previous : { starts: next, height })
    }
    function schedule() {
      if (!frame) frame = requestAnimationFrame(measurePages)
    }
    const observer = new ResizeObserver(() => {
      heights = measureRows()
      schedule()
    })
    for (const element of [measurements, header, navigation, workspace?.querySelector('.page-title'), workspace?.querySelector('.drafts'), surface.previousElementSibling]) {
      if (element) observer.observe(element)
    }
    measurePages()
    window.addEventListener('resize', schedule)
    viewport?.addEventListener('resize', schedule)
    return () => {
      cancelAnimationFrame(frame)
      observer.disconnect()
      workspace?.style.removeProperty('--orders-nav-height')
      window.removeEventListener('resize', schedule)
      viewport?.removeEventListener('resize', schedule)
    }
  }, [isMobile, rows])

  const anchor = selection.viewKey === viewKey ? selection.anchor : 0
  const slide = selection.viewKey === viewKey ? selection.slide : undefined
  const nextPage = starts.findIndex(start => start > Math.min(anchor, Math.max(0, rows.length - 1)))
  const page = nextPage === -1 ? starts.length - 1 : nextPage - 1
  const first = starts[page]
  const end = starts[page + 1] ?? rows.length
  const hasPrevious = page > 0
  const hasNext = end < rows.length

  useLayoutEffect(() => {
    if (swipeArea.current) swipeArea.current.scrollTop = 0
  }, [first, viewKey])

  function move(direction: -1 | 1) {
    const destination = starts[page + direction]
    if (destination === undefined || destination >= rows.length) return
    setSelection({
      viewKey, anchor: destination,
      slide: reducedMotion.matches ? undefined : { direction: direction === 1 ? 'next' : 'previous', outgoing: rows.slice(first, end) },
    })
  }
  function startTouch(event: TouchEvent) {
    swiped.current = false
    const point = event.touches[0]
    touch.current = event.touches.length === 1 ? { id: point.identifier, x: point.clientX, y: point.clientY } : null
  }
  function endTouch(event: TouchEvent) {
    const start = touch.current
    touch.current = null
    if (!start) return
    const point = Array.from(event.changedTouches).find(point => point.identifier === start.id)
    if (!point) return
    const dx = point.clientX - start.x
    const dy = point.clientY - start.y
    if (Math.abs(dx) < 48 || Math.abs(dx) < Math.abs(dy) * 1.5) return
    swiped.current = true
    move(dx < 0 ? 1 : -1)
  }

  const pager = isMobile && <div className="order-pager" aria-hidden={!hasPrevious && !hasNext}>
    <button type="button" className="icon-button" aria-label="Previous orders" disabled={!hasPrevious} onClick={() => move(-1)}><ChevronLeft size={18} /></button>
    <span aria-live="polite">{first + 1}–{Math.min(end, rows.length)} of {rows.length}</span>
    <button type="button" className="icon-button" aria-label="Next orders" disabled={!hasNext} onClick={() => move(1)}><ChevronRight size={18} /></button>
  </div>
  return <>{renderTools(pager)}{!rows.length ? empty : !isMobile ? rows : <div className="order-pages" ref={list}>
    <div className="order-page-probe" aria-hidden="true" inert><div ref={probe}>{rows}</div></div>
    <div className="order-page-rows" ref={swipeArea} style={{ height }} data-slide={slide?.direction}
      onTouchStart={startTouch} onTouchEnd={endTouch} onTouchCancel={() => { touch.current = null }}
      onClickCapture={event => {
        if (!swiped.current || event.detail === 0) return
        swiped.current = false
        event.preventDefault()
        event.stopPropagation()
      }}>
      {slide && <div key={'outgoing-' + anchor} className="order-page-outgoing" aria-hidden="true" inert>{slide.outgoing}</div>}
      <div key={first} className="order-page-current" onAnimationEnd={event => {
        if (slide && event.target === event.currentTarget) {
          setSelection(current => current.slide === slide ? { viewKey: current.viewKey, anchor: current.anchor } : current)
        }
      }}>{rows.slice(first, end)}</div>
    </div>
  </div>}</>
}
