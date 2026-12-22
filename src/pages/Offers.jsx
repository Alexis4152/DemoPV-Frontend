import { useEffect, useState } from 'react'
import { getOffersPage, createOffer, updateOffer, deleteOffer, activateOffer } from '../api/offers'
import { getProducts } from '../api/products'
import { useNotify } from '../context/NotifyContext'
import { useAuth } from '../context/AuthContext'
import IconButton from '../components/IconButton'
import ModalCloseButton from '../components/ModalCloseButton'
import { PencilIcon, ArchiveIcon, CheckCircleIcon } from '../components/icons'
import { tx, LOCALE } from '../i18n'

// Campos de piezas: texto sin flechitas, pero solo aceptan dígitos (enteros).
const onlyDigits = (v) => v.replace(/\D/g, '')
// Precio: solo dígitos y un punto decimal (los decimales de más los marca la validación).
const onlyMoney = (v) => {
  const clean = v.replace(/[^\d.]/g, '')
  const dot = clean.indexOf('.')
  return dot === -1 ? clean : clean.slice(0, dot + 1) + clean.slice(dot + 1).replace(/\./g, '')
}
const MAX_MONEY = 9999999999.99
const fmtMoney = (n) => new Intl.NumberFormat(LOCALE, { style: 'currency', currency: 'MXN' }).format(n ?? 0)
const fmtDate = (d) => d ? new Date(d).toLocaleString(LOCALE, { dateStyle: 'short', timeStyle: 'short' }) : '—'
// `datetime-local` necesita "YYYY-MM-DDTHH:mm", sin segundos ni zona — y al revés al enviar.
const toLocalInput = (iso) => iso ? iso.slice(0, 16) : ''
const toIso = (local) => local ? `${local}:00` : null
// Ahora mismo en hora local, mismo formato "YYYY-MM-DDTHH:mm" que `datetime-local`.
const nowLocalInput = () => {
  const d = new Date()
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16)
}

const emptyForm = {
  name: '', buyQuantity: '2', payQuantity: '1', maxPromosPerSale: '',
  startsAt: '', endsAt: '', productIds: [],
  // Precio en oferta por producto (id -> texto capturado). Obligatorio para cada elegido.
  productPrices: {},
}
const EMPTY_FILTERS = { from: '', to: '', name: '', isActive: '' }
const PAGE_SIZES = [10, 20, 50, 100]

/**
 * Pantalla "Ofertas": CRUD de promociones "compra X paga Y" (2x1, 3x2, ...) — ver
 * `Offer.java`/`SaleService#applyOffer` en el backend para cómo se calcula al vender.
 * Visible para los roles con la sección `OFFERS`; crear/editar/desactivar requiere además
 * la acción OFFERS:CREATE/EDIT/DELETE (ver Roles.jsx) — sin ella, solo se ve la lista.
 *
 * Mismo patrón de pantalla que Categories.jsx (filtros con debounce, paginación
 * server-side, modal de alta/edición con Escape) — lo único propio de aquí es el
 * selector de productos (checklist con buscador) dentro del modal.
 */
