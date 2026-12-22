import { useState, useEffect } from 'react'
import { Link, useLocation, useNavigate } from 'react-router-dom'
import { useAuth } from '../context/AuthContext'
import PasswordInput from '../components/PasswordInput'
import { applyDefaultBrand } from '../utils/theme'
import { getPublicMaintenanceWindow } from '../api/maintenance'
import MaintenanceScreen from '../components/MaintenanceScreen'
import MaintenanceNotice from '../components/login/MaintenanceNotice'
import { useSeasonalTheme, TicketPage, Ticket, TicketButton, TicketMessage } from '../components/login/TicketLayout'
import { tx } from '../i18n'

// Cada cuánto se revisa si hay una ventana de mantenimiento nueva/que cambió de fase
// (programada -> en curso -> terminada) mientras alguien se queda parado en esta pantalla:
// al terminar, el formulario regresa solo, sin recargar.
const MAINTENANCE_POLL_MS = 60000

/**
 * Pantalla de login. Es la puerta de entrada a la app: no hay sesión ni tienda todavía,
 * por lo que siempre se muestra con la identidad azul fija "Nexora" (nunca el color
 * personalizado de ninguna tienda, ya que aún no se sabe a qué tienda pertenece el usuario).
 *
 * El formulario va impreso en un ticket de caja. Cada mes el Login se viste con el tema de
 * temporada que toque según la hora de México (Reyes, Día de las Madres, Navidad, etc. —
 * ver `utils/loginThemes.js`): adornos alrededor, una ilustración a la izquierda y un sello
 * en el ticket. Cambia solo el día 1° de cada mes. El super admin puede apagar los temas
 * desde Mantenimiento; apagados, se ve el ticket sin adornos. El fondo y el ticket son
 * compartidos con Recuperar/Nueva contraseña (ver `components/login/TicketLayout.jsx`).
 *
 * Sirve a todos los roles por igual (`SUPER_ADMIN`, `ADMIN`, `CASHIER`, `SELLER`): tras
 * autenticarse, `AuthContext` decide a dónde redirigir y qué color de marca aplicar según
 * el usuario y su tienda.
 */
