import { useEffect, useLayoutEffect } from 'react'
import { Link, NavLink, Route, Routes, useLocation, useNavigationType } from 'react-router-dom'
import { Boxes, CloudOff, LayoutDashboard, Settings2, ShoppingBag } from 'lucide-react'
import { TrackerProvider, useOnline } from './session'
import { useFontSize } from './device'
import { Overview } from './pages/Overview'
import { OrderDetail, Orders, StockDetail, StockPage, Transactions, Missing } from './pages/Records'
import { Entry } from './pages/Entry'
import { Settings } from './pages/Settings'
import { AppUpdate } from './AppUpdate'
import { DriveBackupBadge, DriveBackupProvider } from './DriveBackup'

function Navigation({ mobile = false }: { mobile?: boolean }) {
  return <nav className={mobile ? 'bottom-nav' : 'top-nav'} aria-label={mobile ? 'Main navigation' : 'Workspace navigation'}>
    {([{ url: '/', label: 'Overview', icon: LayoutDashboard }, { url: '/orders', label: 'Orders', icon: ShoppingBag }, { url: '/stock', label: 'Stock', icon: Boxes }]).map(tab =>
      <NavLink key={tab.url} to={tab.url} end={tab.url === '/'} className={({ isActive }) => isActive ? 'active' : ''}>
        <tab.icon size={19} strokeWidth={1.8} /><span>{tab.label}</span></NavLink>)}</nav>
}
function Workspace(fontPreference: ReturnType<typeof useFontSize>) {
  const location = useLocation()
  const navType = useNavigationType()
  const online = useOnline()
  const editing = location.pathname.startsWith('/draft/')
  useLayoutEffect(() => {
    if (navType !== 'POP') window.scrollTo({ top: 0, behavior: 'instant' })
  }, [location.pathname, navType])
  useEffect(() => {
    const heading = document.querySelector('main h1')?.textContent
    document.title = heading ? heading + ' · Profit Tracker' : 'Profit Tracker'
  }, [location.pathname])
  return <div className={'app-shell' + (editing ? ' editing' : '')}>
    <a className="skip-link" href="#main" onClick={e => { e.preventDefault(); document.getElementById('main')?.focus() }}>Skip to content</a>
    <header className="topbar"><div className="bar-inner"><div className="brand-group"><Link to="/" className="brand">
      <img src={import.meta.env.BASE_URL + 'mark.svg'} alt="" width="37" height="37" /><span>Profit Tracker</span></Link>
      <DriveBackupBadge /></div>
      <Navigation /><div className="header-tools">{!online && <span className="offline"><CloudOff size={16} /><span>Offline</span></span>}
        <AppUpdate online={online} />
        <NavLink to="/settings" className="settings-link" aria-label="Settings"><Settings2 size={20} /></NavLink></div></div></header>
    <main id="main" tabIndex={-1} className="workspace">
      <Routes><Route index element={<Overview />} /><Route path="/orders" element={<Orders />} />
        <Route path="/orders/:id" element={<OrderDetail />} /><Route path="/stock" element={<StockPage />} />
        <Route path="/stock/:id" element={<StockDetail />} /><Route path="/expenses" element={<Transactions kind="expense" />} />
        <Route path="/exchanges" element={<Transactions kind="exchange" />} /><Route path="/draft/:id" element={<Entry />} />
        <Route path="/settings" element={<Settings {...fontPreference} />} /><Route path="*" element={<Missing />} /></Routes>
    </main>{!editing && <Navigation mobile />}</div>
}
export default function App() {
  const fontPreference = useFontSize()
  return <TrackerProvider><DriveBackupProvider><Workspace {...fontPreference} /></DriveBackupProvider></TrackerProvider>
}
