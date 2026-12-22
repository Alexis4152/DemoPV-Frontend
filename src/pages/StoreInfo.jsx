import { useEffect, useState } from 'react'
import { useAuth } from '../context/AuthContext'
import { getTiendaInfo, updateTiendaInfo, updateTiendaCashClose, uploadTiendaLogo, removeTiendaLogo, getApartadosPromoPdf, getApartadosQrPng } from '../api/tiendas'
import { useNotify } from '../context/NotifyContext'
import { resolveMediaUrl } from '../utils/media'
import { openOrDownloadBlob } from '../utils/downloadBlob'
import defaultLogo from '../assets/logo.png'
import { tx, LOCALE } from '../i18n'

// Mismo límite que TiendaLogoService en el backend (ver ese archivo) — validarlo aquí
// también evita el viaje redondo al servidor solo para enterarse de que pesa de más.
const MAX_LOGO_MB = 3

// Mismos límites reales de columna que TiendaInfoRequest en el backend (ver ese archivo) —
// horario/redesSociales/notasAdicionales son TEXT sin límite de columna, su tope de 500 es
// solo de aplicación, igual que en ProductRequest.description. `horario` (y `telefono`,
// `paginaWeb`, `redesSociales`, la dirección) también se muestran en la vitrina pública de
// apartados (ver PublicApartar.jsx) — rfc/razonSocial/notasAdicionales no, son fiscales/
// internos.
const FIELDS = [
  { key: 'name', label: tx('Nombre de la tienda'), required: true, maxLength: 150 },
  { key: 'razonSocial', label: tx('Razón social'), maxLength: 200 },
  { key: 'rfc', label: 'RFC', maxLength: 20 },
  { key: 'telefono', label: tx('Teléfono'), maxLength: 30 },
  { key: 'paginaWeb', label: tx('Página web'), maxLength: 200 },
  { key: 'horario', label: tx('Horario de atención'), textarea: true, maxLength: 500 },
  { key: 'calle', label: tx('Calle'), maxLength: 200 },
  { key: 'colonia', label: tx('Colonia'), maxLength: 150 },
  { key: 'codigoPostal', label: tx('Código postal'), maxLength: 10 },
  { key: 'localidad', label: tx('Localidad'), maxLength: 150 },
  { key: 'estado', label: tx('Estado'), maxLength: 100 },
  { key: 'redesSociales', label: tx('Redes sociales'), textarea: true, maxLength: 500 },
  { key: 'notasAdicionales', label: tx('Otros datos'), textarea: true, maxLength: 500 },
]

const CONTACT_EMAIL_MAX = 150
const PUBLIC_SLUG_MAX = 80
const MONEY_MAX = 9999999999.99
const PERCENT_MAX = 100
const HOURS_MAX = 24
const money = (n) => n.toLocaleString(LOCALE, { minimumFractionDigits: 2 })

// Mismo patrón simple que el resto de la app para validar formato de correo del lado del
// cliente — no reemplaza al @Email real del backend, solo adelanta el error más común.
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

// Sin type="number"/type="email" nativos en ningún input de este formulario (ver el JSX
// de abajo) — así se evita el globo de validación del navegador y la potencia "e" que
// permite type="number"; estos sanitizan lo que se escribe en su lugar.
const sanitizeDecimalInput = (raw) => {
  let v = raw.replace(/[^0-9.]/g, '')
  const firstDot = v.indexOf('.')
  if (firstDot !== -1) v = v.slice(0, firstDot + 1) + v.slice(firstDot + 1).replace(/\./g, '')
  return v
}
const sanitizeIntegerInput = (raw) => raw.replace(/[^0-9]/g, '')

// Pestañas en las que se agrupa el formulario — puramente visual: las cuatro viven
// dentro del mismo <form>/`handleSave`, así que cambiar de pestaña nunca pierde lo
// escrito en otra, y "Guardar cambios" (fuera del contenido de la pestaña, siempre
// visible) manda todo el `form` junto sin importar cuál esté abierta.
const TABS = [
  { key: 'general', label: tx('General'), icon: '🏬' },
  { key: 'ventas', label: tx('Ventas'), icon: '💰' },
  { key: 'apartados', label: tx('Apartados'), icon: '🛍️' },
]

/**
 * Pantalla "Datos de la tienda": edita los datos fiscales y de contacto de la tienda del
 * usuario en sesión (razón social, RFC, teléfono, dirección, redes sociales, etc.) y el
 * logo que se muestra en el sidebar y en el ticket de venta. Solo la puede editar el
 * `ADMIN` de esa tienda (según el copy de la propia pantalla); el control de acceso a la
 * ruta ya lo resuelve `PrivateRoute`.
 *
 * La dirección se captura en 5 campos separados (calle, colonia, código postal, localidad,
 * estado) en vez de un solo campo de texto libre, porque el backend imprime cada uno en su
 * propia línea dentro del ticket PDF de venta.
 *
 * Al guardar el nombre de la tienda o el logo, se usa `patchTienda()` de `AuthContext`
 * para reflejar el cambio de inmediato en el sidebar sin recargar la página.
 */
