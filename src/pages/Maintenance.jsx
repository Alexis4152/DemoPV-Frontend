import { useEffect, useState } from 'react'
import {
  getCurrentMaintenanceWindow,
  scheduleMaintenanceWindow,
  extendMaintenanceWindow,
  cancelMaintenanceWindow,
  finishMaintenanceWindow,
} from '../api/maintenance'
import { getLoginTheme, updateLoginTheme } from '../api/loginTheme'
import { useNotify } from '../context/NotifyContext'
import { scheduledMaintenanceMessage, activeMaintenanceMessage } from '../utils/maintenanceMessages'
import { getMonthTheme, mexicoNow } from '../utils/loginThemes'
import { tx, LOCALE } from '../i18n'

/**
 * Pantalla "Mantenimiento" (SUPER_ADMIN): programa la ventana de mantenimiento que se ve
 * como aviso en el Login de TODAS las tiendas (es de plataforma, no por tienda — ver
 * `Login.jsx`). Solo las fechas/horas son elegibles aquí; el resto del texto del aviso es
 * una plantilla fija compartida con `Login.jsx` (ver `utils/maintenanceMessages.js`), que
 * se previsualiza abajo tal como la va a ver cualquiera que entre al sistema.
 *
 * Solo puede haber UNA ventana relevante a la vez: mientras exista una programada o en
 * curso, este formulario se oculta y en su lugar se muestra esa ventana con sus acciones
 * (prolongar o terminar ahora si ya está en curso, cancelar si todavía no empieza).
 */
