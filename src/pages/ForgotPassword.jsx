import { useState, useEffect } from 'react'
import { Link } from 'react-router-dom'
import { forgotPassword } from '../api/auth'
import { applyDefaultBrand } from '../utils/theme'
import { useNotify } from '../context/NotifyContext'
import { useSeasonalTheme, TicketPage, Ticket, TicketButton, TicketMessage } from '../components/login/TicketLayout'
import { tx } from '../i18n'

// Mismo patrón simple que el resto de la app para validar formato de correo del lado del
// cliente — no reemplaza al @Email real del backend, solo adelanta el error más común.
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

/**
 * Pantalla pública "Olvidé mi contraseña": captura el correo del usuario y pide al
 * backend que envíe el link de recuperación. Igual que Login, no hay tienda conocida
 * todavía, así que siempre usa el azul Nexora fijo, con el mismo ticket y tema de
 * temporada del mes (ver `components/login/TicketLayout.jsx`).
 *
 * El backend responde siempre el mismo mensaje genérico exista o no el correo (para no
 * revelar qué correos están registrados) — esta pantalla simplemente lo muestra tal cual,
 * sin distinguir ambos casos.
 */
export default function ForgotPassword() {
  const { notify } = useNotify()
  const theme = useSeasonalTheme()
  const [email, setEmail] = useState('')
  const [loading, setLoading] = useState(false)
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  // Solo al dar clic en "Enviar enlace" — mismo patrón que Login/Usuarios/Roles.
  const [emailError, setEmailError] = useState('')

  useEffect(() => {
    applyDefaultBrand()
  }, [])

  async function handleSubmit(e) {
    e.preventDefault()
    // Sin type="email"/required nativos (ver el JSX de abajo) — esto es lo único que
    // valida antes de mandar la solicitud.
    if (!email.trim()) { setEmailError(tx('El correo es obligatorio')); notify(tx('Revisa los campos marcados en rojo'), 'error'); return }
    if (!EMAIL_RE.test(email.trim())) { setEmailError(tx('El correo no tiene un formato válido')); notify(tx('Revisa los campos marcados en rojo'), 'error'); return }
    setEmailError('')
    setError('')
    setMessage('')
    setLoading(true)
    try {
      const res = await forgotPassword(email)
      setMessage(res.data.message ?? tx('Si el correo está registrado, te enviamos un enlace para recuperar tu contraseña'))
    } catch (err) {
      setError(err.response?.data?.message || tx('No se pudo procesar la solicitud'))
    } finally {
      setLoading(false)
    }
  }

  return (
    <TicketPage theme={theme}>
      <Ticket theme={theme} title={tx('Recuperar contraseña')} subtitle={tx('TE ENVIAREMOS UN ENLACE A TU CORREO')} item={tx('Recuperar contraseña')}>
        {message ? (
          <div className="flex flex-col gap-3.5">
            <TicketMessage kind="success">{message}</TicketMessage>
            <Link to="/login" className="font-sans block text-center text-sm text-slate-600 hover:text-slate-900">
             {tx('Volver a iniciar sesión')}
            </Link>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="flex flex-col gap-3.5">
            <div>
              <label htmlFor="forgot-email" className="block text-xs font-bold text-slate-800 mb-1.5">{tx('CORREO ELECTRÓNICO')}</label>
              {/* Sin type="email"/required nativos a propósito (ver handleSubmit). */}
              <input
                id="forgot-email"
                type="text"
                className={`login-ticket-input font-sans ${emailError ? 'has-error' : ''}`}
                placeholder="admin@boutique.com"
                autoComplete="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
              />
              {emailError
                ? <p className="font-sans text-red-700 text-[13px] mt-1.5">{emailError}</p>
                : <p className="font-sans text-xs text-slate-500 mt-1.5">{tx('El correo con el que entras al sistema')}</p>}
            </div>

            {error && <TicketMessage>{error}</TicketMessage>}

            <TicketButton loading={loading} label={tx('ENVIAR ENLACE')} loadingLabel={tx('ENVIANDO...')} />
            <Link to="/login" className="font-sans block text-center text-sm text-slate-600 hover:text-slate-900">
             {tx('Volver a iniciar sesión')}
            </Link>
          </form>
        )}
      </Ticket>
    </TicketPage>
  )
}
