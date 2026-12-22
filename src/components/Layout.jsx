import { useEffect, useRef, useState } from 'react'
import { NavLink, useNavigate, useLocation } from 'react-router-dom'
import { useAuth } from '../context/AuthContext'
import { SECTIONS } from '../config/sections'
import { getApartadosPendingCount } from '../api/apartados'
import { getArcoRequestsPendingCount } from '../api/arco'
import { resolveMediaUrl } from '../utils/media'
import { roleLabel } from '../utils/roleLabels'
import defaultLogo from '../assets/logo.png'
import useEscapeClose from '../hooks/useEscapeClose'
import { tx, LANG, setLang } from '../i18n'
import { useTheme, usePortalDarkMode } from '../context/ThemeContext'

/**
 * Fábrica de la función `className` que consume `NavLink` de react-router para
 * resaltar el link activo del sidebar, adaptando el estilo según si el sidebar
 * está colapsado (modo solo íconos, centrado) o expandido.
 *
 * @param {boolean} collapsed - Si el sidebar está en modo colapsado.
 * @returns {(navData: { isActive: boolean }) => string} Función que `NavLink` invoca para obtener las clases CSS.
 */
const navLinkClass = (collapsed) => ({ isActive }) =>
  `flex items-center gap-3 px-3 py-2.5 rounded-lg text-sm font-medium transition-colors ${
    collapsed ? 'justify-center' : ''
  } ${
    isActive
      ? 'bg-purple-600/20 text-purple-300'
      : 'text-slate-400 hover:bg-white/5 hover:text-white'
  }`

// Rutas agrupadas bajo el submenú colapsable "Configuración" del sidebar.
const CONFIG_ROUTES = ['/roles', '/categories', '/appearance', '/store-info', '/mail-config', '/maintenance', '/arco-requests']

/**
 * Shell visual de toda la app autenticada: arma el sidebar de navegación (logo de
 * la tienda, links según las `AppSection` habilitadas del usuario, submenú
 * "Configuración") y envuelve el contenido de la ruta actual (`children`) junto
 * con el pie de página.
 *
 * El menú principal se arma filtrando `SECTIONS` por las secciones que el usuario
 * tiene habilitadas (excluyendo `ROLES`, que se agrupa aparte). El submenú
 * "Configuración" agrupa Roles y Permisos (si tiene la sección `ROLES`) y, solo si
 * `isAdmin`, Categorías, Apariencia y Datos de la tienda. El estado de colapsado del sidebar y
 * de expandido de "Configuración" persiste en `localStorage` entre sesiones.
 *
 * @param {{ children: import('react').ReactNode }} props
 */
