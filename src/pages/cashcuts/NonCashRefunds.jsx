import { useEffect, useState } from 'react'
import { getCashCutNonCashRefunds } from '../../api/cashCuts'
import { tx } from '../../i18n'

const METHOD = { CARD: tx('Tarjeta'), TRANSFER: tx('Transferencia') }

/** Devoluciones con tarjeta o transferencia hechas en un turno. `reloadKey` vuelve a pedirlas. */
export function useNonCashRefunds(cutId, reloadKey) {
  const [rows, setRows] = useState([])
  useEffect(() => {
    if (!cutId) return
    getCashCutNonCashRefunds(cutId).then((r) => setRows(r.data.data ?? [])).catch(() => setRows([]))
  }, [cutId, reloadKey])
  return rows
}

function concept(r) {
  const method = METHOD[r.paymentMethod] ?? r.paymentMethod
  if (r.apartadoFolio == null) return tx('Devolución venta folio {0} · {1}', r.folio, method)
  const what = r.kind !== 'DEPOSIT' ? 'saldo' : r.installment ? 'abono' : 'anticipo'
  return tx('Devolución apartado #{0} ({1}, venta folio {2}) · {3}', r.apartadoFolio, what, r.folio, method)
}

/**
 * Convierte las devoluciones en filas con la forma de un movimiento de caja, para mostrarlas
 * en la misma tabla. No son un movimiento: el dinero no sale de la caja, por eso `cashEffect`
 * es 0 y el monto va sin signo.
 */
export function nonCashRefundsToMovements(rows) {
  return rows.map((r) => ({
    id: `non-cash-refund-${r.id}`,
    saleId: r.id,
    type: 'NON_CASH_REFUND',
    createdAt: r.refundedAt,
    concept: concept(r),
    detail: tx('No es efectivo: no cambia el efectivo esperado'),
    registeredBy: r.refundedByName ? { name: r.refundedByName } : null,
    amount: Math.abs(Number(r.amount ?? 0)),
    cashEffect: 0,
  }))
}
