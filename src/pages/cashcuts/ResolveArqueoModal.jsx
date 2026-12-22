import { useState } from 'react'
import { resolveCountDifference } from '../../api/cashCuts'
import { useNotify } from '../../context/NotifyContext'
import { Modal, PersonSelect, SummaryRow, fmt } from './common'
import { tx } from '../../i18n'

const HANDOVER_RESOLUTION_LABELS = { UNREGISTERED_WITHDRAWAL: tx('retiro no registrado'), SHORTAGE: tx('diferencia confirmada'), COUNT_ERROR: tx('error de conteo') }
export const ARQUEO_RESOLUTION_LABELS = { SHORTAGE: tx('Faltante confirmado'), SURPLUS: tx('Sobrante confirmado'), COUNT_ERROR: tx('Error de conteo') }

const signed = (n) => `${n < 0 ? '−' : '+'}${fmt(Math.abs(n))}`

/**
 * Resolver la diferencia del arqueo de cierre de un corte. Muestra junto con ella la
 * diferencia al recibir la caja, porque el arqueo depende de ese conteo: si la recepción se
 * resolvió como error de conteo con el corte ya cerrado, la diferencia real del turno es
 * otra (`effectiveCashDifference`, que calcula el backend). Si la recepción sigue sin
 * resolver, no deja resolver el arqueo todavía.
 */