export default function Maintenance() {
  const { notify, confirmDialog } = useNotify()
  const [current, setCurrent] = useState(undefined) // undefined = cargando, null = ninguna
  const [form, setForm] = useState({ startAt: '', endAt: '' })
  const [newEndAt, setNewEndAt] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  // `?? null`: el backend omite por completo la clave `data` del JSON cuando es null (en
  // vez de mandar `"data":null`), así que `r.data.data` llegaría como `undefined` — el
  // mismo valor que usa el estado inicial para decir "todavía cargando". Sin este fallback,
  // una tienda sin ninguna ventana programada se quedaba pegada en "Cargando..." para
  // siempre, porque `current` nunca pasaba de `undefined` a `null`.
  function load() {
    getCurrentMaintenanceWindow()
      .then((r) => setCurrent(r.data.data ?? null))
      .catch(() => setCurrent(null))
  }

  useEffect(() => { load() }, [])

  // Tema de temporada del Login (ver utils/loginThemes.js): undefined = cargando.
  const [seasonal, setSeasonal] = useState(undefined)
  const [savingSeasonal, setSavingSeasonal] = useState(false)
  const nowMx = mexicoNow()
  const currentSeason = getMonthTheme(nowMx.month, nowMx.year)

  useEffect(() => {
    getLoginTheme()
      .then((r) => setSeasonal(r.data.data?.seasonalEnabled !== false))
      .catch(() => setSeasonal(true))
  }, [])

  async function handleToggleSeasonal() {
    const next = !seasonal
    const question = next
      ? tx('¿Activar el tema de temporada en el inicio de sesión de TODAS las tiendas? Este mes se verá "{0}".', currentSeason.title)
      : tx('¿Desactivar el tema de temporada? El inicio de sesión de TODAS las tiendas mostrará el ticket sin adornos.')
    if (!(await confirmDialog(question, { confirmText: next ? tx('Activar') : tx('Desactivar') }))) return
    setSavingSeasonal(true)
    try {
      await updateLoginTheme(next)
      setSeasonal(next)
      notify(next ? tx('Tema de temporada activado') : tx('Tema de temporada desactivado'), 'success')
    } catch (err) {
      notify(err.response?.data?.message || tx('No se pudo cambiar el tema del inicio de sesión'), 'error')
    } finally {
      setSavingSeasonal(false)
    }
  }

  async function handleSchedule(e) {
    e.preventDefault()
    setError('')
    if (!form.startAt || !form.endAt) {
      setError(tx('Elige fecha/hora de inicio y de fin'))
      return
    }
    if (!(await confirmDialog(
      tx('Este aviso va a salir en la pantalla de inicio de sesión de TODAS las tiendas del sistema. ¿Programar esta ventana de mantenimiento?'),
      { confirmText: tx('Programar') }
    ))) return
    setSaving(true)
    try {
      await scheduleMaintenanceWindow({ startAt: form.startAt, endAt: form.endAt })
      notify(tx('Ventana de mantenimiento programada'), 'success')
      setForm({ startAt: '', endAt: '' })
      load()
    } catch (err) {
      setError(err.response?.data?.message || tx('No se pudo programar la ventana'))
    } finally {
      setSaving(false)
    }
  }

  async function handleExtend(e) {
    e.preventDefault()
    setError('')
    if (!newEndAt) {
      setError(tx('Elige la nueva hora de fin'))
      return
    }
    if (!(await confirmDialog(tx('¿Prolongar la ventana de mantenimiento en curso hasta esta nueva hora?'), { confirmText: tx('Prolongar') }))) return
    setSaving(true)
    try {
      await extendMaintenanceWindow(current.id, newEndAt)
      notify(tx('Ventana de mantenimiento prolongada'), 'success')
      setNewEndAt('')
      load()
    } catch (err) {
      setError(err.response?.data?.message || tx('No se pudo prolongar la ventana'))
    } finally {
      setSaving(false)
    }
  }

  async function handleFinish() {
    if (!(await confirmDialog(
      tx('¿Terminar el mantenimiento ahora? El sistema se desbloquea de inmediato para TODAS las tiendas y el aviso desaparece del Login.'),
      { confirmText: tx('Terminar ahora'), danger: true }
    ))) return
    setSaving(true)
    setError('')
    try {
      await finishMaintenanceWindow(current.id)
      notify(tx('Mantenimiento terminado'), 'success')
      load()
    } catch (err) {
      setError(err.response?.data?.message || tx('No se pudo terminar el mantenimiento'))
    } finally {
      setSaving(false)
    }
  }

  async function handleCancel() {
    if (!(await confirmDialog(tx('¿Cancelar esta ventana de mantenimiento programada? El aviso desaparecerá del Login.'), { confirmText: tx('Cancelar ventana'), danger: true }))) return
    setSaving(true)
    setError('')
    try {
      await cancelMaintenanceWindow(current.id)
      notify(tx('Ventana de mantenimiento cancelada'), 'success')
      load()
    } catch (err) {
      setError(err.response?.data?.message || tx('No se pudo cancelar la ventana'))
    } finally {
      setSaving(false)
    }
  }

  if (current === undefined) return <p className="text-gray-400 text-sm">{tx('Cargando...')}</p>

  return (
    <div className="max-w-xl">
      <h1 className="text-2xl font-bold text-gray-900 mb-1">{tx('Mantenimiento')}</h1>
      <p className="text-gray-500 text-sm mb-6">
       {tx('Programa un aviso de mantenimiento que se muestra en la pantalla de inicio de sesión de')}{' '}
        <span className="font-medium">{tx('todas las tiendas')}</span>{tx('. El texto es una plantilla fija — solo eliges cuándo. Mientras la ventana está activa, nadie puede entrar ni operar (las sesiones abiertas se cierran); solo el super admin.')}
      </p>

      {/* Acceso del super admin durante la ventana: el login normal solo muestra la pantalla
          de mantenimiento; con ?admin aparece el formulario (el backend rechaza otros roles). */}
      <div className="card mb-4">
        <p className="text-sm font-semibold text-gray-900">{tx('🔑 Tu acceso durante el mantenimiento')}</p>
        <p className="text-xs text-gray-500 mt-1 mb-2">{tx('Guárdala: es la única forma de ver el formulario de inicio de sesión mientras la ventana está activa.')}</p>
        <div className="flex gap-2">
          <input className="input font-mono text-sm" readOnly value={`${window.location.origin}/login?admin`} onFocus={(e) => e.target.select()} />
          <button
            type="button"
            className="btn-secondary text-sm shrink-0"
            onClick={() => navigator.clipboard.writeText(`${window.location.origin}/login?admin`)
              .then(() => notify(tx('Dirección copiada'), 'success'))
              .catch(() => notify(tx('No se pudo copiar; selecciónala y cópiala a mano'), 'error'))}
          >
           {tx('Copiar')}
          </button>
        </div>
      </div>

      {/* Tema de temporada del Login: cambia solo cada 1° de mes (hora de México). */}
      <div className="card mb-4 flex items-start justify-between gap-4">
        <div>
          <p className="text-sm font-semibold text-gray-900">{tx('🎉 Tema de temporada en el inicio de sesión')}</p>
          <p className="text-xs text-gray-500 mt-1">
           {tx('Viste el ticket del Login con la festividad del mes (cambia solo el día 1°, hora de México). Este mes:')}{' '}<span className="font-medium text-gray-700">{currentSeason.title}</span>{tx('. Apagado, todas las tiendas ven el ticket sin adornos.')}
          </p>
        </div>
        {seasonal === undefined ? (
          <span className="text-xs text-gray-400 shrink-0">{tx('Cargando...')}</span>
        ) : (
          <button
            type="button"
            role="switch"
            aria-checked={seasonal}
            aria-label={tx('Tema de temporada en el inicio de sesión')}
            onClick={handleToggleSeasonal}
            disabled={savingSeasonal}
            className={`relative shrink-0 inline-flex h-7 w-12 items-center rounded-full transition-colors disabled:opacity-50 ${seasonal ? 'bg-purple-600' : 'bg-gray-300'}`}
          >
            <span className={`inline-block h-5 w-5 rounded-full bg-white shadow transition-transform ${seasonal ? 'translate-x-6' : 'translate-x-1'}`} />
          </button>
        )}
      </div>

      {error && (
        <div className="bg-red-50 border border-red-200 text-red-700 text-sm rounded-lg px-4 py-3 mb-4">{error}</div>
      )}

      {current ? (
        <div className="card space-y-4">
          <div className="flex items-center gap-2">
            <span className={`text-xs font-semibold px-2 py-1 rounded-full ${current.phase === 'ACTIVE' ? 'bg-red-100 text-red-700' : 'bg-amber-100 text-amber-700'}`}>
              {current.phase === 'ACTIVE' ? tx('En curso') : tx('Programada')}
            </span>
          </div>
          <div className="text-sm text-gray-700 space-y-1">
            <p><span className="text-gray-500">{tx('Inicio:')}</span> {new Date(current.startAt).toLocaleString(LOCALE)}</p>
            <p><span className="text-gray-500">{tx('Fin:')}</span> {new Date(current.endAt).toLocaleString(LOCALE)}</p>
          </div>

          <div className="bg-gray-50 border border-gray-200 rounded-lg px-4 py-3 text-sm text-gray-600">
            <p className="text-xs font-semibold text-gray-400 uppercase mb-1">{tx('Así se ve en el Login')}</p>
            {current.phase === 'ACTIVE'
              ? activeMaintenanceMessage(current.endAt)
              : scheduledMaintenanceMessage(current.startAt, current.endAt)}
          </div>

          {current.phase === 'ACTIVE' ? (
            <form onSubmit={handleExtend} className="border-t border-gray-100 pt-4 space-y-2">
              <label className="block text-sm font-medium text-gray-700">{tx('Prolongar hasta')}</label>
              <div className="flex gap-2">
                <input
                  type="datetime-local" className="input" required
                  value={newEndAt}
                  onChange={(e) => setNewEndAt(e.target.value)}
                />
                <button className="btn-primary whitespace-nowrap" disabled={saving}>{tx('Prolongar')}</button>
              </div>
              <div className="pt-2">
                <button type="button" className="btn-secondary text-red-600" onClick={handleFinish} disabled={saving}>
                 {tx('Terminar ahora')}
                </button>
                <p className="text-xs text-gray-500 mt-1">{tx('Úsalo si el mantenimiento acabó antes de lo previsto.')}</p>
              </div>
            </form>
          ) : (
            <div className="border-t border-gray-100 pt-4">
              <button type="button" className="btn-secondary text-red-600" onClick={handleCancel} disabled={saving}>
               {tx('Cancelar ventana')}
              </button>
            </div>
          )}
        </div>
      ) : (
        <form onSubmit={handleSchedule} className="card space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">{tx('Inicio')}</label>
              <input
                type="datetime-local" className="input" required
                value={form.startAt}
                onChange={(e) => setForm({ ...form, startAt: e.target.value })}
              />
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">{tx('Fin estimado')}</label>
              <input
                type="datetime-local" className="input" required
                value={form.endAt}
                onChange={(e) => setForm({ ...form, endAt: e.target.value })}
              />
            </div>
          </div>

          {form.startAt && form.endAt && (
            <div className="bg-gray-50 border border-gray-200 rounded-lg px-4 py-3 text-sm text-gray-600">
              <p className="text-xs font-semibold text-gray-400 uppercase mb-1">{tx('Vista previa del aviso')}</p>
              {scheduledMaintenanceMessage(form.startAt, form.endAt)}
            </div>
          )}

          <button className="btn-primary" disabled={saving}>
            {saving ? tx('Programando...') : tx('Programar mantenimiento')}
          </button>
        </form>
      )}
    </div>
  )
}