export default function Offers() {
  const { notify, confirmDialog } = useNotify()
  const { hasAction } = useAuth()
  const canCreate = hasAction('OFFERS', 'CREATE')
  const canEdit = hasAction('OFFERS', 'EDIT')
  const canDelete = hasAction('OFFERS', 'DELETE')
  const [pageData, setPageData] = useState({ content: [], totalElements: 0, totalPages: 0 })
  const [filters, setFilters] = useState(EMPTY_FILTERS)
  const [page, setPage] = useState(0)
  const [size, setSize] = useState(20)
  const [showModal, setShowModal] = useState(false)
  const [editOffer, setEditOffer] = useState(null)
  const [form, setForm] = useState(emptyForm)
  const [products, setProducts] = useState([])
  const [productFilter, setProductFilter] = useState('')
  const [fieldErrors, setFieldErrors] = useState({})
  const [loading, setLoading] = useState(false)

  function load() {
    const params = {
      page,
      size,
      name: filters.name || undefined,
      isActive: filters.isActive || undefined,
      from: filters.from ? `${filters.from}T00:00:00` : undefined,
      to: filters.to ? `${filters.to}T23:59:59` : undefined,
    }
    getOffersPage(params).then((r) => setPageData(r.data.data ?? { content: [], totalElements: 0, totalPages: 0 }))
  }

  useEffect(() => {
    const t = setTimeout(load, 250)
    return () => clearTimeout(t)
  }, [page, size, filters])

  useEffect(() => {
    if (!showModal) return
    function onKeyDown(e) {
      if (e.key === 'Escape') setShowModal(false)
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [showModal])

  function setFilter(patch) {
    setFilters((prev) => ({ ...prev, ...patch }))
    setPage(0)
  }

  function handleClearFilters() {
    setFilters(EMPTY_FILTERS)
    setPage(0)
  }

  const hasFilters = filters.from || filters.to || filters.name || filters.isActive

  function openNew() {
    setEditOffer(null)
    setForm(emptyForm)
    setProductFilter('')
    setFieldErrors({})
    getProducts().then((r) => setProducts(r.data.data ?? []))
    setShowModal(true)
  }

  function openEdit(o) {
    setEditOffer(o)
    setForm({
      name: o.name,
      buyQuantity: String(o.buyQuantity),
      payQuantity: String(o.payQuantity),
      maxPromosPerSale: o.maxPromosPerSale != null ? String(o.maxPromosPerSale) : '',
      startsAt: toLocalInput(o.startsAt),
      endsAt: toLocalInput(o.endsAt),
      productIds: (o.products ?? []).map((p) => p.id),
      productPrices: Object.fromEntries(Object.entries(o.productPrices ?? {}).map(([id, price]) => [id, String(Number(price))])),
    })
    setProductFilter('')
    setFieldErrors({})
    getProducts().then((r) => setProducts(r.data.data ?? []))
    setShowModal(true)
  }

  function setProductPrice(id, raw) {
    setForm((prev) => ({ ...prev, productPrices: { ...prev.productPrices, [id]: onlyMoney(raw) } }))
  }

  /** Error del precio en oferta de un producto elegido, o null si está bien. */
  function priceError(id) {
    const raw = form.productPrices[id] ?? ''
    if (raw === '') return tx('Escribe el precio en oferta')
    const n = Number(raw)
    if (Number.isNaN(n) || n <= 0) return tx('Debe ser mayor a 0')
    if ((raw.split('.')[1] ?? '').length > 2) return tx('Máximo 2 decimales')
    if (n > MAX_MONEY) return tx('El máximo permitido es 9,999,999,999.99')
    // Igual o mayor al precio oficial, nunca menor; el back lo vuelve a validar.
    const official = products.find((p) => p.id === id)?.price
    if (official != null && n < Number(official)) return tx('Mínimo {0} (precio oficial)', fmtMoney(official))
    return null
  }

  function toggleProduct(id) {
    setForm((prev) => ({
      ...prev,
      productIds: prev.productIds.includes(id)
        ? prev.productIds.filter((pid) => pid !== id)
        : [...prev.productIds, id],
    }))
  }

  /**
   * Valida el formulario del lado del cliente, replicando las reglas de `OfferRequest` en
   * el backend (mismo texto de mensaje) — detecta el error ANTES de pedir confirmación.
   */
  function validateOfferForm() {
    const errors = {}
    if (!form.name.trim()) errors.name = tx('El nombre es obligatorio')
    else if (form.name.length > 150) errors.name = tx('El nombre no puede tener más de 150 caracteres')
    const buy = Number(form.buyQuantity)
    const pay = Number(form.payQuantity)
    if (form.buyQuantity === '') errors.buyQuantity = tx('Indica cuántas piezas se lleva')
    else if (!Number.isInteger(buy)) errors.buyQuantity = tx('Debe ser un número entero')
    else if (buy < 2) errors.buyQuantity = tx('Debe llevarse al menos 2 piezas')
    else if (buy > 1000) errors.buyQuantity = tx('Máximo 1000 piezas por promoción')
    if (form.payQuantity === '') errors.payQuantity = tx('Indica cuántas piezas paga')
    else if (!Number.isInteger(pay)) errors.payQuantity = tx('Debe ser un número entero')
    else if (pay < 1) errors.payQuantity = tx('Debe pagar al menos 1 pieza')
    else if (!errors.buyQuantity && pay >= buy) errors.payQuantity = tx('Lo que se paga debe ser menor a lo que se lleva')
    if (form.maxPromosPerSale !== '') {
      const max = Number(form.maxPromosPerSale)
      if (!Number.isInteger(max)) errors.maxPromosPerSale = tx('Debe ser un número entero')
      else if (max < 1) errors.maxPromosPerSale = tx('El límite debe ser al menos 1 (o déjalo vacío para no poner límite)')
      else if (max > 1000) errors.maxPromosPerSale = tx('El límite de promociones no puede ser mayor a 1000')
    }
    // Strings "YYYY-MM-DDTHH:mm" del mismo formato: se comparan bien como texto.
    // "Empieza" sí puede ser pasada (oferta que ya arrancó); "Termina" no — una oferta que
    // ya terminó no tiene caso guardarla.
    if (form.endsAt && form.endsAt < nowLocalInput()) errors.endsAt = tx('No puede ser anterior a la fecha y hora actual')
    else if (form.startsAt && form.endsAt && form.endsAt <= form.startsAt) errors.endsAt = tx('Debe terminar después de que empieza')
    if (form.productIds.length === 0) errors.productIds = tx('Elige al menos un producto')
    else if (form.productIds.some((id) => priceError(id))) errors.productPrices = tx('Escribe un precio en oferta válido para cada producto elegido')
    return errors
  }

  async function handleSave(e) {
    e.preventDefault()
    const validationErrors = validateOfferForm()
    if (Object.keys(validationErrors).length > 0) {
      setFieldErrors(validationErrors)
      notify(tx('Revisa los campos marcados en rojo'), 'error')
      return
    }
    const confirmMsg = editOffer
      ? tx('¿Deseas guardar los cambios de "{0}"?', form.name)
      : tx('¿Deseas crear la oferta "{0}"?', form.name)
    if (!(await confirmDialog(confirmMsg, { confirmText: editOffer ? tx('Guardar cambios') : tx('Crear'), danger: false }))) return
    setLoading(true)
    setFieldErrors({})
    const payload = {
      name: form.name,
      buyQuantity: Number(form.buyQuantity),
      payQuantity: Number(form.payQuantity),
      maxPromosPerSale: form.maxPromosPerSale ? Number(form.maxPromosPerSale) : null,
      startsAt: toIso(form.startsAt),
      endsAt: toIso(form.endsAt),
      productIds: form.productIds,
      productPrices: Object.fromEntries(form.productIds.map((id) => [id, Number(form.productPrices[id])])),
    }
    try {
      if (editOffer) await updateOffer(editOffer.id, payload)
      else await createOffer(payload)
      setShowModal(false)
      load()
      notify(editOffer ? tx('Oferta editada correctamente') : tx('Oferta agregada correctamente'), 'success')
    } catch (err) {
      // Errores ligados a un campo ({campo: mensaje}) van debajo de su input; los demás
      // (ej. un producto que ya no existe) solo en la notificación, con el mensaje real.
      const data = err.response?.data?.data
      if (data && typeof data === 'object' && !Array.isArray(data)) {
        setFieldErrors(data)
        notify(tx('Revisa los campos marcados en rojo'), 'error')
      } else {
        setFieldErrors({})
        notify(err.response?.data?.message ?? (editOffer ? tx('No se pudo guardar la oferta') : tx('No se pudo registrar la oferta')), 'error')
      }
    } finally { setLoading(false) }
  }

  async function handleDelete(o) {
    if (!(await confirmDialog(tx('¿Desactivar la oferta "{0}"? Las ventas ya hechas con esta oferta no se ven afectadas.', o.name), { confirmText: tx('Desactivar') }))) return
    await deleteOffer(o.id)
    load()
  }

  async function handleActivate(o) {
    if (!(await confirmDialog(tx('¿Reactivar la oferta "{0}"? Vuelve a aplicar en el Punto de Venta según su vigencia.', o.name), { confirmText: tx('Reactivar') }))) return
    try {
      await activateOffer(o.id)
      notify(tx('Oferta reactivada'), 'success')
      load()
    } catch (err) {
      notify(err.response?.data?.message || tx('No se pudo reactivar la oferta'), 'error')
    }
  }

  const offers = pageData.content ?? []
  const totalPages = pageData.totalPages ?? 0
  const totalElements = pageData.totalElements ?? 0
  const from = totalElements === 0 ? 0 : page * size + 1
  const to = Math.min(totalElements, page * size + offers.length)
  const visibleProducts = products.filter((p) => p.name.toLowerCase().includes(productFilter.trim().toLowerCase()))

  return (
    <div>
      <div className="flex flex-wrap items-center justify-between gap-2 mb-6">
        <h2 className="text-2xl font-bold text-gray-900">{tx('Ofertas')}</h2>
        {canCreate && <button className="btn-primary" onClick={openNew}>{tx('+ Nueva oferta')}</button>}
      </div>

      <div className="card mb-4 flex flex-wrap gap-3 items-end">
        <div className="w-36">
          <label className="text-xs font-medium text-gray-600 block mb-1">{tx('Desde')}</label>
          <input type="date" className="input" value={filters.from} onChange={(e) => setFilter({ from: e.target.value })} />
        </div>
        <div className="w-36">
          <label className="text-xs font-medium text-gray-600 block mb-1">{tx('Hasta')}</label>
          <input type="date" className="input" value={filters.to} onChange={(e) => setFilter({ to: e.target.value })} />
        </div>
        <div className="w-52">
          <label className="text-xs font-medium text-gray-600 block mb-1">{tx('Nombre')}</label>
          <input type="text" className="input" placeholder={tx('Nombre')} value={filters.name} onChange={(e) => setFilter({ name: e.target.value })} />
        </div>
        <div className="w-36">
          <label className="text-xs font-medium text-gray-600 block mb-1">{tx('Estado')}</label>
          <select className="input" value={filters.isActive} onChange={(e) => setFilter({ isActive: e.target.value })}>
            <option value="">{tx('Todos')}</option>
            <option value="true">{tx('Activa')}</option>
            <option value="false">{tx('Inactiva')}</option>
          </select>
        </div>
        {hasFilters && (
          <button type="button" className="btn-secondary text-sm" onClick={handleClearFilters}>{tx('Limpiar filtros')}</button>
        )}
      </div>

      <div className="card p-0 overflow-hidden">
        <div className="overflow-x-auto">
        <table className="w-full text-sm min-w-[720px]">
          <thead className="bg-gray-50 border-b border-gray-100">
            <tr>
              {[tx('Nombre'), tx('Promoción'), tx('Límite'), tx('Productos'), 'Vigencia', 'Estado', ''].map((h) => (
                <th key={h} className="text-left px-4 py-3 font-medium text-gray-600">{h}</th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-50">
            {offers.map((o) => (
              <tr key={o.id} className="hover:bg-gray-50">
                <td className="px-4 py-3 font-medium text-gray-900">{o.name}</td>
                <td className="px-4 py-3 text-gray-600">{tx('Lleva')}{' '}{o.buyQuantity}{tx(', paga')}{' '}{o.payQuantity}</td>
                <td className="px-4 py-3 text-gray-600">{o.maxPromosPerSale ?? tx('Sin límite')}</td>
                <td className="px-4 py-3 text-gray-600">{(o.products ?? []).length}{' '}{tx('producto(s)')}</td>
                <td className="px-4 py-3 text-gray-600 text-xs">
                  {o.startsAt || o.endsAt
                    ? `${o.startsAt ? fmtDate(o.startsAt) : tx('Siempre')} — ${o.endsAt ? fmtDate(o.endsAt) : tx('Indefinido')}`
                    : tx('Indefinida')}
                </td>
                <td className="px-4 py-3">
                  <span className={`text-xs font-medium px-2 py-1 rounded-full ${o.isActive ? 'bg-green-100 text-green-700' : 'bg-gray-100 text-gray-500'}`}>
                    {o.isActive ? tx('Activa') : tx('Inactiva')}
                  </span>
                </td>
                <td className="px-4 py-3">
                  <div className="flex gap-2">
                    {canEdit && (
                      <IconButton icon={PencilIcon} label={tx('Editar')} variant="primary" onClick={() => openEdit(o)} />
                    )}
                    {o.isActive && canDelete && (
                      <IconButton icon={ArchiveIcon} label={tx('Desactivar')} variant="danger" onClick={() => handleDelete(o)} />
                    )}
                    {!o.isActive && canEdit && (
                      <IconButton icon={CheckCircleIcon} label={tx('Reactivar')} variant="primary" onClick={() => handleActivate(o)} />
                    )}
                  </div>
                </td>
              </tr>
            ))}
            {offers.length === 0 && (
              <tr><td colSpan={7} className="px-4 py-8 text-center text-gray-400">{tx('Sin ofertas')}</td></tr>
            )}
          </tbody>
        </table>
        </div>

        <div className="flex flex-col sm:flex-row items-center justify-between gap-3 px-4 py-3 border-t border-gray-100 text-sm">
          <div className="flex items-center gap-2 text-gray-500">
            <span>{tx('Mostrar')}</span>
            <select
              className="input !w-auto py-1"
              value={size}
              onChange={(e) => { setSize(Number(e.target.value)); setPage(0) }}
            >
              {PAGE_SIZES.map((n) => <option key={n} value={n}>{n}</option>)}
            </select>
            <span>{tx('por página ·')}{' '}{totalElements === 0 ? tx('sin resultados') : tx('{0}–{1} de {2}', from, to, totalElements)}</span>
          </div>

          <div className="flex items-center gap-2">
            <button
              className="btn-secondary py-1 px-3 text-xs disabled:opacity-40"
              disabled={page === 0}
              onClick={() => setPage((p) => Math.max(0, p - 1))}
            >
             {tx('‹ Anterior')}
            </button>
            <span className="text-gray-500 text-xs">{tx('Página')}{' '}{totalPages === 0 ? 0 : page + 1}{' '}{tx('de')}{' '}{totalPages}</span>
            <button
              className="btn-secondary py-1 px-3 text-xs disabled:opacity-40"
              disabled={page + 1 >= totalPages}
              onClick={() => setPage((p) => p + 1)}
            >
             {tx('Siguiente ›')}
            </button>
          </div>
        </div>
      </div>

      {showModal && (
        <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50 p-4">
          <div className="relative bg-white rounded-xl shadow-xl w-full max-w-lg p-6 max-h-[90vh] overflow-y-auto">
            <ModalCloseButton onClick={() => setShowModal(false)} />
            <h3 className="text-lg font-bold mb-1 pr-8">{editOffer ? tx('Editar oferta') : tx('Nueva oferta')}</h3>
            <p className="text-xs text-gray-500 mb-4">{tx('La cantidad que captura el cajero en el Punto de Venta son piezas físicas — el sistema calcula solo cuántas promociones completas caben ahí.')}</p>
            <form onSubmit={handleSave} noValidate className="space-y-3">
              <div>
                <label className="text-xs font-medium text-gray-600">{tx('Nombre')}{' '}<span className={fieldErrors.name ? 'text-red-600' : ''}>*</span></label>
                <input className="input" autoFocus placeholder={tx('Ej. 2x1 playeras de verano')} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
                {fieldErrors.name && <p className="text-red-600 text-xs mt-1">{fieldErrors.name}</p>}
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="text-xs font-medium text-gray-600">{tx('Se lleva')}{' '}<span className={fieldErrors.buyQuantity ? 'text-red-600' : ''}>*</span></label>
                  <input type="text" inputMode="numeric" className="input" value={form.buyQuantity} onChange={(e) => setForm({ ...form, buyQuantity: onlyDigits(e.target.value) })} />
                  {fieldErrors.buyQuantity && <p className="text-red-600 text-xs mt-1">{fieldErrors.buyQuantity}</p>}
                </div>
                <div>
                  <label className="text-xs font-medium text-gray-600">{tx('Paga')}{' '}<span className={fieldErrors.payQuantity ? 'text-red-600' : ''}>*</span></label>
                  <input type="text" inputMode="numeric" className="input" value={form.payQuantity} onChange={(e) => setForm({ ...form, payQuantity: onlyDigits(e.target.value) })} />
                  {fieldErrors.payQuantity && <p className="text-red-600 text-xs mt-1">{fieldErrors.payQuantity}</p>}
                </div>
              </div>
              <p className="text-xs text-gray-400 -mt-2">
               {tx('Ej. 2x1 = se lleva 2, paga 1. 3x2 = se lleva 3, paga 2.')}
              </p>

              <div>
                <label className="text-xs font-medium text-gray-600">{tx('Límite de promociones por venta')}</label>
                <input type="text" inputMode="numeric" className="input" placeholder={tx('Sin límite')} value={form.maxPromosPerSale} onChange={(e) => setForm({ ...form, maxPromosPerSale: onlyDigits(e.target.value) })} />
                {fieldErrors.maxPromosPerSale && <p className="text-red-600 text-xs mt-1">{fieldErrors.maxPromosPerSale}</p>}
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="text-xs font-medium text-gray-600">{tx('Empieza')}</label>
                  <input type="datetime-local" className="input" value={form.startsAt} onChange={(e) => setForm({ ...form, startsAt: e.target.value })} />
                </div>
                <div>
                  <label className="text-xs font-medium text-gray-600">{tx('Termina')}</label>
                  <input type="datetime-local" className="input" value={form.endsAt} onChange={(e) => setForm({ ...form, endsAt: e.target.value })} />
                  {fieldErrors.endsAt && <p className="text-red-600 text-xs mt-1">{fieldErrors.endsAt}</p>}
                </div>
              </div>
              <p className="text-xs text-gray-400 -mt-2">{tx('Deja ambas en blanco para que la oferta quede activa indefinidamente.')}</p>

              <div>
                <label className="text-xs font-medium text-gray-600">{tx('Productos')}{' '}<span className={fieldErrors.productIds ? 'text-red-600' : ''}>*</span></label>
                <input
                  type="text"
                  className="input mb-1"
                  placeholder={tx('Buscar producto...')}
                  value={productFilter}
                  onChange={(e) => setProductFilter(e.target.value)}
                />
                <div className="border border-gray-200 rounded-lg max-h-60 overflow-y-auto divide-y divide-gray-50">
                  {visibleProducts.map((p) => (
                    <div key={p.id} className="flex items-center gap-2 px-3 py-2 text-sm hover:bg-gray-50">
                      <label className="flex flex-1 min-w-0 items-center gap-2 cursor-pointer">
                        <input type="checkbox" checked={form.productIds.includes(p.id)} onChange={() => toggleProduct(p.id)} />
                        <span className="flex-1 min-w-0 [overflow-wrap:anywhere]">
                          {p.name}
                          <span className="block text-xs text-gray-400">{tx('Precio oficial')}{' '}{fmtMoney(p.price)}</span>
                        </span>
                      </label>
                      {form.productIds.includes(p.id) && (
                        <div className="w-28 shrink-0">
                          <input
                            type="text" inputMode="decimal" placeholder={tx('Precio oferta')}
                            aria-label={tx('Precio en oferta de {0}', p.name)}
                            className={`input py-1 text-right ${fieldErrors.productPrices && priceError(p.id) ? '!border-red-400' : ''}`}
                            value={form.productPrices[p.id] ?? ''}
                            onChange={(e) => setProductPrice(p.id, e.target.value)}
                          />
                          {fieldErrors.productPrices && priceError(p.id) && <p className="text-red-600 text-[11px] mt-0.5 text-right">{priceError(p.id)}</p>}
                        </div>
                      )}
                    </div>
                  ))}
                  {visibleProducts.length === 0 && (
                    <p className="px-3 py-4 text-center text-xs text-gray-400">{tx('Sin productos que coincidan')}</p>
                  )}
                </div>
                <p className="text-xs text-gray-400 mt-1">{form.productIds.length}{' '}{tx('producto(s) elegido(s)')}</p>
                {fieldErrors.productIds && <p className="text-red-600 text-xs mt-1">{fieldErrors.productIds}</p>}
                {fieldErrors.productPrices && <p className="text-red-600 text-xs mt-1">{fieldErrors.productPrices}</p>}
                <p className="text-xs text-gray-400 mt-1">{tx('Las piezas que se pagan de cada promoción se cobran al precio en oferta; el precio oficial del producto no cambia.')}</p>
              </div>

              <div className="flex gap-2 justify-end pt-2">
                <button type="button" className="btn-secondary" onClick={() => setShowModal(false)}>{tx('Cancelar')}</button>
                <button type="submit" className="btn-primary" disabled={loading}>{loading ? tx('Guardando...') : tx('Guardar')}</button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  )
}
