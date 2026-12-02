import { createContext, useCallback, useContext, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { ReactNode } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import type { DraftKind, Records } from './model'
import { readRecords, startDraft } from './storage'

const Context = createContext<{
  data: Records; refresh: () => Promise<void>; start: (kind: DraftKind, target?: string) => Promise<void>
} | null>(null)
export function useTracker() {
  const value = useContext(Context)
  if (!value) throw new Error('Tracker storage is unavailable.')
  return value
}
function watchNetwork(update: () => void) {
  window.addEventListener('online', update)
  window.addEventListener('offline', update)
  return () => { window.removeEventListener('online', update); window.removeEventListener('offline', update) }
}
export function useOnline() { return useSyncExternalStore(watchNetwork, () => navigator.onLine) }
export function errorMessage(error: unknown) { return error instanceof Error ? error.message : 'The change could not be saved.' }

export function TrackerProvider({ children }: { children: ReactNode }) {
  const [data, setData] = useState<Records | null>(null)
  const [error, setError] = useState('')
  const request = useRef(0)
  const navigate = useNavigate()
  const location = useLocation()
  const refresh = useCallback(async () => {
    const sequence = ++request.current
    const result = await readRecords()
    if (request.current === sequence) { setData(result); setError('') }
  }, [])
  useEffect(() => {
    const load = () => { void refresh().catch(e => setError(errorMessage(e))) }
    load()
    const onVisible = () => { if (document.visibilityState === 'visible') load() }
    window.addEventListener('pageshow', load)
    document.addEventListener('visibilitychange', onVisible)
    return () => { window.removeEventListener('pageshow', load); document.removeEventListener('visibilitychange', onVisible) }
  }, [refresh, location.key])
  async function start(kind: DraftKind, target?: string) {
    const draft = await startDraft(kind, target)
    await refresh()
    const returnToCurrentPage = kind === 'editStock' || kind === 'editExchange' || kind === 'editExpense'
    navigate('/draft/' + draft.id, returnToCurrentPage ? { state: { from: location.pathname } } : undefined)
  }
  if (!data || error) return <main className="boot">
    <img src={import.meta.env.BASE_URL + 'mark.svg'} width="56" height="56" alt="" />
    <h1>Profit Tracker</h1>
    {error ? <><p role="alert">Device storage could not be opened. {error}</p>
      <button className="button primary" onClick={() => void refresh().catch(e => setError(errorMessage(e)))}>Try again</button></> :
      <p role="status">Opening your records…</p>}
  </main>
  return <Context.Provider value={{ data, refresh, start }}>{children}</Context.Provider>
}