export default function Layout({ children }) {
  const { user, logout, hasSection, isAdmin, isSuperAdmin, isPlatformActor } = useAuth()
  const navigate = useNavigate()
  const location = useLocation()
  const { dark, toggle: toggleTheme } = useTheme()
  // Modo oscuro solo dentro del sistema: al salir (login, páginas públicas) se quita.
  usePortalDarkMode()
  const [collapsed, setCollapsed] = useState(() => localStorage.getItem('pos_sidebar_collapsed') === '1')
  const [configOpen, setConfigOpen] = useState(
    () => localStorage.getItem('pos_config_menu_open') !== '0' || CONFIG_ROUTES.includes(location.pathname)
  )
  // Drawer del sidebar en mobile/tablet (< lg) — independiente de `collapsed`, que solo
  // aplica al modo solo-íconos del sidebar fijo de escritorio.
  const [mobileOpen, setMobileOpen] = useState(false)
  // Cierra el drawer móvil con ESC (mismo efecto que el clic en el fondo).
  useEscapeClose(mobileOpen, () => setMobileOpen(false))

  // Badge de apartados PENDING (por revisar) junto al link "Apartados" del sidebar — se
  // revisa cada 60s mientras haya sesión con esa sección habilitada; no hay websockets en
  // este proyecto, así que un poll ligero es la forma de "notificar" sin nueva infra.
  const [pendingApartados, setPendingApartados] = useState(0)
  const canSeeApartados = hasSection('APARTADOS')
  useEffect(() => {
    if (!canSeeApartados) return
    function poll() {
      getApartadosPendingCount().then((r) => setPendingApartados(r.data.data ?? 0)).catch(() => {})
    }
    poll()
    const id = setInterval(poll, 60_000)
    return () => clearInterval(id)
  }, [canSeeApartados])

  // Mismo patrón que pendingApartados de arriba, para las solicitudes ARCO sin atender —
  // solo tiene sentido pollearlo si el usuario puede verlas (SUPER_ADMIN, el único rol que
  // puede llamar /api/admin/arco-requests/pending-count sin que el backend le dé 403).
  const [pendingArco, setPendingArco] = useState(0)
  useEffect(() => {
    if (!isSuperAdmin) return
    function poll() {
      getArcoRequestsPendingCount().then((r) => setPendingArco(r.data.data ?? 0)).catch(() => {})
    }
    poll()
    const id = setInterval(poll, 60_000)
    return () => clearInterval(id)
  }, [isSuperAdmin])

  /** Cierra la sesión del usuario actual y lo redirige a la pantalla de login. */
  function handleLogout() {
    logout()
    navigate('/login')
  }

  /**
   * Alterna el sidebar entre expandido y colapsado (modo solo íconos), persistiendo
   * la preferencia en `localStorage` (`pos_sidebar_collapsed`) para futuras sesiones.
   */
  function toggleCollapsed() {
    setCollapsed((c) => {
      const next = !c
      localStorage.setItem('pos_sidebar_collapsed', next ? '1' : '0')
      return next
    })
  }

  /**
   * Alterna el submenú "Configuración" (Roles, Apariencia, Datos de la tienda)
   * entre expandido y colapsado, persistiendo la preferencia en `localStorage`
   * (`pos_config_menu_open`) para futuras sesiones.
   */
  function toggleConfig() {
    setConfigOpen((c) => {
      const next = !c
      localStorage.setItem('pos_config_menu_open', next ? '1' : '0')
      return next
    })
  }

  const links = SECTIONS.filter((s) => hasSection(s.code) && s.code !== 'ROLES')

  const canSeeRoles = hasSection('ROLES')
  const configItems = [
    canSeeRoles && { to: '/roles', icon: '🔑', label: tx('Roles y Permisos') },
    isAdmin && { to: '/categories', icon: '🏷️', label: tx('Categorías') },
    isAdmin && { to: '/appearance', icon: '🎨', label: tx('Apariencia') },
    isAdmin && { to: '/store-info', icon: '🏬', label: tx('Datos de la tienda') },
    isSuperAdmin && { to: '/mail-config', icon: '✉️', label: tx('Correo del sistema') },
    isSuperAdmin && { to: '/maintenance', icon: '🛠️', label: tx('Mantenimiento') },
    isSuperAdmin && { to: '/arco-requests', icon: '🛡️', label: tx('Solicitudes ARCO'), code: 'ARCO' },
  ].filter(Boolean)
  const configActive = CONFIG_ROUTES.includes(location.pathname)
  const sidebarLogo = resolveMediaUrl(user?.tienda?.logoPath) || defaultLogo

  /**
   * Contenido interno del sidebar (logo, nav, pie con rol/logout), compartido entre el
   * `<aside>` fijo de escritorio (`lg:` en adelante, respeta `collapsed`) y el drawer
   * off-canvas de mobile/tablet (siempre expandido). `onNavigate` se dispara al hacer
   * click en un link — en el drawer cierra el overlay; en el sidebar fijo no hace nada.
   */
  function renderSidebarBody(isCollapsed, onNavigate) {
    return (
      <>
        <div className="p-6 border-b border-[var(--brand-sidebar-border)] overflow-hidden">
          {isCollapsed ? (
            <img src={sidebarLogo} alt={user?.tienda?.name || tx('Nexora Systems')} className="w-10 h-10 rounded-full mx-auto object-cover shadow-[0_0_12px_rgba(43,132,245,0.5)]" />
          ) : (
            <>
              <div className="flex items-center gap-3">
                <img src={sidebarLogo} alt={user?.tienda?.name || tx('Nexora Systems')} className="w-11 h-11 rounded-full shrink-0 object-cover shadow-[0_0_12px_rgba(43,132,245,0.5)]" />
                <h1 className="text-base font-bold text-white leading-tight">{user?.tienda?.name || tx('Punto de Venta')}</h1>
              </div>
              <p className="text-xs text-purple-300/70 mt-2 whitespace-nowrap">{user?.name}</p>
              {/* Solo SUPER_ADMIN/SUPERVISOR: recuerda que "su" tienda de arriba es la que
                  eligió actuar (ver AuthContext#selectTienda), no una propia, y da acceso
                  directo a cambiarla sin tener que cerrar sesión. */}
              {isPlatformActor && (
                <button
                  type="button"
                  onClick={() => { navigate('/select-tienda'); onNavigate?.() }}
                  className="mt-2 text-xs text-purple-300 hover:text-white underline underline-offset-2 whitespace-nowrap"
                >
                 {tx('🔁 Cambiar tienda')}
                </button>
              )}
            </>
          )}
        </div>

        <nav className="sidebar-scroll flex-1 p-4 space-y-1 overflow-y-auto overflow-x-hidden">
          {links.map((n) => (
            <NavLink key={n.to} to={n.to} end={n.to === '/'} title={isCollapsed ? n.label : undefined} className={navLinkClass(isCollapsed)} onClick={onNavigate}>
              <span className="relative">
                {n.icon}
                {n.code === 'APARTADOS' && pendingApartados > 0 && (
                  <span className="absolute -top-1.5 -right-2 bg-red-500 text-white text-[10px] leading-none rounded-full min-w-[15px] h-[15px] flex items-center justify-center px-0.5">
                    {pendingApartados > 9 ? '9+' : pendingApartados}
                  </span>
                )}
              </span>
              {!isCollapsed && (
                <span className="whitespace-nowrap flex items-center gap-1.5">
                  {n.label}
                  {n.code === 'APARTADOS' && pendingApartados > 0 && (
                    <span className="bg-red-500 text-white text-[10px] leading-none rounded-full min-w-[16px] h-[16px] flex items-center justify-center px-1">
                      {pendingApartados > 99 ? '99+' : pendingApartados}
                    </span>
                  )}
                </span>
              )}
            </NavLink>
          ))}

          {/* "Mis solicitudes ARCO": a diferencia de todo lo demás del sidebar, NO depende de
              `hasSection` — cualquier cuenta (de cualquier rol) puede tener solicitudes
              propias que consultar, es del usuario, no de la tienda. */}
          <NavLink to="/my-arco-requests" title={isCollapsed ? tx('Mis solicitudes ARCO') : undefined} className={navLinkClass(isCollapsed)} onClick={onNavigate}>
            <span>📋</span>
            {!isCollapsed && <span className="whitespace-nowrap">{tx('Mis solicitudes ARCO')}</span>}
          </NavLink>

          {configItems.length > 0 && (
            isCollapsed ? (
              // Sin espacio para agrupar en modo icono: se muestran sueltos, igual que el resto.
              configItems.map((n) => (
                <NavLink key={n.to} to={n.to} title={n.label} className={navLinkClass(true)} onClick={onNavigate}>
                  <span className="relative">
                    {n.icon}
                    {n.code === 'ARCO' && pendingArco > 0 && (
                      <span className="absolute -top-1.5 -right-2 bg-red-500 text-white text-[10px] leading-none rounded-full min-w-[15px] h-[15px] flex items-center justify-center px-0.5">
                        {pendingArco > 9 ? '9+' : pendingArco}
                      </span>
                    )}
                  </span>
                </NavLink>
              ))
            ) : (
              <div>
                <button
                  onClick={toggleConfig}
                  className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-lg text-sm font-medium transition-colors ${
                    configActive ? 'text-purple-300' : 'text-slate-400 hover:bg-white/5 hover:text-white'
                  }`}
                >
                  <span>⚙️</span>
                  <span className="whitespace-nowrap flex-1 text-left">{tx('Configuración')}</span>
                  <span className={`text-xs transition-transform ${configOpen ? 'rotate-90' : ''}`}>›</span>
                </button>
                {configOpen && (
                  <div className="mt-1 ml-4 pl-3 border-l border-[var(--brand-sidebar-border)] space-y-1">
                    {configItems.map((n) => (
                      <NavLink key={n.to} to={n.to} className={navLinkClass(false)} onClick={onNavigate}>
                        <span>{n.icon}</span>
                        <span className="whitespace-nowrap flex items-center gap-1.5">
                          {n.label}
                          {n.code === 'ARCO' && pendingArco > 0 && (
                            <span className="bg-red-500 text-white text-[10px] leading-none rounded-full min-w-[16px] h-[16px] flex items-center justify-center px-1">
                              {pendingArco > 99 ? '99+' : pendingArco}
                            </span>
                          )}
                        </span>
                      </NavLink>
                    ))}
                  </div>
                )}
              </div>
            )
          )}
        </nav>

        <div className="p-4 border-t border-[var(--brand-sidebar-border)]">
          {!isCollapsed && (
            <div className="mb-2 px-3 py-2 text-xs text-slate-400">
              <span className="inline-block bg-purple-600/20 text-purple-300 rounded px-2 py-0.5 font-medium">
                {roleLabel(user?.role)}
              </span>
            </div>
          )}
          <button
            onClick={handleLogout}
            title={isCollapsed ? tx('Cerrar sesión') : undefined}
            className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-lg text-sm font-medium text-red-400 hover:bg-red-500/10 transition-colors ${
              isCollapsed ? 'justify-center' : ''
            }`}
          >
            <span>🚪</span> {!isCollapsed && tx('Cerrar sesión')}
          </button>
        </div>
      </>
    )
  }

  return (
    // bg-purple-50/40: mismo tinte de marca (--brand-50, ver utils/theme.js) que ya se usa
    // en la vitrina pública de apartados (PublicApartar.jsx) — antes era gris liso
    // (bg-gray-50) sin relación con el color que la tienda elige en "Apariencia".
    <div className="flex h-screen bg-purple-50/40">
      {/* Sidebar fijo — solo visible desde `lg:` en adelante */}
      <aside className={`hidden lg:flex ${collapsed ? 'w-20' : 'w-64'} bg-[var(--brand-sidebar)] border-r border-[var(--brand-sidebar-border)] flex-col transition-all duration-200 relative shrink-0`}>
        <button
          onClick={toggleCollapsed}
          title={collapsed ? tx('Expandir menú') : tx('Contraer menú')}
          className="absolute -right-3 top-8 w-6 h-6 rounded-full bg-white border border-gray-200 shadow flex items-center justify-center text-xs text-gray-500 hover:text-purple-700 hover:border-purple-300 z-10"
        >
          {collapsed ? '›' : '‹'}
        </button>
        {renderSidebarBody(collapsed, undefined)}
      </aside>

      {/* Drawer off-canvas — solo antes de `lg:` */}
      {mobileOpen && (
        <div className="lg:hidden fixed inset-0 z-50 flex">
          <div className="absolute inset-0 bg-black/50" onClick={() => setMobileOpen(false)} />
          <aside className="relative w-72 max-w-[85vw] bg-[var(--brand-sidebar)] flex flex-col h-full">
            {renderSidebarBody(false, () => setMobileOpen(false))}
          </aside>
        </div>
      )}

      {/* Main */}
      <div className="flex-1 flex flex-col overflow-hidden">
        {/* Barra superior (igual que NexGym): menú en móvil a la izquierda; idioma, modo oscuro y
            menú del usuario a la derecha. */}
        <header className="flex h-14 shrink-0 items-center gap-1.5 border-b border-gray-200/70 bg-white/80 px-3 backdrop-blur-xl dark:border-white/[.06] sm:px-6">
          <button onClick={() => setMobileOpen(true)} className={ICON_BTN + ' lg:hidden'} aria-label={tx('Abrir menú')}>
            <Icon d={IC.menu} />
          </button>
          <div className="lg:hidden flex items-center gap-2 min-w-0">
            <img src={sidebarLogo} alt={user?.tienda?.name || tx('Nexora Systems')} className="w-8 h-8 rounded-full object-cover shrink-0" />
            <span className="font-semibold text-gray-800 truncate">{user?.tienda?.name || tx('Punto de Venta')}</span>
          </div>
          <div className="flex-1" />
          <button type="button" onClick={() => setLang(LANG === 'es' ? 'en' : 'es')}
            title={LANG === 'es' ? 'English' : 'Español'} aria-label={LANG === 'es' ? 'Switch to English' : 'Cambiar a español'}
            className={ICON_BTN + ' text-xs font-bold tracking-wide'}>
            {LANG === 'es' ? 'EN' : 'ES'}
          </button>
          <button type="button" onClick={toggleTheme} className={ICON_BTN}
            title={dark ? tx('Modo claro') : tx('Modo oscuro')} aria-label={dark ? tx('Modo claro') : tx('Modo oscuro')}>
            <Icon d={dark ? IC.sun : IC.moon} />
          </button>
          <UserMenu
            user={user}
            onChangeTienda={isPlatformActor ? () => navigate('/select-tienda') : null}
            onLogout={handleLogout}
          />
        </header>
        <main className="flex-1 overflow-y-auto flex flex-col">
          <div className="p-4 sm:p-6 lg:p-8 flex-1">{children}</div>
          <footer className="px-4 sm:px-6 lg:px-8 py-4 text-center text-xs text-gray-400 border-t border-gray-100">
            © {new Date().getFullYear()}{' '}{tx('Nexora Systems. Todos los derechos reservados.')}
          </footer>
        </main>
      </div>
    </div>
  )
}

// ---- Barra superior (igual que NexGym / nexora-corporacion) ----
const ICON_BTN = 'inline-flex h-9 min-w-9 shrink-0 items-center justify-center rounded-xl px-2 text-gray-500 transition-colors hover:bg-gray-100 hover:text-gray-800 dark:hover:bg-white/5'

// Trazos de lucide (en línea para no agregar dependencias).
const IC = {
  menu: ['M4 6h16', 'M4 12h16', 'M4 18h16'],
  sun: ['M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8z', 'M12 2v2', 'M12 20v2', 'm4.93 4.93 1.41 1.41', 'm17.66 17.66 1.41 1.41', 'M2 12h2', 'M20 12h2', 'm6.34 17.66-1.41 1.41', 'm19.07 4.93-1.41 1.41'],
  moon: ['M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z'],
  chevron: ['m6 9 6 6 6-6'],
  logout: ['M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4', 'm16 17 5-5-5-5', 'M21 12H9'],
  store: ['M6 2 3 6v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6l-3-4Z', 'M3 6h18', 'M16 10a4 4 0 0 1-8 0'],
}

function Icon({ d, className = 'h-[18px] w-[18px]' }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
      {d.map((p) => <path key={p} d={p} />)}
    </svg>
  )
}

function initials(name = '') {
  return name.trim().split(/\s+/).slice(0, 2).map((p) => p[0] || '').join('').toUpperCase() || '?'
}

function Avatar({ name = '', size = 'h-9 w-9 text-xs' }) {
  let hue = 0
  for (const ch of name || '') hue = (hue * 31 + ch.charCodeAt(0)) % 360
  return (
    <span className={`grid shrink-0 place-items-center rounded-full font-semibold text-white ${size}`}
      style={{ background: `linear-gradient(135deg, hsl(${hue} 70% 58%), hsl(${(hue + 50) % 360} 65% 42%))` }}>
      {initials(name)}
    </span>
  )
}

/** Menú del usuario de la barra superior: quién está conectado, cambiar tienda y cerrar sesión. */
function UserMenu({ user, onChangeTienda, onLogout }) {
  const [open, setOpen] = useState(false)
  const ref = useRef(null)
  useEffect(() => {
    const close = (e) => { if (!ref.current?.contains(e.target)) setOpen(false) }
    document.addEventListener('mousedown', close)
    return () => document.removeEventListener('mousedown', close)
  }, [])
  useEscapeClose(open, () => setOpen(false))
  const choose = (fn) => () => { setOpen(false); fn() }
  return (
    <div className="relative" ref={ref}>
      <button type="button" onClick={() => setOpen((o) => !o)} aria-haspopup="menu" aria-expanded={open}
        aria-label={tx('Menú de usuario')}
        className="flex items-center gap-2 rounded-xl py-1 pl-1 pr-2 transition-colors hover:bg-gray-100 dark:hover:bg-white/5">
        <Avatar name={user?.name} size="h-8 w-8 text-[11px]" />
        <Icon d={IC.chevron} className="hidden h-4 w-4 text-gray-400 sm:block" />
      </button>
      {open && (
        <div role="menu" className="absolute right-0 z-50 mt-2 w-64 overflow-hidden rounded-2xl bg-white p-1.5 shadow-2xl ring-1 ring-gray-200 dark:ring-white/10">
          <div className="px-3 py-2.5">
            <p className="truncate text-sm font-semibold text-gray-900">{user?.name}</p>
            {user?.email && <p className="truncate text-xs text-gray-500">{user.email}</p>}
            <p className="mt-1 text-[11px] font-semibold text-purple-600">{roleLabel(user?.role)}</p>
          </div>
          {onChangeTienda && (
            <button type="button" role="menuitem" onClick={choose(onChangeTienda)}
              className="flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-sm text-gray-700 hover:bg-gray-100 dark:hover:bg-white/5">
              <Icon d={IC.store} className="h-4 w-4 text-gray-400" />{tx('Cambiar tienda')}
            </button>
          )}
          <button type="button" role="menuitem" onClick={choose(onLogout)}
            className="flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-sm text-red-600 hover:bg-red-50">
            <Icon d={IC.logout} className="h-4 w-4" />{tx('Cerrar sesión')}
          </button>
        </div>
      )}
    </div>
  )
}
