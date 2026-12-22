import { useEffect, useMemo, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import {
  BarChart, Bar, LineChart, Line, XAxis, YAxis, Tooltip, ResponsiveContainer, CartesianGrid,
} from 'recharts'
import { getReportCatalog, getReportItem, exportReportItem } from '../api/reports'
import { useNotify } from '../context/NotifyContext'
import { openOrDownloadBlob, downloadBlob } from '../utils/downloadBlob'
import { toLocalDateStr, todayLocalDateStr } from '../utils/date'
import { fmtValue } from '../utils/reportFormat'
import { Pagination } from './cashcuts/common'
import { tx, txs } from '../i18n'
import {
  ReceiptIcon, TagIcon, ClipboardListIcon, ClockHistoryIcon, BoxesIcon, AlertTriangleIcon,
  CoinsIcon, WalletIcon, UsersIcon, TrendingUpIcon, CalendarRangeIcon, LandmarkIcon,
} from '../components/icons'

/**
 * Pantalla de "Reportes": un catálogo de reportes agrupados en un menú lateral
 * (Operación / Finanzas), cada uno con su periodo, filtros propios, indicadores, gráficas
 * y tabla de detalle — y exportación a CSV, Excel o PDF, exactamente lo que se ve en
 * pantalla.
 *
 * La organización (menú lateral por grupos, filtros de periodo, tarjetas de indicadores,
 * gráficas y tabla con exportación) sigue el mismo patrón que el módulo de reportes de
 * `nexora-hotel-frontend` — un catálogo declarativo que el backend describe y esta misma
 * pantalla sabe renderizar sin necesitar una pantalla distinta por reporte —, pero todo el
 * contenido (qué reportes hay, qué miden) es del propio POS: ventas, apartados,
 * inventario y cortes de caja, nunca reservaciones de hotel. El diseño (colores, tipografía,
 * componentes `.card`/`.input`/`.btn-*`) es el mismo del resto de la aplicación.
 *
 * El tipo de reporte activo y el rango de fechas viven en la URL (`?r=ventas&from=...`),
 * así que un enlace a un reporte específico se puede compartir o recargar sin perderlo.
 */

const ICONS = {
  ventas: ReceiptIcon, 'top-productos': TagIcon, 'ventas-categoria': TagIcon,
  apartados: ClipboardListIcon, 'apartados-pendientes': ClockHistoryIcon,
  'movimientos-inventario': BoxesIcon, 'stock-bajo': AlertTriangleIcon,
  ingresos: CoinsIcon, 'pagos-metodo': WalletIcon, vendedores: UsersIcon,
  rentabilidad: TrendingUpIcon, 'comparativo-anual': CalendarRangeIcon, 'cortes-caja': LandmarkIcon,
}

const FILTER_KEYS = ['status', 'method', 'movementType']

const STATUS_OPTIONS = {
  ventas: [['', tx('Todos los estados')], ['COMPLETED', tx('Completada')], ['REFUNDED', tx('Devuelta')], ['CANCELLED', tx('Cancelada')]],
  'cortes-caja': [['', tx('Todos los estados')], ['OPEN', tx('Abierto')], ['CLOSED', tx('Cerrado')]],
  apartados: [['', tx('Todos los estados')], ['PENDING', tx('Pendiente')], ['ACTIVE', tx('Activo')],
    ['COMPLETED', tx('Completado')], ['CANCELLED', tx('Cancelado')], ['EXPIRED', tx('Vencido')]],
}
const METHOD_OPTIONS = [['', tx('Todos los métodos')], ['CASH', tx('Efectivo')], ['CARD', tx('Tarjeta')], ['TRANSFER', tx('Transferencia')]]
const MOVEMENT_OPTIONS = [['', tx('Todos los tipos')], ['IN', tx('Entrada')], ['OUT', tx('Salida')], ['ADJUSTMENT', tx('Ajuste')], ['SALE', tx('Venta (salida)')]]

const TRANSLATED_COLS = new Set(['estado', 'metodo', 'tipo', 'rango'])

const FILTER_LABELS = { status: tx('Estado'), method: tx('Método de pago'), movementType: tx('Tipo de movimiento') }

function addDays(dateStr, days) {
  const d = new Date(`${dateStr}T00:00:00`)
  d.setDate(d.getDate() + days)
  return toLocalDateStr(d)
}

/** Periodos rápidos — mismos rangos que el resto de la app usa para filtrar por fecha. */
function presets(today) {
  const monthStart = `${today.slice(0, 7)}-01`
  const [y, m] = today.split('-').map(Number)
  const prevStart = toLocalDateStr(new Date(y, m - 2, 1))
  const prevEnd = addDays(monthStart, -1)
  return [
    [tx('Hoy'), today, today],
    [tx('7 días'), addDays(today, -6), today],
    [tx('Este mes'), monthStart, today],
    [tx('Mes anterior'), prevStart, prevEnd],
    [tx('30 días'), addDays(today, -29), today],
    [tx('90 días'), addDays(today, -89), today],
    [tx('Este año'), `${y}-01-01`, today],
  ]
}

export default function Reports() {
  const { notify } = useNotify()
  const today = todayLocalDateStr()
  const [params, setParams] = useSearchParams()
  const [catalog, setCatalog] = useState(null)
  const [report, setReport] = useState(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState(null)
  const [exporting, setExporting] = useState(null)
  // Página de la tabla (los reportes de registros se paginan en el servidor). Va ligada a
  // los filtros con los que se pidió: si cambian, se vuelve a la primera sin otra petición.
  const [paging, setPaging] = useState({ key: '', page: 0 })
  const [pageSize, setPageSize] = useState(50)

  const type = params.get('r') || catalog?.[0]?.type
  const info = catalog?.find((c) => c.type === type)
  const from = params.get('from') || `${today.slice(0, 7)}-01`
  const to = params.get('to') || today
  const filters = Object.fromEntries(FILTER_KEYS.map((k) => [k, params.get(k) || '']))
  const query = useMemo(() => {
    const q = info?.snapshot ? {} : { from, to }
    info?.filters.forEach((k) => { if (filters[k]) q[k] = filters[k] })
    return q
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [info, from, to, params])
  const queryKey = `${info?.type}|${JSON.stringify(query)}|${pageSize}`
  const page = paging.key === queryKey ? paging.page : 0

  useEffect(() => {
    getReportCatalog().then((r) => setCatalog(r.data.data)).catch(() => notify(tx('No se pudo cargar el catálogo de reportes'), 'error'))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    if (!info) return undefined
    let alive = true
    setLoading(true)
    setError(null)
    // page/size solo para la pantalla: la exportación (download) manda `query` y trae todo.
    getReportItem(info.type, { ...query, page, size: pageSize })
      .then((r) => { if (alive) setReport(r.data.data) })
      .catch((e) => { if (alive) { setError(e?.response?.data?.message || tx('No se pudo generar el reporte')); setReport(null) } })
      .finally(() => { if (alive) setLoading(false) })
    return () => { alive = false }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [queryKey, page])

  function update(changes) {
    const next = new URLSearchParams(params)
    Object.entries(changes).forEach(([k, v]) => (v ? next.set(k, v) : next.delete(k)))
    setParams(next, { replace: true })
  }

  function choose(t) {
    const next = new URLSearchParams()
    next.set('r', t)
    if (params.get('from')) next.set('from', from)
    if (params.get('to')) next.set('to', to)
    setParams(next, { replace: true })
  }

  /**
   * Exporta el reporte activo. Para PDF usa `openOrDownloadBlob` (igual que el PDF
   * combinado original) por el mismo motivo: en Safari de iOS la descarga directa de un
   * PDF no funciona, pero abrirlo en una pestaña nueva sí — desde ahí se guarda con el
   * botón nativo de Compartir. CSV/Excel no tienen ese problema (el navegador no sabe
   * mostrarlos, así que cualquier descarga directa funciona igual en todos lados).
   */
  async function download(format) {
    setExporting(format)
    try {
      if (format === 'pdf') {
        await openOrDownloadBlob(() => exportReportItem(info.type, format, query), `reporte-${info.type}.pdf`, 'application/pdf')
      } else {
        const res = await exportReportItem(info.type, format, query)
        const match = res.headers['content-disposition']?.match(/filename="?([^";]+)"?/)
        downloadBlob(res.data, match?.[1] || `reporte-${info.type}.${format}`)
      }
    } catch (e) {
      notify(tx('No se pudo exportar el reporte'), 'error')
    } finally {
      setExporting(null)
    }
  }

  if (catalog && catalog.length === 0) {
    return <p className="text-gray-500">{tx('Tu rol no incluye la consulta de reportes.')}</p>
  }

  const groups = (catalog || []).reduce((acc, c) => ({ ...acc, [c.group]: [...(acc[c.group] || []), c] }), {})

  return (
    <div>
      <div className="flex flex-wrap items-start justify-between gap-4 mb-6">
        <div>
          <h2 className="text-2xl font-bold text-gray-900">{tx('Reportes')}</h2>
          {info?.description && <p className="text-sm text-gray-500 mt-1 max-w-xl">{txs(info.description)}</p>}
        </div>
        {info && (
          <div className="flex gap-1 rounded-xl bg-white p-1 ring-1 ring-gray-200">
            {[['csv', 'CSV'], ['xlsx', 'Excel'], ['pdf', 'PDF']].map(([f, label]) => (
              <button key={f} onClick={() => download(f)} disabled={!!exporting || loading}
                className="inline-flex h-9 items-center gap-1.5 rounded-lg px-3 text-sm font-semibold text-gray-600 transition hover:bg-gray-100 disabled:opacity-50">
                {exporting === f ? '…' : label}
              </button>
            ))}
          </div>
        )}
      </div>

      <div className="grid gap-6 lg:grid-cols-[240px_minmax(0,1fr)]">
        <aside className="lg:sticky lg:top-6 lg:self-start">
          <label className="lg:hidden block mb-4">
            <span className="sr-only">{tx('Reporte')}</span>
            <select className="input" value={type || ''} onChange={(e) => choose(e.target.value)}>
              {Object.entries(groups).map(([g, items]) => (
                <optgroup key={g} label={txs(g)}>{items.map((c) => <option key={c.type} value={c.type}>{txs(c.title)}</option>)}</optgroup>
              ))}
            </select>
          </label>
          <nav className="hidden lg:block bg-white rounded-xl shadow-sm border border-gray-100 p-2" aria-label={tx('Reportes')}>
            {!catalog ? <p className="px-3 py-2 text-sm text-gray-400">{tx('Cargando…')}</p>
              : Object.entries(groups).map(([g, items]) => (
                <div key={g} className="mb-2 last:mb-0">
                  <p className="px-3 pb-1 pt-2 text-[11px] font-semibold uppercase tracking-wider text-gray-400">{txs(g)}</p>
                  {items.map((c) => {
                    const Icon = ICONS[c.type] || ReceiptIcon
                    const active = c.type === type
                    return (
                      <button key={c.type} onClick={() => choose(c.type)} aria-current={active ? 'page' : undefined}
                        className={`flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-sm transition ${active ? 'bg-purple-50 font-semibold text-purple-700' : 'text-gray-600 hover:bg-gray-100'}`}>
                        <Icon className="h-4 w-4 shrink-0" /> <span className="truncate">{txs(c.title)}</span>
                      </button>
                    )
                  })}
                </div>
              ))}
          </nav>
        </aside>

        <div className="min-w-0 space-y-6">
          {info && (
            <div className="card">
              {info.snapshot ? (
                <p className="flex items-center gap-2 text-sm text-gray-500">
                  <ClockHistoryIcon className="h-4 w-4 text-purple-500" />{' '}{tx('Muestra la situación en este momento; no depende de un periodo.')}
                </p>
              ) : (
                <>
                  <div className="-mx-1 flex gap-1 overflow-x-auto px-1 pb-1">
                    {presets(today).map(([label, f, t]) => {
                      const active = f === from && t === to
                      return (
                        <button key={label} onClick={() => update({ from: f, to: t })}
                          className={`whitespace-nowrap rounded-lg px-3 py-1.5 text-xs font-semibold transition ${active ? 'bg-gray-900 text-white' : 'bg-gray-100 text-gray-600 hover:bg-gray-200'}`}>
                          {label}
                        </button>
                      )
                    })}
                  </div>
                  {/* El rango de fechas vive en esta misma grilla que ESTADO/MÉTODO DE PAGO
                      (no junto a los botones de arriba): así siempre queda al mismo nivel que
                      el resto de los filtros, en vez de competir por espacio con los presets. */}
                  <div className="mt-3 grid gap-2 border-t border-gray-100 pt-3 sm:grid-cols-2 xl:grid-cols-4">
                    {/* Trae dos inputs de fecha (no uno solo, como ESTADO/MÉTODO DE PAGO) —
                        necesita el doble de ancho o se encima con la celda de al lado. */}
                    <label className="block sm:col-span-2">
                      <span className="mb-1 block text-[11px] font-semibold uppercase tracking-wider text-gray-400">{tx('Periodo')}</span>
                      <div className="flex items-center gap-2">
                        <input type="date" aria-label={tx('Desde')} className="input h-9 min-w-0 flex-1 py-1 text-sm" value={from} max={to}
                          onChange={(e) => e.target.value && update({ from: e.target.value })} />
                        <span className="shrink-0 text-gray-400">–</span>
                        <input type="date" aria-label={tx('Hasta')} className="input h-9 min-w-0 flex-1 py-1 text-sm" value={to} min={from}
                          onChange={(e) => e.target.value && update({ to: e.target.value })} />
                      </div>
                    </label>
                    {info.filters?.map((k) => (
                      <FilterSelect key={k} name={k} type={info.type} value={filters[k]} onChange={(v) => update({ [k]: v })} />
                    ))}
                  </div>
                </>
              )}
            </div>
          )}

          {error ? (
            <div className="card text-center py-10">
              <p className="text-gray-700 font-medium">{tx('No se pudo generar el reporte')}</p>
              <p className="text-sm text-gray-500 mt-1">{error}</p>
            </div>
          ) : !report || (loading && report.type !== info?.type) ? (
            <div className="card text-center py-10 text-gray-400 text-sm">{tx('Cargando…')}</div>
          ) : (
            <div className={`space-y-6 transition-opacity ${loading ? 'opacity-60' : ''}`}>
              <Metrics metrics={report.metrics} currency={report.currency} />
              {report.charts.length > 0 && <Charts charts={report.charts} />}
              <DataTable report={report} loading={loading}
                onPageChange={(p) => setPaging({ key: queryKey, page: p })}
                onSizeChange={(s) => setPageSize(s)} />
              {report.notes.length > 0 && (
                <ul className="space-y-1.5 rounded-xl bg-gray-100/70 p-4 text-xs text-gray-500">
                  {report.notes.map((n) => <li key={n}>· {n}</li>)}
                </ul>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}

function FilterSelect({ name, type, value, onChange }) {
  const options = name === 'status' ? STATUS_OPTIONS[type] : name === 'method' ? METHOD_OPTIONS : MOVEMENT_OPTIONS
  if (!options) return null
  return (
    <label className="block">
      <span className="mb-1 block text-[11px] font-semibold uppercase tracking-wider text-gray-400">{FILTER_LABELS[name]}</span>
      <select className="input h-9 py-1 text-sm" value={value} onChange={(e) => onChange(e.target.value)}>
        {options.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
      </select>
    </label>
  )
}

function Metrics({ metrics, currency }) {
  return (
    <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
      {metrics.map((m) => (
        <div key={m.key} className="card !p-5">
          <p className="text-sm text-gray-500">{txs(m.label)}</p>
          <p className={`mt-1 text-2xl font-bold tracking-tight ${m.format === 'money' && Number(m.value) < 0 ? 'text-red-600' : 'text-gray-900'}`}>
            {fmtValue(m.value, m.format, currency)}
          </p>
          {m.hint && <p className="mt-1.5 text-xs leading-snug text-gray-500">{txs(m.hint)}</p>}
        </div>
      ))}
    </div>
  )
}

// Colores de la gráfica desde las variables de tema: se ven bien en claro y en oscuro.
const TICK = { fontSize: 11, fill: 'rgb(var(--gray-500))' }
const TOOLTIP = { background: 'rgb(var(--tooltip-bg, 255 255 255))', border: '1px solid rgb(var(--gray-200))', borderRadius: 8, color: 'rgb(var(--gray-800))' }
const TOOLTIP_LABEL = { color: 'rgb(var(--gray-900))', fontWeight: 600 }

function Charts({ charts }) {
  return (
    <div className="grid gap-6 xl:grid-cols-2">
      {charts.map((c) => {
        const data = c.points.map((p) => {
          const row = { label: p.label }
          c.series.forEach((s, i) => { row[s] = Number(p.values[i] ?? 0) })
          return row
        })
        const barVertical = c.kind === 'bar' && data.length <= 8 && c.series.length === 1
        const wide = c.points.length > 10 || charts.length === 1
        return (
          <div key={c.key} className={`card ${wide ? 'xl:col-span-2' : ''}`}>
            <h3 className="font-semibold text-gray-800 mb-4">{txs(c.title)}</h3>
            <ResponsiveContainer width="100%" height={240}>
              {c.kind === 'line' ? (
                <LineChart data={data}>
                  <CartesianGrid strokeDasharray="3 3" stroke="rgb(var(--gray-200))" />
                  <XAxis dataKey="label" tick={TICK} />
                  <YAxis tick={TICK} />
                  <Tooltip formatter={(v) => fmtValue(v, c.format)} contentStyle={TOOLTIP} labelStyle={TOOLTIP_LABEL} cursor={{ fill: 'rgb(var(--gray-100))' }} />
                  {c.series.map((s) => (
                    <Line key={s} name={txs(s)} type="monotone" dataKey={s} stroke="rgb(var(--brand-600))" strokeWidth={2} dot={false} />
                  ))}
                </LineChart>
              ) : (
                <BarChart data={data} layout={barVertical ? 'vertical' : 'horizontal'}>
                  <CartesianGrid strokeDasharray="3 3" stroke="rgb(var(--gray-200))" />
                  {barVertical ? (
                    <>
                      <XAxis type="number" tick={TICK} />
                      <YAxis type="category" dataKey="label" tick={TICK} width={110} />
                    </>
                  ) : (
                    <>
                      <XAxis dataKey="label" tick={TICK} />
                      <YAxis tick={TICK} />
                    </>
                  )}
                  <Tooltip formatter={(v) => fmtValue(v, c.format)} contentStyle={TOOLTIP} labelStyle={TOOLTIP_LABEL} cursor={{ fill: 'rgb(var(--gray-100))' }} />
                  {c.series.map((s) => (
                    <Bar key={s} name={txs(s)} dataKey={s} fill="rgb(var(--brand-600))" radius={barVertical ? [0, 4, 4, 0] : [4, 4, 0, 0]} />
                  ))}
                </BarChart>
              )}
            </ResponsiveContainer>
          </div>
        )
      })}
    </div>
  )
}

/**
 * Tabla de detalle. Si el reporte viene paginado (`pageSize` > 0), muestra una página y el
 * pie con Anterior/Siguiente; ordenar por columna ordena solo la página visible, y el
 * renglón de "Total" suma la página (los indicadores de arriba son los de todo el periodo).
 */
function DataTable({ report, loading, onPageChange, onSizeChange }) {
  const [sort, setSort] = useState(null)
  useEffect(() => setSort(null), [report.type, report.page])
  const paginated = report.pageSize > 0
  const totalPages = paginated ? Math.ceil(report.totalRows / report.pageSize) : 1
  const multiPage = totalPages > 1
  const rows = useMemo(() => {
    if (!sort) return report.rows
    const col = report.columns.find((c) => c.key === sort.key)
    const numeric = col && ['money', 'count', 'number', 'percent'].includes(col.format)
    return [...report.rows].sort((a, b) => {
      const x = a[sort.key]
      const y = b[sort.key]
      if (x == null) return 1
      if (y == null) return -1
      const r = numeric ? Number(x) - Number(y) : String(x).localeCompare(String(y), 'es')
      return sort.dir === 'asc' ? r : -r
    })
  }, [report, sort])
  const totals = report.columns.map((c) => (c.format === 'money' ? report.rows.reduce((s, r) => s + (Number(r[c.key]) || 0), 0) : null))
  const showTotals = report.rows.length > 1 && totals.some((t) => t !== null) && !report.truncated
  const right = (c) => ['money', 'count', 'number', 'percent'].includes(c.format)

  return (
    <div className="card !p-0 overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-gray-100 px-5 py-4">
        <h3 className="font-semibold text-gray-800">{tx('Detalle')}</h3>
        <p className="text-xs text-gray-500">
          {report.truncated ? tx('Se muestran {0} de {1}: exporta para ver todos', report.rows.length, report.totalRows) : tx('{0} registro(s)', report.totalRows)}
        </p>
      </div>
      {report.rows.length === 0 && report.totalRows === 0 ? (
        <p className="p-10 text-center text-sm text-gray-500">{tx('Sin registros con estos filtros.')}</p>
      ) : (
        <div className="max-h-[560px] overflow-auto">
          <table className="w-full min-w-max text-sm">
            <thead className="sticky top-0 z-10 bg-gray-50/95 text-left text-[11px] uppercase tracking-wider text-gray-500 backdrop-blur">
              <tr>
                {report.columns.map((c) => (
                  <th key={c.key} className={`px-4 py-3 font-semibold ${right(c) ? 'text-right' : ''}`}>
                    <button className="inline-flex items-center gap-1 hover:text-gray-800"
                      onClick={() => setSort((s) => ({ key: c.key, dir: s?.key === c.key && s.dir === 'desc' ? 'asc' : 'desc' }))}>
                      {txs(c.label)}
                      {sort?.key === c.key && <span>{sort.dir === 'asc' ? '▲' : '▼'}</span>}
                    </button>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-50">
              {rows.map((r, i) => (
                <tr key={i} className="hover:bg-gray-50/70">
                  {report.columns.map((c) => (
                    <td key={c.key} className={`whitespace-nowrap px-4 py-2.5 text-gray-700 ${right(c) ? 'text-right tabular-nums' : ''} ${c.format === 'money' && Number(r[c.key]) < 0 ? 'text-red-600' : ''}`}>
                      <span className={c.format === 'text' ? 'block max-w-[260px] truncate' : ''} title={c.format === 'text' ? r[c.key] || '' : undefined}>
                        {TRANSLATED_COLS.has(c.key) ? txs(r[c.key]) : fmtValue(r[c.key], c.format, report.currency)}
                      </span>
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
            {showTotals && (
              <tfoot className="sticky bottom-0 bg-gray-50/95 font-semibold backdrop-blur">
                <tr>
                  {report.columns.map((c, i) => (
                    <td key={c.key} className={`whitespace-nowrap px-4 py-3 text-gray-800 ${right(c) ? 'text-right tabular-nums' : ''}`}>
                      {i === 0 ? (multiPage ? tx('Total de la página') : tx('Total')) : totals[i] !== null ? fmtValue(Math.round(totals[i] * 100) / 100, 'money', report.currency) : ''}
                    </td>
                  ))}
                </tr>
              </tfoot>
            )}
          </table>
        </div>
      )}
      {paginated && report.totalRows > 0 && (
        <div className={loading ? 'pointer-events-none opacity-60' : ''}>
          <Pagination page={report.page} size={report.pageSize} totalElements={report.totalRows}
            totalPages={totalPages} count={report.rows.length}
            onPageChange={onPageChange} onSizeChange={onSizeChange} />
        </div>
      )}
    </div>
  )
}
