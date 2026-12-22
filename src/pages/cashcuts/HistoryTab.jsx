import { useEffect, useState } from 'react'
import { getCashCutCashiers, getCashCutMovements, getCashCutSummary, getCashCuts, downloadDayReportExcel, resendDayReport } from '../../api/cashCuts'
import { getCashPeople } from '../../api/cashRegisters'
import { useNotify } from '../../context/NotifyContext'
import { useAuth } from '../../context/AuthContext'
import ResolveArqueoModal, { ARQUEO_RESOLUTION_LABELS } from './ResolveArqueoModal'
import IconButton from '../../components/IconButton'
import { DownloadIcon, EyeIcon, SendIcon } from '../../components/icons'
import { resolveMediaUrl } from '../../utils/media'
import { CountBadge, Modal, Pagination, SummaryRow, fmt, fmtDate } from './common'
import CutMovementsTable from './CutMovementsTable'
import useTableSort from '../../hooks/useTableSort'
import SortableTh from '../../components/SortableTh'
import { tx } from '../../i18n'

const EMPTY_FILTERS = { from: '', to: '', status: '', userId: '', arqueoStatus: '' }

// Un corte cerrado sin `closedBy` lo cerró el job automático del backend: "Sistema".
const closedByLabel = (c) => c.status !== 'CLOSED' ? '—' : (c.closedBy?.name ?? tx('Sistema'))

/**
 * Estado del correo del reporte de fin de día (ver CashDayReportService en el backend):
 * - Enviado: salió al hacer la caja su "Corte de fin de día".
 * - Enviado automático: la caja no hizo su fin de día y lo mandó el job nocturno.
 * - Reenviado: alguien lo reenvió a mano desde este historial.
 * - Reintentando / No enviado: el correo falló (reintenta cada 5 min hasta las 8 a. m., mínimo 3 horas).
 */
function dayReportBadge(r) {
  const to = r.sentTo ? ` a ${r.sentTo.split(',').join(', ')}` : ''
  if (r.status === 'SENT') {
    if (r.resentAt || r.reportTrigger === 'RESEND') {
      return { label: tx('Reenviado'), cls: 'bg-purple-100 text-purple-700', title: tx('Reenviado desde el historial {0}{1}', fmtDate(r.resentAt ?? r.sentAt), to) }
    }
    if (r.reportTrigger === 'SCHEDULED') {
      return { label: tx('Enviado automático'), cls: 'bg-sky-100 text-sky-700', title: tx('No se hizo el fin de día de la caja; el sistema lo envió solo {0}{1}', fmtDate(r.sentAt), to) }
    }
    return { label: tx('Enviado'), cls: 'bg-green-100 text-green-700', title: tx('Enviado al hacer el fin de día {0}{1}', fmtDate(r.sentAt), to) }
  }
  const tries = `${r.attempts} intento(s)`
  const err = r.lastError ? ` · ${r.lastError}` : ''
  if (r.status === 'PENDING') {
    return { label: tx('Reintentando'), cls: 'bg-amber-100 text-amber-800', title: tx('{0}; reintenta cada 5 min hasta {1}{2}', tries, fmtDate(r.retryUntil), err) }
  }
  return { label: tx('No enviado'), cls: 'bg-red-100 text-red-700', title: tx('{0}; ya no se reintenta, reenvíalo con el botón de enviar{1}', tries, err) }
}

/** Mensaje de error de una descarga (con responseType blob el JSON del error llega como Blob). */
async function blobErrorMessage(err, fallback) {
  try {
    const text = await err.response?.data?.text?.()
    return (text && JSON.parse(text).message) || fallback
  } catch {
    return fallback
  }
}

/**
 * Pestaña "Historial" (admin/supervisor): todos los cortes de la tienda con filtros y
 * paginación server-side. Los filtros aplican solos al cambiar (son fechas/selects, sin
 * debounce). El filtro "Cajero" sale de `GET /cash-cuts/cashiers` para no depender de que
 * el admin tenga la sección Usuarios.
 */