export default function Login() {
  const { login } = useAuth()
  const navigate = useNavigate()
  const [form, setForm] = useState({ email: '', password: '' })
  const [error, setError] = useState('')
  // Errores de validación por campo, solo al dar clic en "Iniciar sesión" — mismo patrón
  // que Usuarios/Roles/Categorías (no en vivo, ver el análisis de todos los módulos).
  const [fieldErrors, setFieldErrors] = useState({})
  const [loading, setLoading] = useState(false)
  const [capsLock, setCapsLock] = useState(false)
  const [maintenanceWindow, setMaintenanceWindow] = useState(null)
  const theme = useSeasonalTheme()
  // Acceso del SUPER_ADMIN durante una ventana activa: /login?admin muestra el formulario
  // (el backend igual rechaza a cualquier otro rol, ver MaintenanceWindowService). Sin ese
  // parámetro, todos ven solo la pantalla de mantenimiento.
  const adminMode = new URLSearchParams(useLocation().search).has('admin')
  const maintenanceActive = maintenanceWindow?.phase === 'ACTIVE'
  const showMaintenanceScreen = maintenanceActive && !adminMode

  // El login siempre es azul Nexora fijo, sin importar el color que haya quedado
  // aplicado de una sesión anterior con una tienda con color propio.
  useEffect(() => {
    applyDefaultBrand()
  }, [])

  // Aviso de mantenimiento (ver Maintenance.jsx, de plataforma — se ve igual sin importar
  // la tienda). Se revisa de nuevo cada MAINTENANCE_POLL_MS por si alguien se queda en esta
  // pantalla el tiempo suficiente para que la ventana cambie de fase (programada -> en
  // curso) o termine (el aviso debe desaparecer solo, sin recargar la página).
  useEffect(() => {
    let cancelled = false
    function load() {
      getPublicMaintenanceWindow()
        // `?? null`: el backend omite la clave `data` del JSON cuando no hay ninguna
        // ventana (en vez de mandar `"data":null`) — ver el mismo comentario en Maintenance.jsx.
        .then((r) => { if (!cancelled) setMaintenanceWindow(r.data.data ?? null) })
        .catch(() => {})
    }
    load()
    const interval = setInterval(load, MAINTENANCE_POLL_MS)
    return () => { cancelled = true; clearInterval(interval) }
  }, [])

  /**
   * Envía las credenciales al backend vía `AuthContext.login`. Si la autenticación
   * es exitosa, `AuthContext` guarda el usuario/token y aplica el color de marca que
   * corresponda (Nexora o el de la tienda del usuario); aquí solo se navega a la raíz.
   */
  async function handleSubmit(e) {
    e.preventDefault()
    // Validación local ANTES de llamar al backend — sin `type="email"`/`required` nativos
    // en los inputs (ver el JSX de abajo), así que esto es lo único que impide mandar
    // cualquiera de los dos campos vacío. Sin validar formato ni mostrar alerta aparte:
    // solo que estén llenos.
    const errors = {}
    if (!form.email.trim()) errors.email = tx('Escribe tu correo o teléfono')
    if (!form.password) errors.password = tx('La contraseña es obligatoria')
    if (Object.keys(errors).length > 0) {
      setFieldErrors(errors)
      setError('')
      return
    }
    setFieldErrors({})
    setError('')
    setLoading(true)
    try {
      // Se manda recortado (mismo valor que se validó arriba). Puede ser correo o
      // teléfono: el backend decide cuál es (AuthService#resolveLoginEmail).
      await login(form.email.trim(), form.password)
      navigate('/')
    } catch (err) {
      setError(err.response?.data?.message || tx('Error al iniciar sesión'))
    } finally {
      setLoading(false)
    }
  }

  // Pista junto a la etiqueta: si lo escrito parece correo o teléfono (solo informativa,
  // el backend es quien decide).
  const typed = form.email.trim()
  const kindTag = typed.includes('@')
    ? 'EMAIL'
    : typed && /^[\d\s()+-]+$/.test(typed) ? `TEL ${typed.replace(/\D/g, '').length}/10` : ''

  const checkCaps = (e) => setCapsLock(!!e.getModifierState?.('CapsLock'))

  return (
    <TicketPage theme={theme}>
      {maintenanceWindow && !showMaintenanceScreen && (
        <MaintenanceNotice maintenance={maintenanceWindow} active={maintenanceActive} theme={theme} />
      )}

      {showMaintenanceScreen ? <MaintenanceScreen endAt={maintenanceWindow.endAt} /> : (
        <Ticket theme={theme} title={tx('Punto de Venta')} subtitle={tx('SISTEMA DE PUNTO DE VENTA')} item={tx('Inicio de sesión')}>
          {/* Sin type="email" ni required nativos a propósito (ver handleSubmit): el globo
              del navegador se disparaba antes de que este formulario alcanzara a correr. */}
          <form onSubmit={handleSubmit} className="flex flex-col gap-3.5">
            <div>
              <div className="flex justify-between items-baseline mb-1.5">
                <label htmlFor="login-id" className="text-xs font-bold text-slate-800">{tx('CORREO O TELÉFONO')}</label>
                <span className="text-xs" style={{ color: theme.ink }}>{kindTag}</span>
              </div>
              <input
                id="login-id"
                type="text"
                className={`login-ticket-input font-sans ${fieldErrors.email ? 'has-error' : ''}`}
                placeholder={tx('admin@boutique.com o 5512345678')}
                autoComplete="username"
                value={form.email}
                onChange={(e) => setForm({ ...form, email: e.target.value })}
              />
              {fieldErrors.email
                ? <p className="font-sans text-red-700 text-[13px] mt-1.5">{fieldErrors.email}</p>
                : <p className="font-sans text-xs text-slate-500 mt-1.5">{tx('Ej. cliente@gmail.com, o tu teléfono de 10 dígitos')}</p>}
            </div>

            <div>
              <label htmlFor="login-password" className="block text-xs font-bold text-slate-800 mb-1.5">{tx('CONTRASEÑA')}</label>
              <PasswordInput
                id="login-password"
                className={`login-ticket-input font-sans ${fieldErrors.password ? 'has-error' : ''}`}
                placeholder="••••••••"
                autoComplete="current-password"
                value={form.password}
                onChange={(e) => setForm({ ...form, password: e.target.value })}
                onKeyUp={checkCaps}
                onKeyDown={checkCaps}
              />
              {fieldErrors.password && <p className="font-sans text-red-700 text-[13px] mt-1.5">{fieldErrors.password}</p>}
              {capsLock && <p className="font-sans text-amber-700 text-[13px] mt-1.5">{tx('Bloq Mayús está activado')}</p>}
            </div>

            {error && <TicketMessage>{error}</TicketMessage>}

            <TicketButton loading={loading} label={tx('INICIAR SESIÓN')} loadingLabel={tx('INICIANDO SESIÓN...')} />
            <Link to="/forgot-password" className="font-sans block text-center text-sm text-slate-600 hover:text-slate-900">
             {tx('¿Olvidaste tu contraseña?')}
            </Link>
          </form>
        </Ticket>
      )}
    </TicketPage>
  )
}
