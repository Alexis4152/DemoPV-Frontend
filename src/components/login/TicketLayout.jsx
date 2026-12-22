import { useState, useEffect, useMemo } from 'react'
import PublicFooter from '../PublicFooter'
import { getPublicLoginTheme } from '../../api/loginTheme'
import { getMonthTheme, mexicoNow, PLAIN_THEME } from '../../utils/loginThemes'
import logo from '../../assets/logo.png'
import SeasonalDecor from './SeasonalDecor'
import SeasonalIllustration from './SeasonalIllustration'
import { tx, LANG } from '../../i18n'

/*
 * Piezas compartidas de las pantallas públicas con diseño de ticket (Login, Recuperar
 * contraseña y Nueva contraseña): el tema de temporada del mes, el fondo con sus adornos
 * y el ticket de caja.
 */

// Último valor conocido del interruptor de temporada, para no mostrar un instante el tema
// del mes cuando el super admin lo tiene apagado (o al revés) mientras responde el backend.
const SEASONAL_CACHE_KEY = 'login.seasonalEnabled'

function readSeasonalCache() {
  try { return localStorage.getItem(SEASONAL_CACHE_KEY) !== 'false' } catch { return true }
}

const pad2 = (n) => String(n).padStart(2, '0')

/**
 * Tema de temporada vigente: el del mes actual en la hora de México, o `PLAIN_THEME` si el
 * super admin lo apagó en Mantenimiento. Se revisa cada minuto para que, si alguien deja la
 * pantalla abierta al cambiar de mes, el tema cambie solo.
 */
export function useSeasonalTheme() {
  const [seasonalEnabled, setSeasonalEnabled] = useState(readSeasonalCache)
  const [period, setPeriod] = useState(() => {
    const n = mexicoNow()
    return { month: n.month, year: n.year }
  })

  useEffect(() => {
    const id = setInterval(() => {
      const n = mexicoNow()
      setPeriod((p) => (p.month === n.month && p.year === n.year ? p : { month: n.month, year: n.year }))
    }, 60000)
    return () => clearInterval(id)
  }, [])

  // Si falla, se queda con el último valor conocido.
  useEffect(() => {
    getPublicLoginTheme()
      .then((r) => {
        const enabled = r.data.data?.seasonalEnabled !== false
        setSeasonalEnabled(enabled)
        try { localStorage.setItem(SEASONAL_CACHE_KEY, String(enabled)) } catch { /* sin almacenamiento */ }
      })
      .catch(() => {})
  }, [])

  return useMemo(
    () => (seasonalEnabled ? getMonthTheme(period.month, period.year) : PLAIN_THEME),
    [seasonalEnabled, period.month, period.year],
  )
}

/** Página completa: fondo azul Nexora, adornos e ilustración del mes, contenido y pie. */
export function TicketPage({ theme, children }) {
  return (
    <div className="min-h-screen flex flex-col relative overflow-hidden" style={{ background: '#040a1a' }}>
      <div aria-hidden="true" className="pointer-events-none absolute rounded-full" style={{ width: 1000, height: 1000, left: '50%', top: '40%', margin: '-500px 0 0 -500px', background: 'radial-gradient(circle, rgba(29,99,240,.3), rgba(0,0,0,0) 62%)' }} />
      {!theme.plain && (
        <>
          <div aria-hidden="true" className="pointer-events-none absolute rounded-full" style={{ width: 760, height: 760, left: 'calc(50% - 470px)', top: '75%', margin: '-380px 0 0 -380px', background: `radial-gradient(circle, ${theme.glow}, rgba(0,0,0,0) 65%)` }} />
          <SeasonalDecor theme={theme} />
          <SeasonalIllustration month={theme.month} />
        </>
      )}

      <main className="flex-1 relative z-10 flex flex-col items-center px-4 pb-4" style={{ paddingTop: theme.picado ? 108 : 28 }}>
        <div className="w-full max-w-[420px]">{children}</div>
      </main>
      <div className="relative z-10">
        <PublicFooter dark />
      </div>
    </div>
  )
}

/**
 * El ticket de caja: encabezado con logo, título y hora; renglón de "compra" (`item`) más
 * el del festejo del mes; el contenido (`children`, normalmente el formulario); y el pie
 * con código de barras y el sello del mes.
 */