export default function StoreInfo() {
  const { user, patchTienda, isSuperAdmin } = useAuth()
  const { notify, confirmDialog } = useNotify()
  const tiendaId = user?.tienda?.id

  const [form, setForm] = useState(null)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [uploadingLogo, setUploadingLogo] = useState(false)
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  // Solo al dar clic en "Guardar cambios" — mismo patrón que Usuarios/Roles/Categorías.
  const [fieldErrors, setFieldErrors] = useState({})
  const [downloadingPromo, setDownloadingPromo] = useState(false)
  const [downloadingQr, setDownloadingQr] = useState(false)
  const [activeTab, setActiveTab] = useState('general')
  // Cierre automático de caja: tiene su propio guardado (solo SUPER_ADMIN), aparte del formulario.
  const [cashClose, setCashClose] = useState('')
  const [cashCloseSaved, setCashCloseSaved] = useState('')
  const [savingCashClose, setSavingCashClose] = useState(false)

  // Carga los datos fiscales/de contacto actuales de la tienda para precargar el formulario.
  useEffect(() => {
    if (!tiendaId) return
    getTiendaInfo(tiendaId).then((r) => {
      const info = r.data.data
      setForm({
        name: info.tienda?.name || '',
        contactEmail: info.tienda?.contactEmail || '',
        razonSocial: info.razonSocial || '',
        rfc: info.rfc || '',
        telefono: info.telefono || '',
        paginaWeb: info.paginaWeb || '',
        horario: info.horario || '',
        calle: info.calle || '',
        colonia: info.colonia || '',
        codigoPostal: info.codigoPostal || '',
        localidad: info.localidad || '',
        estado: info.estado || '',
        redesSociales: info.redesSociales || '',
        notasAdicionales: info.notasAdicionales || '',
        maxDiscountAmount: info.tienda?.maxDiscountAmount ?? '',
        maxDiscountPercent: info.tienda?.maxDiscountPercent ?? '',
        cashierRefundMaxAmount: info.tienda?.cashierRefundMaxAmount ?? '',
        cashierRefundMaxDays: info.tienda?.cashierRefundMaxDays ?? '',
        apartadoRetentionPercent: info.tienda?.apartadoRetentionPercent ?? '',
        inventoryReportTime: info.tienda?.inventoryReportTime ?? '',
        apartadosEnabled: !!info.tienda?.apartadosEnabled,
        publicSlug: info.tienda?.publicSlug || '',
        maxApartadoDiscountAmount: info.tienda?.maxApartadoDiscountAmount ?? '',
        maxApartadoDiscountPercent: info.tienda?.maxApartadoDiscountPercent ?? '',
        defaultApartadoHours: info.tienda?.defaultApartadoHours ?? 24,
        dailySalesGoal: info.tienda?.dailySalesGoal ?? '',
        pollingIntervalSeconds: info.tienda?.pollingIntervalSeconds ?? 20,
        blindCashCount: info.tienda?.blindCashCount ?? false,
      })
      setCashClose(info.tienda?.cashCloseTime || '')
      setCashCloseSaved(info.tienda?.cashCloseTime || '')
    }).finally(() => setLoading(false))
  }, [tiendaId])

  /**
   * Guarda los datos fiscales/de contacto de la tienda. Solo el nombre (`form.name`) se
   * refleja de inmediato en `AuthContext` vía `patchTienda`, porque es el único de estos
   * campos que se muestra en el sidebar; el resto (RFC, dirección, etc.) solo se usa en
   * el ticket PDF y no necesita propagarse a la sesión en memoria.
   *
   * Pide confirmación explícita antes de guardar: estos datos van directo al ticket que
   * se le entrega al cliente, así que un error aquí no se nota hasta que ya se imprimió.
   *
   * Los límites de descuento (`maxDiscountAmount`/`maxDiscountPercent`) se reflejan de
   * inmediato en `AuthContext` igual que el nombre, porque el POS los lee de `user.tienda`
   * para validar los descuentos del cajero sin tener que volver a iniciar sesión.
   */
  async function handleSave(e) {
    e.preventDefault()
    // Valida que ningún campo supere su máximo real (mismos límites que TiendaInfoRequest
    // en el backend) ANTES de pedir confirmación — así el usuario ve el error de inmediato
    // en vez de confirmar y que lo rechace el backend.
    const errors = {}
    for (const f of FIELDS) {
      const value = form[f.key] || ''
      if (f.maxLength && value.length > f.maxLength) {
        errors[f.key] = tx('{0} no puede tener más de {1} caracteres', f.label, f.maxLength)
      }
    }
    if ((form.contactEmail || '').length > CONTACT_EMAIL_MAX) {
      errors.contactEmail = tx('El correo de contacto no puede tener más de {0} caracteres', CONTACT_EMAIL_MAX)
    } else if (form.contactEmail && !EMAIL_RE.test(form.contactEmail)) {
      errors.contactEmail = tx('El correo de contacto no es válido')
    }
    if ((form.publicSlug || '').length > PUBLIC_SLUG_MAX) {
      errors.publicSlug = tx('El enlace no puede tener más de {0} caracteres', PUBLIC_SLUG_MAX)
    }
    if (form.dailySalesGoal !== '' && Number(form.dailySalesGoal) > MONEY_MAX) {
      errors.dailySalesGoal = tx('El número es excesivamente grande — el máximo permitido es {0}', money(MONEY_MAX))
    }
    if (form.maxDiscountAmount !== '' && Number(form.maxDiscountAmount) > MONEY_MAX) {
      errors.maxDiscountAmount = tx('El número es excesivamente grande — el máximo permitido es {0}', money(MONEY_MAX))
    }
    if (form.maxDiscountPercent !== '' && Number(form.maxDiscountPercent) > PERCENT_MAX) {
      errors.maxDiscountPercent = tx('El porcentaje máximo de descuento no puede ser mayor a {0}', PERCENT_MAX)
    }
    if (form.cashierRefundMaxAmount !== '' && Number(form.cashierRefundMaxAmount) > MONEY_MAX) {
      errors.cashierRefundMaxAmount = tx('El número es excesivamente grande — el máximo permitido es {0}', money(MONEY_MAX))
    }
    if (form.cashierRefundMaxDays !== '' && Number(form.cashierRefundMaxDays) > 3650) {
      errors.cashierRefundMaxDays = tx('Los días no pueden ser más de 3650')
    }
    if (form.apartadoRetentionPercent !== '' && Number(form.apartadoRetentionPercent) > PERCENT_MAX) {
      errors.apartadoRetentionPercent = tx('El porcentaje de retención no puede ser mayor a {0}', PERCENT_MAX)
    }
    if (form.maxApartadoDiscountAmount !== '' && Number(form.maxApartadoDiscountAmount) > MONEY_MAX) {
      errors.maxApartadoDiscountAmount = tx('El número es excesivamente grande — el máximo permitido es {0}', money(MONEY_MAX))
    }
    if (form.maxApartadoDiscountPercent !== '' && Number(form.maxApartadoDiscountPercent) > PERCENT_MAX) {
      errors.maxApartadoDiscountPercent = tx('El porcentaje máximo de descuento de apartado no puede ser mayor a {0}', PERCENT_MAX)
    }
    if (form.apartadosEnabled) {
      if (form.defaultApartadoHours === '' || Number(form.defaultApartadoHours) < 1) {
        errors.defaultApartadoHours = tx('Las horas que dura un apartado deben ser al menos 1')
      } else if (Number(form.defaultApartadoHours) > HOURS_MAX) {
        errors.defaultApartadoHours = tx('Las horas que dura un apartado no pueden ser más de {0}', HOURS_MAX)
      }
    }
    if (Object.keys(errors).length > 0) {
      setFieldErrors(errors)
      notify(tx('Revisa los campos marcados en rojo'), 'error')
      return
    }
    setFieldErrors({})
    if (!(await confirmDialog(tx('¿Deseas guardar estos datos? Se usarán en el ticket de venta.'), { confirmText: tx('Guardar datos'), danger: false }))) return
    setSaving(true)
    setError('')
    setMessage('')
    try {
      const maxDiscountAmount = form.maxDiscountAmount === '' ? null : Number(form.maxDiscountAmount)
      const maxDiscountPercent = form.maxDiscountPercent === '' ? null : Number(form.maxDiscountPercent)
      const maxApartadoDiscountAmount = form.maxApartadoDiscountAmount === '' ? null : Number(form.maxApartadoDiscountAmount)
      const maxApartadoDiscountPercent = form.maxApartadoDiscountPercent === '' ? null : Number(form.maxApartadoDiscountPercent)
      const dailySalesGoal = form.dailySalesGoal === '' ? null : Number(form.dailySalesGoal)
      const pollingIntervalSeconds = Number(form.pollingIntervalSeconds) || 20
      const cashierRefundMaxAmount = form.cashierRefundMaxAmount === '' ? null : Number(form.cashierRefundMaxAmount)
      const cashierRefundMaxDays = form.cashierRefundMaxDays === '' ? null : Number(form.cashierRefundMaxDays)
      const apartadoRetentionPercent = form.apartadoRetentionPercent === '' ? null : Number(form.apartadoRetentionPercent)
      const res = await updateTiendaInfo(tiendaId, {
        ...form, maxDiscountAmount, maxDiscountPercent, maxApartadoDiscountAmount, maxApartadoDiscountPercent, dailySalesGoal, pollingIntervalSeconds,
        cashierRefundMaxAmount, cashierRefundMaxDays, apartadoRetentionPercent,
        inventoryReportTime: form.inventoryReportTime || null,
      })
      // El slug puede haber cambiado si lo dejaste en blanco (se autogenera) o si chocaba
      // con el de otra tienda (el backend lo hubiera rechazado antes de llegar aquí) — se
      // toma el que el backend confirmó, no lo que se escribió en el formulario.
      const savedSlug = res.data.data?.tienda?.publicSlug ?? form.publicSlug
      setForm((f) => ({ ...f, publicSlug: savedSlug }))
      patchTienda({
        name: form.name, maxDiscountAmount, maxDiscountPercent, cashierRefundMaxAmount, cashierRefundMaxDays, apartadoRetentionPercent,
        apartadosEnabled: form.apartadosEnabled, publicSlug: savedSlug,
        maxApartadoDiscountAmount, maxApartadoDiscountPercent, defaultApartadoHours: Number(form.defaultApartadoHours) || 24,
        dailySalesGoal, pollingIntervalSeconds, blindCashCount: form.blindCashCount,
      })
      setMessage(tx('Datos guardados'))
    } catch (err) {
      setError(err.response?.data?.message || tx('No se pudieron guardar los datos'))
    } finally {
      setSaving(false)
    }
  }

  // Sube el archivo de logo elegido y actualiza `AuthContext` con la nueva ruta para que
  // el sidebar/ticket lo reflejen sin recargar. Limpia el input file al terminar (éxito o
  // error) para permitir volver a seleccionar el mismo archivo si hace falta reintentar.
  async function handleLogoChange(e) {
    const file = e.target.files?.[0]
    if (!file) return
    if (file.size > MAX_LOGO_MB * 1024 * 1024) {
      setError(tx('El logo pesa demasiado — el máximo permitido es {0} MB', MAX_LOGO_MB))
      e.target.value = ''
      return
    }
    setUploadingLogo(true)
    setError('')
    setMessage('')
    try {
      const res = await uploadTiendaLogo(tiendaId, file)
      patchTienda({ logoPath: res.data.data.logoPath })
      setMessage(tx('Logo actualizado'))
    } catch (err) {
      setError(err.response?.data?.message || tx('No se pudo subir el logo'))
    } finally {
      setUploadingLogo(false)
      e.target.value = ''
    }
  }

  // Guarda la hora del cierre automático de caja de esta tienda (vacía = sin cierre automático).
  async function handleSaveCashClose() {
    const value = cashClose || null
    const ok = await confirmDialog(
      value
        ? tx('¿Cambiar el cierre automático de caja de esta tienda a las {0}? El siguiente cierre será la próxima vez que llegue esa hora.', value)
        : tx('¿Quitar el cierre automático de caja de esta tienda? Los cortes abiertos ya no se cerrarán solos ni saldrá el reporte de fin de día de las cajas que no lo hagan.'),
      { confirmText: value ? tx('Guardar hora') : tx('Quitar cierre automático'), danger: !value }
    )
    if (!ok) return
    setSavingCashClose(true)
    try {
      const res = await updateTiendaCashClose(tiendaId, value)
      const saved = res.data.data?.cashCloseTime || ''
      setCashClose(saved)
      setCashCloseSaved(saved)
      notify(value ? tx('Hora de cierre automático guardada') : tx('Se quitó el cierre automático de esta tienda'), 'success')
    } catch (err) {
      notify(err.response?.data?.message || tx('No se pudo guardar la hora de cierre'), 'error')
    } finally {
      setSavingCashClose(false)
    }
  }

  // Quita el logo personalizado de la tienda; a partir de aquí se vuelve a usar el logo
  // por default (de Nexora) tanto en el sidebar como en el ticket.
  async function handleRemoveLogo() {
    setUploadingLogo(true)
    setError('')
    setMessage('')
    try {
      await removeTiendaLogo(tiendaId)
      patchTienda({ logoPath: null })
      setMessage(tx('Se eliminó el logo, ahora se usa el logo por default'))
    } catch (err) {
      setError(err.response?.data?.message || tx('No se pudo eliminar el logo'))
    } finally {
      setUploadingLogo(false)
    }
  }

  /**
   * Descarga el PDF promocional de apartados (nombre de la tienda + QR a su vitrina
   * pública). Usa `openOrDownloadBlob` (ver ese archivo) en vez del patrón directo de
   * "blob + `<a download>`" porque ese no funciona en Safari de iOS — desde celular
   * abre el PDF en una pestaña nueva, desde donde se guarda con el botón nativo de
   * Compartir; en computadora dispara la descarga tal cual.
   *
   * Usa `form.publicSlug` tal como está en el campo de arriba, igual que "Copiar link":
   * si el admin lo cambió y no ha guardado, el QR va a apuntar a ese link sin guardar
   * todavía — hay que guardar primero para que el PDF quede con el link real.
   */
  async function handleDownloadPromoPdf() {
    setDownloadingPromo(true)
    try {
      const publicUrl = `${window.location.origin}/apartar/${form.publicSlug}`
      await openOrDownloadBlob(
        () => getApartadosPromoPdf(tiendaId, publicUrl),
        `apartados-${form.publicSlug}.pdf`,
        'application/pdf'
      )
    } catch (err) {
      notify(tx('No se pudo generar el PDF promocional'), 'error')
    } finally {
      setDownloadingPromo(false)
    }
  }

  /**
   * Descarga SOLO el código QR (sin el resto de la hoja) como imagen PNG independiente —
   * para quien quiera pegarlo en su propio diseño en vez de la hoja lista de arriba. Mismo
   * mecanismo de `openOrDownloadBlob` que `handleDownloadPromoPdf`, para que funcione
   * igual de bien desde cualquier dispositivo.
   */
  async function handleDownloadQr() {
    setDownloadingQr(true)
    try {
      const publicUrl = `${window.location.origin}/apartar/${form.publicSlug}`
      await openOrDownloadBlob(
        () => getApartadosQrPng(tiendaId, publicUrl),
        `qr-${form.publicSlug}.png`,
        'image/png'
      )
    } catch (err) {
      notify(tx('No se pudo generar el QR'), 'error')
    } finally {
      setDownloadingQr(false)
    }
  }

  if (loading || !form) return <p className="text-gray-400 text-sm">{tx('Cargando...')}</p>

  const logoSrc = resolveMediaUrl(user?.tienda?.logoPath) || defaultLogo

  return (
    <div className="max-w-2xl">
      <h1 className="text-2xl font-bold text-gray-900 mb-1">{tx('Datos de la tienda')}</h1>
      <p className="text-gray-500 text-sm mb-6">
       {tx('Información fiscal y de contacto de')}{' '}<span className="font-medium">{user?.tienda?.name}</span>{tx('. Solo la puede editar el administrador de esta tienda.')}
      </p>

      <div className="card mb-6">
        <p className="text-sm font-medium text-gray-700 mb-3">{tx('Logo')}</p>
        <div className="flex flex-wrap items-center gap-4">
          <img src={logoSrc} alt={tx('Logo de la tienda')} className="w-20 h-20 rounded-full object-cover border border-gray-200" />
          <div className="flex flex-col gap-2">
            <label className="btn-secondary text-sm cursor-pointer inline-block">
              {uploadingLogo ? tx('Subiendo...') : tx('Subir logo')}
              <input type="file" accept="image/png,image/jpeg,image/webp" className="hidden" onChange={handleLogoChange} disabled={uploadingLogo} />
            </label>
            {user?.tienda?.logoPath && (
              <button type="button" className="text-xs text-red-600 hover:underline text-left" onClick={handleRemoveLogo} disabled={uploadingLogo}>
               {tx('Quitar logo (usar el default)')}
              </button>
            )}
          </div>
        </div>
        <p className="text-xs text-gray-400 mt-3">{tx('PNG, JPG o WEBP, máximo')}{' '}{MAX_LOGO_MB}{' '}{tx('MB. Si no subes uno, se usa el logo de Nexora.')}</p>
      </div>

      {isSuperAdmin && (
        <div className="card mb-6">
          <p className="text-sm font-semibold text-gray-800">{tx('Cierre automático de caja')}</p>
          <p className="text-xs text-gray-500 mb-3">
           {tx('A esta hora se cierran los cortes de esta tienda que sigan abiertos y sale el reporte de fin de día de las cajas que no lo hicieron. Cada tienda tiene su propia hora y solo la ve el super admin. Déjala vacía para que esta tienda no tenga cierre automático.')}
          </p>
          <div className="flex flex-wrap items-end gap-3">
            <div>
              <label htmlFor="cash-close-time" className="block text-sm font-medium text-gray-700 mb-1">{tx('Hora de cierre')}</label>
              <input id="cash-close-time" type="time" className="input" value={cashClose} onChange={(e) => setCashClose(e.target.value)} />
            </div>
            {cashClose && (
              <button type="button" className="text-xs text-red-600 hover:underline mb-3" onClick={() => setCashClose('')} disabled={savingCashClose}>
               {tx('Sin cierre automático')}
              </button>
            )}
            <button type="button" className="btn-primary" onClick={handleSaveCashClose} disabled={savingCashClose || cashClose === cashCloseSaved}>
              {savingCashClose ? tx('Guardando...') : tx('Guardar hora')}
            </button>
          </div>
          <p className="text-xs text-gray-400 mt-3">
            {cashCloseSaved ? tx('Se cierra todos los días a las {0}.', cashCloseSaved) : tx('Esta tienda no tiene cierre automático.')}{' '}{tx('Si el servidor estaba apagado a esa hora, se cierra al volver (hasta 2 horas después). Lo que pasa antes de las 4:00 a. m. cuenta para el día anterior.')}
          </p>
        </div>
      )}

      <div className="border-b border-gray-200 mb-6 flex gap-6 flex-wrap">
        {TABS.map((t) => (
          <button
            key={t.key}
            type="button"
            onClick={() => setActiveTab(t.key)}
            className={`pb-3 text-sm font-medium whitespace-nowrap border-b-2 -mb-px transition-colors ${
              activeTab === t.key ? 'border-purple-600 text-purple-700' : 'border-transparent text-gray-500 hover:text-gray-700'
            }`}
          >
            {t.icon} {t.label}
          </button>
        ))}
      </div>

      <form onSubmit={handleSave} className="card space-y-4">
        {activeTab === 'general' && (
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          {FIELDS.map((f) => (
            <div key={f.key} className={f.textarea ? 'sm:col-span-2' : ''}>
              <label className="block text-sm font-medium text-gray-700 mb-1">{f.label}</label>
              {f.textarea ? (
                <textarea
                  className="input"
                  rows={2}
                  value={form[f.key]}
                  onChange={(e) => setForm({ ...form, [f.key]: e.target.value })}
                />
              ) : (
                <input
                  type="text"
                  className="input"
                  value={form[f.key]}
                  required={f.required}
                  onChange={(e) => setForm({ ...form, [f.key]: e.target.value })}
                />
              )}
              {fieldErrors[f.key] && <p className="text-red-600 text-xs mt-1">{fieldErrors[f.key]}</p>}
            </div>
          ))}
        </div>
        )}

        {activeTab === 'general' && (
        <div className="border-t border-gray-100 pt-4">
          <label className="block text-sm font-medium text-gray-700 mb-1">{tx('Correo de contacto')}</label>
          {/* Sin type="email" nativo a propósito (ver handleSave). */}
          <input
            type="text"
            className="input sm:max-w-md"
            placeholder={tx('ej. contacto@tunegocio.com')}
            value={form.contactEmail}
            onChange={(e) => setForm({ ...form, contactEmail: e.target.value })}
          />
          {fieldErrors.contactEmail && <p className="text-red-600 text-xs mt-1">{fieldErrors.contactEmail}</p>}
          <p className="text-xs text-gray-400 mt-1">
           {tx('Los tickets y avisos por correo de tu tienda siguen saliendo desde la cuenta del sistema, pero si un cliente le da "Responder", le llega a este correo en vez de a la cuenta general — déjalo en blanco si no quieres que tus clientes puedan contestarte por correo.')}
          </p>
        </div>
        )}

        {activeTab === 'ventas' && (
        <>
        <div>
          <label className="flex items-center gap-2 cursor-pointer">
            <input
              type="checkbox"
              checked={form.blindCashCount}
              onChange={(e) => setForm({ ...form, blindCashCount: e.target.checked })}
            />
            <span className="text-sm font-semibold text-gray-800">{tx('Conteo ciego al cerrar corte')}</span>
          </label>
          <p className="text-xs text-gray-500 mt-1 mb-1">
           {tx('El cajero no ve el efectivo esperado ni sus ventas en efectivo mientras su corte está abierto: cuenta el efectivo, cierra y solo entonces ve si cuadró. Así no puede ajustar su conteo para que coincida. Los administradores y supervisores siempre ven todo.')}
          </p>
        </div>

        <div className="border-t border-gray-100 pt-4">
          <p className="text-sm font-semibold text-gray-800">{tx('Meta de venta diaria')}</p>
          <p className="text-xs text-gray-500 mb-3">
           {tx('El Dashboard muestra la venta del día contra esta meta, con el % de avance. Déjala en blanco para que el Dashboard solo muestre la venta del día, sin porcentaje.')}
          </p>
          <div className="max-w-xs">
            <label className="block text-sm font-medium text-gray-700 mb-1">{tx('Meta diaria ($)')}</label>
            {/* Sin type="number" nativo a propósito (ver handleSave). */}
            <input
              type="text" inputMode="decimal"
              className="input" placeholder={tx('Sin definir')}
              value={form.dailySalesGoal}
              onChange={(e) => setForm({ ...form, dailySalesGoal: sanitizeDecimalInput(e.target.value) })}
            />
            {fieldErrors.dailySalesGoal && <p className="text-red-600 text-xs mt-1">{fieldErrors.dailySalesGoal}</p>}
          </div>
        </div>

        <div className="border-t border-gray-100 pt-4">
          <p className="text-sm font-semibold text-gray-800">{tx('Límite de descuento en ventas')}</p>
          <p className="text-xs text-gray-500 mb-3">
           {tx('Por seguridad, el Punto de Venta')}{' '}<span className="font-medium">{tx('no permite ningún descuento')}</span>{' '}{tx('hasta que definas al menos uno de estos dos límites — así evitas que un cajero deje un producto prácticamente gratis. Si defines los dos, ningún descuento por producto podrá superar cualquiera de los dos.')}
          </p>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">{tx('Monto máximo de descuento ($)')}</label>
              {/* Sin type="number" nativo a propósito (ver handleSave). */}
              <input
                type="text" inputMode="decimal"
                className="input" placeholder={tx('Sin definir (descuentos deshabilitados)')}
                value={form.maxDiscountAmount}
                onChange={(e) => setForm({ ...form, maxDiscountAmount: sanitizeDecimalInput(e.target.value) })}
              />
              {fieldErrors.maxDiscountAmount && <p className="text-red-600 text-xs mt-1">{fieldErrors.maxDiscountAmount}</p>}
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">{tx('Porcentaje máximo de descuento (%)')}</label>
              {/* Sin type="number" nativo a propósito (ver handleSave). */}
              <input
                type="text" inputMode="numeric"
                className="input" placeholder={tx('Sin definir (descuentos deshabilitados)')}
                value={form.maxDiscountPercent}
                onChange={(e) => setForm({ ...form, maxDiscountPercent: sanitizeIntegerInput(e.target.value) })}
              />
              {fieldErrors.maxDiscountPercent && <p className="text-red-600 text-xs mt-1">{fieldErrors.maxDiscountPercent}</p>}
            </div>
          </div>
        </div>

        <div className="mt-6">
          <p className="text-sm font-semibold text-gray-800">{tx('Reporte diario de inventario')}</p>
          <p className="text-xs text-gray-500 mb-3">
           {tx('Todos los días a esta hora se manda al correo del supervisor un Excel con los productos y sus piezas actuales, y los anticipos sobre pedido por entregar. Déjalo vacío para no enviarlo.')}
          </p>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label htmlFor="inventory-report-time" className="block text-sm font-medium text-gray-700 mb-1">{tx('Hora de envío')}</label>
              <input
                id="inventory-report-time" type="time" className="input"
                value={form.inventoryReportTime}
                onChange={(e) => setForm({ ...form, inventoryReportTime: e.target.value })}
              />
              {fieldErrors.inventoryReportTime && <p className="text-red-600 text-xs mt-1">{fieldErrors.inventoryReportTime}</p>}
            </div>
          </div>
        </div>

        <div className="mt-6">
          <p className="text-sm font-semibold text-gray-800">{tx('Devoluciones que puede hacer un cajero')}</p>
          <p className="text-xs text-gray-500 mb-3">
           {tx('Por encima de cualquiera de estos límites, la devolución solo la puede registrar un administrador o supervisor. Déjalos vacíos para no poner límite.')}
          </p>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">{tx('Monto máximo por devolución ($)')}</label>
              <input
                type="text" inputMode="decimal"
                className="input" placeholder={tx('Sin límite')}
                value={form.cashierRefundMaxAmount}
                onChange={(e) => setForm({ ...form, cashierRefundMaxAmount: sanitizeDecimalInput(e.target.value) })}
              />
              {fieldErrors.cashierRefundMaxAmount && <p className="text-red-600 text-xs mt-1">{fieldErrors.cashierRefundMaxAmount}</p>}
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">{tx('Antigüedad máxima de la venta (días)')}</label>
              <input
                type="text" inputMode="numeric"
                className="input" placeholder={tx('Sin límite')}
                value={form.cashierRefundMaxDays}
                onChange={(e) => setForm({ ...form, cashierRefundMaxDays: sanitizeIntegerInput(e.target.value) })}
              />
              {fieldErrors.cashierRefundMaxDays && <p className="text-red-600 text-xs mt-1">{fieldErrors.cashierRefundMaxDays}</p>}
            </div>
          </div>
        </div>

        <div className="mt-6">
          <p className="text-sm font-semibold text-gray-800">{tx('Apartados con anticipo: anticipo mínimo no reembolsable')}</p>
          <p className="text-xs text-gray-500 mb-3">
           {tx('Porcentaje del total del apartado que el cliente debe dejar como mínimo de anticipo, y que la tienda retiene si cancela o devuelve por cambio de opinión; lo demás que haya pagado se le devuelve. Se imprime en el ticket del anticipo y aplica a los apartados registrados desde que lo guardes. Si el producto está defectuoso, un administrador o supervisor devuelve todo. Vacío: sin mínimo, y lo pagado a cuenta no se devuelve.')}
          </p>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">{tx('Anticipo mínimo y no reembolsable (%)')}</label>
              <input
                type="text" inputMode="decimal"
                className="input" placeholder={tx('No se devuelve lo pagado a cuenta')}
                value={form.apartadoRetentionPercent}
                onChange={(e) => setForm({ ...form, apartadoRetentionPercent: sanitizeDecimalInput(e.target.value) })}
              />
              {fieldErrors.apartadoRetentionPercent && <p className="text-red-600 text-xs mt-1">{fieldErrors.apartadoRetentionPercent}</p>}
            </div>
          </div>
        </div>
        </>
        )}

        {activeTab === 'apartados' && (
        <div>
          <label className="flex items-center gap-2 cursor-pointer mb-1">
            <input
              type="checkbox"
              checked={form.apartadosEnabled}
              onChange={(e) => setForm({ ...form, apartadosEnabled: e.target.checked })}
            />
            <span className="text-sm font-semibold text-gray-800">{tx('Habilitar tienda pública de apartados')}</span>
          </label>
          <p className="text-xs text-gray-500 mb-3">
           {tx('Publica un catálogo que cualquier cliente puede ver y usar para apartar productos, sin necesitar cuenta ni contraseña — el apartado queda pendiente hasta que lo confirmes en la sección "Apartados".')}
          </p>

          {form.apartadosEnabled && (
            <div className="space-y-4 bg-gray-50 rounded-lg p-4">
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">{tx('Enlace de tu tienda')}</label>
                <div className="flex gap-2">
                  <input
                    type="text" className="input" placeholder={tx('se genera solo si lo dejas en blanco')}
                    value={form.publicSlug}
                    onChange={(e) => setForm({ ...form, publicSlug: e.target.value })}
                  />
                  <button
                    type="button" className="btn-secondary text-sm whitespace-nowrap"
                    onClick={() => {
                      navigator.clipboard?.writeText(`${window.location.origin}/apartar/${form.publicSlug}`)
                    }}
                    disabled={!form.publicSlug}
                  >
                   {tx('Copiar link')}
                  </button>
                  {/* Abre el slug YA GUARDADO (user.tienda), no el del campo: un slug escrito y
                      sin guardar todavía no existe en el backend y la página pública daría 404. */}
                  <button
                    type="button" className="btn-secondary text-sm whitespace-nowrap"
                    onClick={() => window.open(`/apartar/${user.tienda.publicSlug}`, '_blank', 'noopener')}
                    disabled={!user?.tienda?.apartadosEnabled || !user?.tienda?.publicSlug}
                    title={user?.tienda?.apartadosEnabled && user?.tienda?.publicSlug ? tx('Abrir la tienda pública en otra pestaña') : tx('Guarda los cambios primero')}
                  >
                   {tx('Abrir tienda en línea ↗')}
                  </button>
                </div>
                {fieldErrors.publicSlug && <p className="text-red-600 text-xs mt-1">{fieldErrors.publicSlug}</p>}
                {form.publicSlug && (
                  <p className="text-xs text-gray-400 mt-1 break-all">{window.location.origin}{tx('/apartar/')}{form.publicSlug}</p>
                )}
                <div className="flex flex-wrap gap-2 mt-2">
                  <button
                    type="button" className="btn-secondary text-sm"
                    onClick={handleDownloadPromoPdf}
                    disabled={!form.publicSlug || downloadingPromo}
                  >
                    {downloadingPromo ? tx('Generando...') : tx('📄 Descargar PDF promocional')}
                  </button>
                  <button
                    type="button" className="btn-secondary text-sm"
                    onClick={handleDownloadQr}
                    disabled={!form.publicSlug || downloadingQr}
                  >
                    {downloadingQr ? tx('Generando...') : tx('🔳 Descargar QR')}
                  </button>
                </div>
                <p className="text-xs text-gray-400 mt-1">
                 {tx('El PDF trae una hoja con el nombre de tu tienda y el QR, lista para imprimir o compartir; el QR solo es la imagen sola, por si la quieres pegar en tu propio diseño. Ambos funcionan igual desde celular o computadora.')}
                </p>
              </div>

              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">{tx('Horas que dura un apartado')}</label>
                {/* Sin type="number" nativo a propósito (ver handleSave). */}
                <input
                  type="text" inputMode="numeric" className="input sm:max-w-[160px]"
                  value={form.defaultApartadoHours}
                  onChange={(e) => setForm({ ...form, defaultApartadoHours: sanitizeIntegerInput(e.target.value) })}
                />
                {fieldErrors.defaultApartadoHours && <p className="text-red-600 text-xs mt-1">{fieldErrors.defaultApartadoHours}</p>}
                <p className="text-xs text-gray-400 mt-1">{tx('A partir de que lo confirmes (no de cuando el cliente lo solicita) — si no lo recoge a tiempo, el producto vuelve solo al inventario.')}</p>
              </div>

              <div>
                <p className="text-sm font-medium text-gray-700 mb-1">{tx('Límite de descuento al confirmar un apartado')}</p>
                <p className="text-xs text-gray-500 mb-3">
                 {tx('Independiente del límite de venta física de arriba — el cliente nunca elige su propio descuento, solo tú al confirmar el apartado.')}
                </p>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-1">{tx('Monto máximo ($)')}</label>
                    {/* Sin type="number" nativo a propósito (ver handleSave). */}
                    <input
                      type="text" inputMode="decimal" className="input" placeholder={tx('Sin definir (deshabilitado)')}
                      value={form.maxApartadoDiscountAmount}
                      onChange={(e) => setForm({ ...form, maxApartadoDiscountAmount: sanitizeDecimalInput(e.target.value) })}
                    />
                    {fieldErrors.maxApartadoDiscountAmount && <p className="text-red-600 text-xs mt-1">{fieldErrors.maxApartadoDiscountAmount}</p>}
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-1">{tx('Porcentaje máximo (%)')}</label>
                    <input
                      type="text" inputMode="numeric" className="input" placeholder={tx('Sin definir (deshabilitado)')}
                      value={form.maxApartadoDiscountPercent}
                      onChange={(e) => setForm({ ...form, maxApartadoDiscountPercent: sanitizeIntegerInput(e.target.value) })}
                    />
                    {fieldErrors.maxApartadoDiscountPercent && <p className="text-red-600 text-xs mt-1">{fieldErrors.maxApartadoDiscountPercent}</p>}
                  </div>
                </div>
              </div>
            </div>
          )}
        </div>
        )}

        {error && (
          <div className="bg-red-50 border border-red-200 text-red-700 text-sm rounded-lg px-4 py-3">{error}</div>
        )}
        {message && (
          <div className="bg-green-50 border border-green-200 text-green-700 text-sm rounded-lg px-4 py-3">{message}</div>
        )}

        <div className="flex items-center gap-3">
          <button className="btn-primary" disabled={saving}>
            {saving ? tx('Guardando...') : tx('Guardar cambios')}
          </button>
          <p className="text-xs text-gray-400">{tx('Guarda lo de las 3 pestañas juntas, sin importar cuál esté abierta.')}</p>
        </div>
      </form>
    </div>
  )
}
