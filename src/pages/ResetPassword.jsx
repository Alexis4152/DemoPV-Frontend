import { useState, useEffect } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { resetPassword } from '../api/auth'
import { applyDefaultBrand } from '../utils/theme'
import { useNotify } from '../context/NotifyContext'
import PasswordInput from '../components/PasswordInput'
import { useSeasonalTheme, TicketPage, Ticket, TicketButton, TicketMessage } from '../components/login/TicketLayout'
import { tx } from '../i18n'

/**
 * Pantalla pública "Restablecer contraseña": el destino del link que manda el correo de
 * recuperación (`?token=...`). Captura la nueva contraseña dos veces (para detectar
 * errores de tecleo) y se la manda al backend junto con el token. Usa el mismo ticket y
 * tema de temporada que Login (ver `components/login/TicketLayout.jsx`).
 *
 * El token es de un solo uso y vence a los 30 minutos (ver `AuthService` en el backend) —
 * un token inválido, ya usado, o vencido se muestra como el mismo error genérico que
 * devuelve el backend, con un link para pedir uno nuevo.
 */
export default function ResetPassword() {
  const { notify } = useNotify()
  const theme = useSeasonalTheme()
  const [searchParams] = useSearchParams()
  const navigate = useNavigate()
  const token = searchParams.get('token') ?? ''
  const [newPassword, setNewPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [loading, setLoading] = useState(false)
  const [success, setSuccess] = useState(false)
  const [error, setError] = useState('')
  // Solo al dar clic en "Restablecer contraseña" — mismo patrón que Login/Usuarios/Roles.
  const [fieldErrors, setFieldErrors] = useState({})

  useEffect(() => {
    applyDefaultBrand()
  }, [])

  async function handleSubmit(e) {
    e.preventDefault()
    // Sin `minLength`/`required` nativos en los inputs (ver el JSX de abajo) — esto es lo
    // único que valida antes de mandar la solicitud. Mismo límite que ResetPasswordRequest
    // en el backend (6-72 caracteres, 72 por el truncado silencioso de BCrypt).
    const errors = {}
    if (!newPassword) errors.newPassword = tx('La contraseña es obligatoria')
    else if (newPassword.length < 6) errors.newPassword = tx('La contraseña debe tener al menos 6 caracteres')
    else if (newPassword.length > 72) errors.newPassword = tx('La contraseña no puede tener más de 72 caracteres')
    if (!confirmPassword) errors.confirmPassword = tx('Confirma la contraseña')
    else if (newPassword && confirmPassword !== newPassword) errors.confirmPassword = tx('Las contraseñas no coinciden')
    if (Object.keys(errors).length > 0) {
      setFieldErrors(errors)
      setError('')
      notify(tx('Revisa los campos marcados en rojo'), 'error')
      return
    }
    setFieldErrors({})
    setError('')
    setLoading(true)
    try {
      await resetPassword(token, newPassword)
      setSuccess(true)
      setTimeout(() => navigate('/login'), 2000)
    } catch (err) {
      setError(err.response?.data?.message || tx('No se pudo restablecer la contraseña'))
    } finally {
      setLoading(false)
    }
  }

  return (
    <TicketPage theme={theme}>
      <Ticket theme={theme} title={tx('Nueva contraseña')} subtitle={tx('ELIGE TU NUEVA CONTRASEÑA')} item={tx('Nueva contraseña')}>
        {!token ? (
          <div className="flex flex-col gap-3.5">
            <TicketMessage>{tx('Este enlace no es válido. Solicita uno nuevo.')}</TicketMessage>
            <Link to="/forgot-password" className="font-sans block text-center text-sm font-semibold text-blue-700 hover:text-blue-900">
             {tx('Solicitar nuevo enlace')}
            </Link>
          </div>
        ) : success ? (
          <TicketMessage kind="success">{tx('Contraseña actualizada. Te llevamos a iniciar sesión...')}</TicketMessage>
        ) : (
          <form onSubmit={handleSubmit} className="flex flex-col gap-3.5">
            <div>
              <label htmlFor="reset-new" className="block text-xs font-bold text-slate-800 mb-1.5">{tx('NUEVA CONTRASEÑA')}</label>
              {/* Sin minLength/required nativos a propósito (ver handleSubmit). */}
              <PasswordInput
                id="reset-new"
                className={`login-ticket-input font-sans ${fieldErrors.newPassword ? 'has-error' : ''}`}
                placeholder="••••••••"
                autoComplete="new-password"
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
              />
              {fieldErrors.newPassword
                ? <p className="font-sans text-red-700 text-[13px] mt-1.5">{fieldErrors.newPassword}</p>
                : <p className="font-sans text-xs text-slate-500 mt-1.5">{tx('Mínimo 6 caracteres')}</p>}
            </div>
            <div>
              <label htmlFor="reset-confirm" className="block text-xs font-bold text-slate-800 mb-1.5">{tx('CONFIRMAR CONTRASEÑA')}</label>
              <PasswordInput
                id="reset-confirm"
                className={`login-ticket-input font-sans ${fieldErrors.confirmPassword ? 'has-error' : ''}`}
                placeholder="••••••••"
                autoComplete="new-password"
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
              />
              {fieldErrors.confirmPassword && <p className="font-sans text-red-700 text-[13px] mt-1.5">{fieldErrors.confirmPassword}</p>}
            </div>

            {error && <TicketMessage>{error}</TicketMessage>}

            <TicketButton loading={loading} label={tx('GUARDAR CONTRASEÑA')} loadingLabel={tx('GUARDANDO...')} />
            <Link to="/login" className="font-sans block text-center text-sm text-slate-600 hover:text-slate-900">
             {tx('Volver a iniciar sesión')}
            </Link>
          </form>
        )}
      </Ticket>
    </TicketPage>
  )
}