export function Ticket({ theme, title, subtitle, item, children }) {
  return (
    <div className="login-print login-ticket-zigzag login-mono relative" style={{ background: '#f8fafc', color: '#0f172a', borderRadius: '6px 6px 0 0', padding: '26px 28px 40px' }}>
      <div className="text-center">
        <img src={logo} alt={tx('Nexora Systems')} className="block mx-auto rounded-full" style={{ width: 96, height: 96, marginBottom: 10, boxShadow: '0 6px 18px rgba(15,23,42,.25)' }} />
        <h1 className="font-sans" style={{ fontSize: 26, fontWeight: 700, letterSpacing: '-.01em' }}>{title}</h1>
        <p className="text-xs text-slate-600 mt-0.5">{subtitle}</p>
        <TicketClock />
      </div>

      <Dashes className="mt-3.5 mb-2.5" />

      <div className="grid text-xs" style={{ gridTemplateColumns: '36px minmax(0, 1fr) 64px', gap: '4px 8px', lineHeight: 1.45 }}>
        <span className="text-slate-500">{tx('CANT')}</span><span className="text-slate-500">{tx('DESCRIPCIÓN')}</span><span className="text-slate-500 text-right">{tx('IMPORTE')}</span>
        <span>1</span><span>{item}</span><span className="text-right">$0.00</span>
        {!theme.plain && (
          <>
            <span style={{ color: theme.ink }}>1</span>
            <span style={{ color: theme.ink, fontWeight: 700 }}>{theme.title}</span>
            <span className="text-right" style={{ color: theme.ink }}>$0.00</span>
          </>
        )}
      </div>

      <Dashes className="mt-2.5 mb-3.5" />

      {children}

      <Dashes className="mt-4 mb-3.5" />

      <div className="flex items-center gap-3.5">
        <div className="flex-1">
          <div aria-hidden="true" style={{ height: 36, background: 'repeating-linear-gradient(90deg, #0f172a 0 2px, transparent 2px 4px, #0f172a 4px 7px, transparent 7px 9px, #0f172a 9px 10px, transparent 10px 13px)' }} />
          <p className="mt-1.5 text-center text-slate-600" style={{ fontSize: 11 }}>{tx('GRACIAS POR SU PREFERENCIA')}</p>
        </div>
        {!theme.plain && <MonthStamp theme={theme} />}
      </div>
      {!theme.plain && (
        <p className="mt-3 text-center text-xs font-bold" style={{ color: theme.ink }}>*** {theme.sub.toUpperCase()} ***</p>
      )}
    </div>
  )
}

/** Botón principal azul del ticket, con flecha. */
export function TicketButton({ loading, label, loadingLabel, type = 'submit', ...rest }) {
  return (
    <button
      type={type}
      className="login-ticket-btn flex items-center justify-between text-white font-bold tracking-wide rounded-[10px] px-[18px]"
      style={{ height: 52, background: '#1d63f0', fontSize: 15, boxShadow: '0 10px 24px -10px rgba(29,99,240,.8)' }}
      disabled={loading}
      {...rest}
    >
      <span>{loading ? loadingLabel : label}</span>
      <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d="M5 12h14M13 6l6 6-6 6" /></svg>
    </button>
  )
}

/** Recuadro de mensaje dentro del ticket (éxito o error). */
export function TicketMessage({ kind = 'error', children }) {
  const cls = kind === 'success'
    ? 'bg-green-50 border-green-500 text-green-800'
    : 'bg-red-50 border-red-400 text-red-700'
  return (
    <div role={kind === 'success' ? 'status' : 'alert'} className={`font-sans border border-dashed text-sm rounded-lg px-3 py-2.5 ${cls}`}>
      {children}
    </div>
  )
}

/** Fecha y hora de México en el encabezado del ticket; se actualiza cada segundo. */
function TicketClock() {
  const [now, setNow] = useState(() => mexicoNow())
  useEffect(() => {
    const id = setInterval(() => setNow(mexicoNow()), 1000)
    return () => clearInterval(id)
  }, [])
  return (
    <p className="text-xs text-slate-600 mt-0.5">
      {LANG === 'en' ? `${pad2(now.month)}/${pad2(now.day)}` : `${pad2(now.day)}/${pad2(now.month)}`}/{now.year} · {pad2(now.hour)}:{pad2(now.minute)}:{pad2(now.second)}
    </p>
  )
}

/** Línea punteada de separación del ticket. */
function Dashes({ className = '' }) {
  return <div aria-hidden="true" className={className} style={{ borderTop: '2px dashed #cbd5e1' }} />
}

/** Sello redondo del mes (ícono + nombre de la festividad), ladeado como sello de goma. */
function MonthStamp({ theme }) {
  return (
    <div
      className="flex-none flex flex-col items-center justify-center text-center rounded-full"
      style={{ width: 100, height: 100, gap: 4, border: `2.5px solid ${theme.ink}`, color: theme.ink, transform: 'rotate(-12deg)', opacity: 0.9, boxShadow: `inset 0 0 0 4px #f8fafc, inset 0 0 0 5.5px ${theme.ink}` }}
    >
      <svg aria-hidden="true" width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d={theme.icon} /></svg>
      <span className="font-bold px-2.5" style={{ fontSize: 9, letterSpacing: '.06em', lineHeight: 1.2 }}>{theme.tag}</span>
    </div>
  )
}