export default function HistoryTab({ onChanged }) {
  const { notify, confirmDialog } = useNotify()
  // Descargar el Excel de fin de día: solo SUPER_ADMIN/SUPERVISOR (trae los ingresos del
  // día, dato sensible del dueño). El ADMIN solo puede reenviarlo a los destinatarios.
  const { isPlatformActor: canDownloadDayReport } = useAuth()
  const [busyCutId, setBusyCutId] = useState(null)
  const [filters, setFilters] = useState(EMPTY_FILTERS)
  const [page, setPage] = useState(0)
  // Orden de la tabla por encabezado (se aplica en el servidor; ver useTableSort).
  const tableSort = useTableSort('sort:cashcuts')
  const onSort = (k) => { tableSort.toggle(k); setPage(0) }
  const [size, setSize] = useState(20)
  const [pageData, setPageData] = useState({ content: [], totalElements: 0, totalPages: 0 })
  const [cashiers, setCashiers] = useState([])
  const [detail, setDetail] = useState(null)
  const [resolving, setResolving] = useState(null)
  const [people, setPeople] = useState([])
  const [reloadKey, setReloadKey] = useState(0)

  useEffect(() => {
    const params = {
      ...tableSort.params,
      page, size,
      status: filters.status || undefined,
      userId: filters.userId || undefined,
      arqueoStatus: filters.arqueoStatus || undefined,
      from: filters.from ? `${filters.from}T00:00:00` : undefined,
      to: filters.to ? `${filters.to}T23:59:59` : undefined,
    }
    getCashCuts(params)
      .then((r) => setPageData(r.data.data ?? { content: [], totalElements: 0, totalPages: 0 }))
      .catch(() => setPageData({ content: [], totalElements: 0, totalPages: 0 }))
  }, [page, size, filters, reloadKey, tableSort.sort])

  useEffect(() => {
    getCashCutCashiers().then((r) => setCashiers(r.data.data ?? [])).catch(() => setCashiers([]))
    getCashPeople().then((r) => setPeople(r.data.data ?? [])).catch(() => setPeople([]))
  }, [])

  async function handleDownload(c) {
    setBusyCutId(c.id)
    try {
      await downloadDayReportExcel(c.id)
    } catch (err) {
      notify(await blobErrorMessage(err, tx('No se pudo descargar el reporte')), 'error')
    } finally {
      setBusyCutId(null)
    }
  }

  async function handleResend(c) {
    const where = c.cashRegister?.name ? tx(' de {0}', c.cashRegister.name) : ''
    if (!(await confirmDialog(
      tx('¿Reenviar por correo el reporte de fin de día{0} a todos los destinatarios de la tienda? Les llegará aunque ya lo hubieran recibido.', where),
      { confirmText: tx('Reenviar') }
    ))) return
    setBusyCutId(c.id)
    try {
      const r = await resendDayReport(c.id)
      notify(r.data.message, r.data.data?.status === 'SENT' ? 'success' : 'error')
      setReloadKey((k) => k + 1)
    } catch (err) {
      notify(err.response?.data?.message || tx('No se pudo reenviar el reporte'), 'error')
    } finally {
      setBusyCutId(null)
    }
  }

  function setFilter(patch) {
    setFilters((prev) => ({ ...prev, ...patch }))
    setPage(0)
  }
  const hasFilters = filters.from || filters.to || filters.status || filters.userId || filters.arqueoStatus

  const cuts = pageData.content ?? []
  const totalPages = pageData.totalPages ?? 0
  const totalElements = pageData.totalElements ?? 0

  return (
    <>
      <div className="card mb-4 flex flex-wrap gap-3 items-end">
        <div className="w-36">
          <label className="text-xs font-medium text-gray-600 block mb-1">{tx('Desde')}</label>
          <input type="date" className="input" value={filters.from} onChange={(e) => setFilter({ from: e.target.value })} />
        </div>
        <div className="w-36">
          <label className="text-xs font-medium text-gray-600 block mb-1">{tx('Hasta')}</label>
          <input type="date" className="input" value={filters.to} onChange={(e) => setFilter({ to: e.target.value })} />
        </div>
        <div className="w-40">
          <label className="text-xs font-medium text-gray-600 block mb-1">{tx('Estado')}</label>
          <select className="input" value={filters.status} onChange={(e) => setFilter({ status: e.target.value })}>
            <option value="">{tx('Todos')}</option>
            <option value="OPEN">{tx('Abierto')}</option>
            <option value="CLOSED">{tx('Cerrado')}</option>
          </select>
        </div>
        <div className="w-48">
          <label className="text-xs font-medium text-gray-600 block mb-1">{tx('Cajero')}</label>
          <select className="input" value={filters.userId} onChange={(e) => setFilter({ userId: e.target.value })}>
            <option value="">{tx('Todos')}</option>
            {cashiers.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </div>
        <div className="w-48">
          <label className="text-xs font-medium text-gray-600 block mb-1">{tx('Diferencia de arqueo')}</label>
          <select className="input" value={filters.arqueoStatus} onChange={(e) => setFilter({ arqueoStatus: e.target.value })}>
            <option value="">{tx('Todas')}</option>
            <option value="DIFFERENCE">{tx('Pendiente de resolver')}</option>
            <option value="RESOLVED">{tx('Resuelta')}</option>
          </select>
        </div>
        {hasFilters && (
          <button type="button" className="btn-secondary text-sm" onClick={() => { setFilters(EMPTY_FILTERS); setPage(0) }}>{tx('Limpiar filtros')}</button>
        )}
      </div>

      <div className="card p-0 overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-sm min-w-[1000px]">
            <thead className="bg-gray-50 border-b border-gray-100">
              <tr>
                <SortableTh label="#" sortKey="id" sort={tableSort.sort} onSort={onSort} className="text-left px-4 py-3 font-medium text-gray-600" align="left" />
                <SortableTh label={tx('Caja')} sortKey="register" sort={tableSort.sort} onSort={onSort} className="text-left px-4 py-3 font-medium text-gray-600" align="left" />
                <SortableTh label={tx('Apertura')} sortKey="opened" sort={tableSort.sort} onSort={onSort} className="text-left px-4 py-3 font-medium text-gray-600" align="left" />
                <SortableTh label={tx('Cierre')} sortKey="closed" sort={tableSort.sort} onSort={onSort} className="text-left px-4 py-3 font-medium text-gray-600" align="left" />
                <SortableTh label={tx('Cajero')} sortKey="cashier" sort={tableSort.sort} onSort={onSort} className="text-left px-4 py-3 font-medium text-gray-600" align="left" />
                <th className="text-left px-4 py-3 font-medium text-gray-600">{tx('Cerrado por')}</th>
                <SortableTh label={tx('Ventas')} sortKey="sales" sort={tableSort.sort} onSort={onSort} className="text-left px-4 py-3 font-medium text-gray-600" align="left" />
                <th className="text-left px-4 py-3 font-medium text-gray-600">{tx('Arqueo')}</th>
                <SortableTh label={tx('Estado')} sortKey="status" sort={tableSort.sort} onSort={onSort} className="text-left px-4 py-3 font-medium text-gray-600" align="left" />
                <th className="text-left px-4 py-3 font-medium text-gray-600">{tx('Fin de día')}</th>
                <th className="text-left px-4 py-3 font-medium text-gray-600"></th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-50">
              {cuts.map((c) => {
                const diff = c.cashDifference != null ? Number(c.cashDifference) : null
                return (
                  <tr key={c.id} className="hover:bg-gray-50">
                    <td className="px-4 py-3 text-gray-400 font-mono text-xs">#{c.id}</td>
                    <td className="px-4 py-3 text-gray-700">{c.cashRegister?.name ?? '—'}</td>
                    <td className="px-4 py-3 text-gray-600">{fmtDate(c.openedAt)}</td>
                    <td className="px-4 py-3 text-gray-600">{fmtDate(c.closedAt)}</td>
                    <td className="px-4 py-3 text-gray-700">{c.user?.name ?? '—'}</td>
                    <td className="px-4 py-3 text-gray-700">{closedByLabel(c)}</td>
                    <td className="px-4 py-3 font-semibold text-gray-900">{fmt(c.totalSales)}</td>
                    <td className="px-4 py-3">
                      {c.status !== 'CLOSED' ? '—'
                        : diff == null ? <span className="text-xs text-amber-800">{tx('No contado')}</span>
                        : diff === 0 ? <span className="text-xs text-green-700 font-semibold">{tx('Cuadra')}</span>
                        : <span className={`text-xs font-semibold ${diff < 0 ? 'text-red-700' : 'text-amber-800'}`}>{diff < 0 ? tx('Faltante') : tx('Sobrante')} {fmt(Math.abs(diff))}</span>}
                      {c.arqueoStatus === 'DIFFERENCE' && (
                        <button type="button" className="block mt-1 btn-secondary !py-0.5 !px-2 text-xs" onClick={() => setResolving(c)}>{tx('Resolver')}</button>
                      )}
                      {c.arqueoStatus === 'RESOLVED' && (
                        <span className="block mt-0.5 text-xs text-gray-500">{tx('Resuelta ·')}{' '}{ARQUEO_RESOLUTION_LABELS[c.arqueoResolution]}</span>
                      )}
                    </td>
                    <td className="px-4 py-3">
                      <span className={`text-xs font-medium px-2 py-1 rounded-full ${c.status === 'OPEN' ? 'bg-green-100 text-green-700' : 'bg-gray-100 text-gray-600'}`}>
                        {c.status === 'OPEN' ? tx('Abierto') : tx('Cerrado')}
                      </span>
                    </td>
                    <td className="px-4 py-3">
                      {c.dayReport ? (() => {
                        const b = dayReportBadge(c.dayReport)
                        return (
                          <span title={b.title} className={`text-xs font-medium px-2 py-1 rounded-full whitespace-nowrap ${b.cls}`}>{b.label}</span>
                        )
                      })() : c.dayReportAvailable ? (
                        // Corte de antes de que se guardara el envío: no se sabe si llegó.
                        <span className="text-xs text-gray-400" title={tx('Corte anterior al seguimiento de envíos: no se sabe si el correo llegó. Si hace falta, reenvíalo.')}>—</span>
                      ) : c.status === 'CLOSED' ? (
                        <span className="text-xs text-gray-500" title={tx('Este corte todavía no entra en un fin de día de su caja')}>{tx('Pendiente')}</span>
                      ) : <span className="text-xs text-gray-400">—</span>}
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex gap-1.5">
                        <IconButton icon={EyeIcon} label={tx('Ver')} variant="primary" onClick={() => setDetail(c)} />
                        {c.dayReportAvailable && (
                          <>
                            {canDownloadDayReport && (
                              <IconButton icon={DownloadIcon} label={tx('Descargar reporte de fin de día (Excel)')} onClick={() => handleDownload(c)} disabled={busyCutId === c.id} />
                            )}
                            <IconButton icon={SendIcon} label={tx('Reenviar reporte de fin de día por correo')} variant={c.dayReport?.status === 'FAILED' ? 'danger' : 'purple'} onClick={() => handleResend(c)} disabled={busyCutId === c.id} />
                          </>
                        )}
                      </div>
                    </td>
                  </tr>
                )
              })}
              {cuts.length === 0 && (
                <tr><td colSpan={11} className="px-4 py-8 text-center text-gray-400">{tx('Sin cortes')}</td></tr>
              )}
            </tbody>
          </table>
        </div>

        <Pagination
          page={page} size={size} totalElements={totalElements} totalPages={totalPages} count={cuts.length}
          onPageChange={setPage} onSizeChange={(n) => { setSize(n); setPage(0) }}
        />
      </div>

      {detail && <CutDetailModal cut={detail} onClose={() => setDetail(null)} />}
      {resolving && (
        <ResolveArqueoModal
          cut={resolving} people={people} onClose={() => setResolving(null)}
          onSaved={() => { setResolving(null); setReloadKey((k) => k + 1); onChanged?.() }}
        />
      )}
    </>
  )
}

/**
 * Detalle de un corte: recepción (de quién y cuánto), ventas por método, movimientos de
 * efectivo, efectivo esperado y arqueo. Si sigue abierto, los totales se piden en vivo.
 */
export function CutDetailModal({ cut, onClose }) {
  const [summary, setSummary] = useState(null)
  const [movements, setMovements] = useState([])

  useEffect(() => {
    getCashCutSummary(cut.id).then((r) => setSummary(r.data.data)).catch(() => setSummary(null))
    getCashCutMovements(cut.id).then((r) => setMovements(r.data.data ?? [])).catch(() => setMovements([]))
  }, [cut.id])

  const s = summary ?? cut
  const closed = cut.status === 'CLOSED'
  const diff = cut.cashDifference != null ? Number(cut.cashDifference) : null

  return (
    <Modal title={tx('Corte #{0}', cut.id)} subtitle={`${cut.cashRegister?.name ? `${cut.cashRegister.name} · ` : ''}${cut.user?.name ?? ''}`} onClose={onClose} wide="xl">
      <div className="space-y-4 text-sm">
        <div className="space-y-1.5">
          <SummaryRow label={tx('Apertura')}>{fmtDate(cut.openedAt)}</SummaryRow>
          <SummaryRow label={tx('Cierre')}>{fmtDate(cut.closedAt)}</SummaryRow>
          <SummaryRow label={tx('Cerrado por')}>{closedByLabel(cut)}</SummaryRow>
        </div>

        {cut.expectedOpeningAmount != null && (
          <div className="bg-gray-50 rounded-lg p-3 space-y-1.5">
            <p className="text-xs font-semibold text-gray-600">{tx('Recepción de la caja')}</p>
            <SummaryRow label={tx('Debía recibir{0}', cut.previousUserName ? tx(' (de {0})', cut.previousUserName) : '')}>{fmt(cut.expectedOpeningAmount)}</SummaryRow>
            <SummaryRow label={tx('Contó al recibir')}>{fmt(Number(cut.expectedOpeningAmount) + Number(cut.handoverDifference ?? 0))}</SummaryRow>
            {Number(cut.handoverDifference ?? 0) !== 0 && (
              <p className={cut.handoverStatus === 'RESOLVED' ? 'text-gray-600' : 'text-red-700'}>
                {tx('Diferencia')}{' '}{fmt(cut.handoverDifference)} · {cut.handoverStatus === 'RESOLVED' ? tx('resuelta') : tx('pendiente de resolver')}
              </p>
            )}
            {cut.receiveNote && <p className="text-gray-600">«{cut.receiveNote}»</p>}
          </div>
        )}

        <div className="space-y-1.5">
          <SummaryRow label={tx('Fondo inicial')}>{fmt(s.openingAmount)}</SummaryRow>
          <SummaryRow label={tx('Transacciones')}>{s.totalTransactions ?? 0}</SummaryRow>
          <SummaryRow label={tx('  · Efectivo')}>{fmt(s.cashSales)}</SummaryRow>
          <SummaryRow label={tx('  · Tarjeta')}>{fmt(s.cardSales)}</SummaryRow>
          <SummaryRow label={tx('  · Transferencia')}>{fmt(s.transferSales)}</SummaryRow>
          <SummaryRow label={tx('Total ventas')}>{fmt(s.totalSales)}</SummaryRow>
          {s.cancelledCount > 0 && <p className="text-red-600">{tx('Ventas canceladas (')}{s.cancelledCount}): −{fmt(s.cancelledTotal)}</p>}
          <SummaryRow label={tx('Entradas')}>+{fmt(summary?.entriesTotal ?? cut.entriesTotal)}</SummaryRow>
          <SummaryRow label={tx('Gastos')}>−{fmt(summary?.expensesTotal ?? cut.expenses)}</SummaryRow>
          <SummaryRow label={tx('Retiros')}>−{fmt(summary?.withdrawalsTotal ?? cut.withdrawalsTotal)}</SummaryRow>
          <SummaryRow label={tx('Reembolsos pagados')}>−{fmt(summary?.reimbursementsTotal ?? cut.reimbursementsTotal)}</SummaryRow>
          {Number(summary?.loansOutTotal ?? cut.loansOutTotal) > 0 && (
            <SummaryRow label={tx('Préstamos a otras cajas')}>−{fmt(summary?.loansOutTotal ?? cut.loansOutTotal)}</SummaryRow>
          )}
          {Number(summary?.refundsTotal ?? cut.refundsTotal) > 0 && (
            <SummaryRow label={tx('Devoluciones de ventas')}>−{fmt(summary?.refundsTotal ?? cut.refundsTotal)}</SummaryRow>
          )}
          <div className="border-t border-gray-100 pt-1.5">
            <SummaryRow label={tx('Efectivo esperado')} strong>{fmt(closed ? cut.closingAmount : summary?.expectedCash)}</SummaryRow>
          </div>
          {Number(summary?.cardRefunds) > 0 && (
            <SummaryRow label={tx('Devoluciones con tarjeta (informativo)')}>{fmt(summary.cardRefunds)}</SummaryRow>
          )}
          {Number(summary?.transferRefunds) > 0 && (
            <SummaryRow label={tx('Devoluciones con transferencia (informativo)')}>{fmt(summary.transferRefunds)}</SummaryRow>
          )}
        </div>

        {closed && (
          <div className="bg-gray-50 rounded-lg p-3 space-y-1.5">
            <p className="text-xs font-semibold text-gray-600">{tx('Arqueo')}</p>
            {cut.countedAmount != null ? (
              <>
                <SummaryRow label={tx('Contado')}>{fmt(cut.countedAmount)}</SummaryRow>
                <SummaryRow label={tx('Diferencia')}>
                  <span className={diff === 0 ? 'text-green-700' : diff < 0 ? 'text-red-700' : 'text-amber-800'}>
                    {diff === 0 ? tx('Cuadra') : `${diff < 0 ? tx('Faltante') : tx('Sobrante')} ${fmt(Math.abs(diff))}`}
                  </span>
                </SummaryRow>
              </>
            ) : <p className="text-amber-800">{tx('No se contó el efectivo.')}</p>}
            <CountBadge method={cut.countMethod} name={cut.countedBy?.name} />
            {cut.countEvidencePath && (
              <a className="block text-purple-700 hover:underline" href={resolveMediaUrl(cut.countEvidencePath)} target="_blank" rel="noopener noreferrer">{tx('Ver evidencia del conteo')}</a>
            )}
            {cut.handoverAmount != null && <SummaryRow label={tx('Dejó en caja')}>{fmt(cut.handoverAmount)}</SummaryRow>}
            {cut.arqueoStatus === 'RESOLVED' && (
              <p className="text-gray-600">
                {tx('Resuelta como')}{' '}<strong>{ARQUEO_RESOLUTION_LABELS[cut.arqueoResolution]}</strong>{' '}{tx('por')}{' '}{cut.arqueoResolvedBy?.name ?? '—'}
                {cut.arqueoResolutionNote ? ` · «${cut.arqueoResolutionNote}»` : ''}
              </p>
            )}
            {cut.arqueoStatus === 'DIFFERENCE' && <p className="text-red-700 font-semibold">{tx('Diferencia pendiente de resolver')}</p>}
          </div>
        )}

        <CutMovementsTable cutId={cut.id} movements={movements} sortKey="sort:cutDetailMovements" card={false} />

        {cut.notes && <p className="text-gray-500 text-xs">{cut.notes}</p>}
      </div>
    </Modal>
  )
}