export default function ResolveArqueoModal({ cut, people, onClose, onSaved }) {
  const { notify, confirmDialog } = useNotify()
  const closeDiff = Number(cut.cashDifference ?? 0)
  const effective = Number(cut.effectiveCashDifference ?? closeDiff)
  const adjusted = Math.round((effective - closeDiff) * 100) !== 0
  const hasReceive = cut.expectedOpeningAmount != null && Number(cut.handoverDifference ?? 0) !== 0
  const receiveDiff = Number(cut.handoverDifference ?? 0)
  const receivePending = cut.handoverStatus === 'DIFFERENCE'

  const options = [
    ...(effective < 0 ? [{ value: 'SHORTAGE', title: tx('Faltante confirmado'), desc: tx('El dinero no apareció: se genera un faltante a cargo de una persona, que podrá pagarlo o abonarlo en Faltantes.') }] : []),
    ...(effective > 0 ? [{ value: 'SURPLUS', title: tx('Sobrante confirmado'), desc: tx('Sí sobró dinero: queda registrado. El dinero ya está en la caja (pasó al siguiente turno).') }] : []),
    { value: 'COUNT_ERROR', title: tx('Error de conteo'), desc: tx('Se contó mal y el dinero sí cuadraba. Si la caja sigue cerrada y este fue su último corte, se corrige lo que recibirá el siguiente turno.') },
  ]
  const [resolution, setResolution] = useState(options[0].value)
  const [responsibleId, setResponsibleId] = useState(cut.user?.id ?? null)
  const [note, setNote] = useState('')
  const [errors, setErrors] = useState({})
  const [loading, setLoading] = useState(false)
  const responsibleName = people.find((p) => p.id === responsibleId)?.name

  async function handleSubmit(e) {
    e.preventDefault()
    const errs = {}
    if (resolution === 'SHORTAGE' && !responsibleId) errs.responsible = tx('Indica quién es responsable del faltante')
    if (!note.trim()) errs.note = tx('La nota es obligatoria')
    if (note.length > 200) errs.note = tx('La nota no puede tener más de 200 caracteres')
    setErrors(errs)
    if (Object.keys(errs).length > 0) return
    const msg = resolution === 'SHORTAGE'
      ? tx('¿Resolver como faltante confirmado? Se generará un faltante de {0} a cargo de {1}.', fmt(Math.abs(effective)), responsibleName ?? tx('la persona elegida'))
      : tx('¿Resolver la diferencia del arqueo como «{0}»? Quedará registrada y no se puede deshacer.', ARQUEO_RESOLUTION_LABELS[resolution].toLowerCase())
    if (!(await confirmDialog(msg, { confirmText: tx('Resolver'), danger: false }))) return
    setLoading(true)
    try {
      await resolveCountDifference(cut.id, { resolution, note: note.trim(), responsibleId: resolution === 'SHORTAGE' ? responsibleId : null })
      notify(tx('Diferencia de arqueo resuelta'), 'success')
      onSaved()
    } catch (err) {
      notify(err.response?.data?.message ?? tx('No se pudo resolver la diferencia'), 'error')
    } finally {
      setLoading(false)
    }
  }

  return (
    <Modal title={tx('Resolver diferencia de arqueo')} subtitle={tx('Corte #{0}{1} · {2}', cut.id, cut.cashRegister ? ` · ${cut.cashRegister.name}` : '', cut.user?.name ?? '')} onClose={onClose} wide>
      <form onSubmit={handleSubmit} className="space-y-4">
        {hasReceive && (
          <div className="bg-gray-50 rounded-lg p-3 space-y-1.5 text-sm">
            <p className="text-xs font-semibold text-gray-600">{tx('Al recibir la caja')}</p>
            <SummaryRow label={tx('Debía recibir{0}', cut.previousUserName ? tx(' (de {0})', cut.previousUserName) : '')}>{fmt(cut.expectedOpeningAmount)}</SummaryRow>
            <SummaryRow label={tx('Contó')}>{fmt(Number(cut.expectedOpeningAmount) + receiveDiff)}</SummaryRow>
            <SummaryRow label={tx('Diferencia')}><span className={receiveDiff < 0 ? 'text-red-700' : 'text-amber-800'}>{signed(receiveDiff)}</span></SummaryRow>
            <p className={`text-xs font-semibold ${receivePending ? 'text-red-700' : 'text-gray-600'}`}>
              {receivePending ? tx('Pendiente de resolver') : tx('Resuelta como {0}', HANDOVER_RESOLUTION_LABELS[cut.handoverResolution] ?? '—')}
            </p>
          </div>
        )}

        <div className="bg-gray-50 rounded-lg p-3 space-y-1.5 text-sm">
          <p className="text-xs font-semibold text-gray-600">{tx('Al cerrar (arqueo)')}</p>
          <SummaryRow label={tx('Efectivo esperado')}>{fmt(cut.closingAmount)}</SummaryRow>
          <SummaryRow label={tx('Contado')}>{fmt(cut.countedAmount)}</SummaryRow>
          <SummaryRow label={tx('Diferencia')}><span className={closeDiff < 0 ? 'text-red-700' : 'text-amber-800'}>{signed(closeDiff)}</span></SummaryRow>
        </div>

        {adjusted && (
          <div className="bg-blue-50 rounded-lg p-3 text-sm text-blue-900 space-y-1">
            <p>{tx('La diferencia al recibir se resolvió como')}{' '}<strong>{tx('error de conteo')}</strong>{tx(': el fondo real era')}{' '}{fmt(cut.expectedOpeningAmount)}{tx(', así que el esperado real al cerrar era')}{' '}{fmt(Number(cut.closingAmount) - receiveDiff)}.</p>
            <p className="font-semibold">{tx('Diferencia real del turno:')}{' '}{signed(effective)}</p>
          </div>
        )}
        {!adjusted && hasReceive && !receivePending && Math.sign(receiveDiff) !== Math.sign(closeDiff) && (
          <p className="text-sm bg-amber-50 border border-amber-200 text-amber-900 rounded-lg p-3">
           {tx('Ojo: el arqueo parte de lo que se contó al recibir. Las dos diferencias van en sentido contrario (neto del turno:')}{' '}{signed(receiveDiff + closeDiff)}{tx('); revisa que la de recepción se haya resuelto correctamente antes de cobrar un faltante.')}
          </p>
        )}

        {receivePending ? (
          <p className="text-sm bg-red-50 border border-red-200 text-red-800 rounded-lg p-3">
           {tx('Primero resuelve la diferencia al recibir la caja (pestaña')}{' '}<strong>{tx('Cajas')}</strong>{' '}{tx('→ Últimas entregas). El arqueo depende de ese conteo.')}
          </p>
        ) : (
          <>
            <fieldset className="space-y-2">
              <legend className="text-xs font-medium text-gray-600 mb-1">{tx('¿Qué pasó?')}</legend>
              {options.map((o) => (
                <label key={o.value} className={`flex gap-3 items-start p-3 rounded-xl cursor-pointer ${resolution === o.value ? 'border-2 border-purple-600 bg-purple-50' : 'border border-gray-200'}`}>
                  <input type="radio" name="arqueo-resolution" className="mt-1 w-4 h-4" checked={resolution === o.value} onChange={() => setResolution(o.value)} />
                  <span><span className="block font-semibold text-sm">{o.title}</span><span className="block text-sm text-gray-500">{o.desc}</span></span>
                </label>
              ))}
            </fieldset>

            {resolution === 'SHORTAGE' && (
              <div className="space-y-2">
                <PersonSelect id="arqueo-responsible" label={tx('¿Quién es responsable del faltante?')} people={people} value={responsibleId} onChange={setResponsibleId} />
                {errors.responsible && <p className="text-red-600 text-xs">{errors.responsible}</p>}
                <p className="text-sm text-red-900 bg-red-50 rounded-lg p-3">
                 {tx('Se generará un faltante de')}{' '}<strong>{fmt(Math.abs(effective))}</strong>{responsibleName ? <>{' '}{tx('a cargo de')}{' '}<strong>{responsibleName}</strong></> : ''}{tx('. Se cobra desde la pestaña')}{' '}<strong>{tx('Faltantes')}</strong>.
                </p>
              </div>
            )}

            <div>
              <label htmlFor="arqueo-note" className="text-xs font-medium text-gray-600 block mb-1">{tx('Nota')}{' '}<span className="text-red-500">*</span></label>
              <textarea id="arqueo-note" className="input" rows={2} value={note} onChange={(e) => setNote(e.target.value)} />
              {errors.note && <p className="text-red-600 text-xs mt-1">{errors.note}</p>}
            </div>
          </>
        )}

        <div className="flex gap-2 justify-end">
          <button type="button" className="btn-secondary" onClick={onClose}>{receivePending ? tx('Cerrar') : tx('Cancelar')}</button>
          {!receivePending && <button type="submit" className="btn-primary" disabled={loading}>{loading ? '...' : tx('Resolver diferencia')}</button>}
        </div>
      </form>
    </Modal>
  )
}
