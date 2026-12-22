import { useState } from 'react'
import { forceCloseCashCut } from '../../api/cashCuts'
import { addClosedRegisterMovement, createCashRegister, resolveHandover, updateCashRegister } from '../../api/cashRegisters'
import { useAuth } from '../../context/AuthContext'
import { useNotify } from '../../context/NotifyContext'
import { tx } from '../../i18n'
import {
  AmountField, CountBadge, DestinationSelect, Modal, PersonSelect, ReceiptInput, SummaryRow, fmt, fmtDate, toAmount, MAX_AMOUNT,
} from './common'

/** Alta o edición (nombre, activa) de una caja. */
export function RegisterFormModal({ register, onClose, onSaved }) {
  const { notify, confirmDialog } = useNotify()
  const [name, setName] = useState(register?.name ?? '')
  const [isActive, setIsActive] = useState(register?.isActive ?? true)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)

  async function handleSubmit(e) {
    e.preventDefault()
    if (!name.trim()) { setError(tx('Escribe el nombre de la caja')); return }
    if (name.length > 60) { setError(tx('El nombre no puede tener más de 60 caracteres')); return }
    const msg = register
      ? (register.isActive && !isActive ? tx('¿Guardar los cambios y desactivar «{0}»? Los cajeros ya no podrán abrirla.', register.name) : tx('¿Guardar los cambios de «{0}»?', register.name))
      : tx('¿Crear la caja «{0}»?', name.trim())
    if (!(await confirmDialog(msg, { confirmText: register ? tx('Guardar') : tx('Crear caja'), danger: false }))) return
    setLoading(true)
    try {
      if (register) await updateCashRegister(register.id, { name: name.trim(), isActive })
      else await createCashRegister({ name: name.trim() })
      notify(register ? tx('Caja actualizada') : tx('Caja creada'), 'success')
      onSaved()
    } catch (err) {
      notify(err.response?.data?.message ?? tx('No se pudo guardar la caja'), 'error')
    } finally {
      setLoading(false)
    }
  }

  return (
    <Modal title={register ? tx('Editar caja') : tx('Nueva caja')} onClose={onClose}>
      <form onSubmit={handleSubmit} className="space-y-4">
        <div>
          <label htmlFor="register-name" className="text-xs font-medium text-gray-600 block mb-1">{tx('Nombre')}</label>
          <input id="register-name" className="input" value={name} autoFocus onChange={(e) => setName(e.target.value)} placeholder={tx('Ej. Caja 2 · Terraza')} />
          {error && <p className="text-red-600 text-xs mt-1">{error}</p>}
        </div>
        {register && (
          <label className="flex items-center gap-2 text-sm cursor-pointer">
            <input type="checkbox" checked={isActive} onChange={(e) => setIsActive(e.target.checked)} />
           {tx('Caja activa (los cajeros pueden abrirla)')}
          </label>
        )}
        <div className="flex gap-2 justify-end">
          <button type="button" className="btn-secondary" onClick={onClose}>{tx('Cancelar')}</button>
          <button type="submit" className="btn-primary" disabled={loading}>{loading ? '...' : tx('Guardar')}</button>
        </div>
      </form>
    </Modal>
  )
}

/**
 * Movimiento de efectivo con la caja cerrada (entre turnos). Ajusta lo que recibirá quien la
 * abra; si el admin cuenta lo que queda, la entrega pasa a ser su conteo.
 *
 * @param excess con valor, se abre al recibir la caja: solo gasto o retiro, hasta ese monto
 *               (lo que quedó y no forma parte del fondo de quien la recibe).
 */
export function ClosedMovementModal({ register, initialType, people, excess, onClose, onSaved }) {
  const { user } = useAuth()
  const { notify, confirmDialog } = useNotify()
  const receiving = excess != null
  const current = Number(register.pending?.amount ?? 0)
  const [type, setType] = useState(initialType ?? 'WITHDRAWAL')
  const [amount, setAmount] = useState('')
  const [personId, setPersonId] = useState(receiving ? null : user?.id ?? null)
  const [destination, setDestination] = useState(null)
  const [destinationOther, setDestinationOther] = useState('')
  const [reference, setReference] = useState('')
  const [concept, setConcept] = useState('')
  const [receiptPath, setReceiptPath] = useState('')
  const [didCount, setDidCount] = useState(false)
  const [remaining, setRemaining] = useState('')
  const [errors, setErrors] = useState({})
  const [loading, setLoading] = useState(false)

  const amountNum = toAmount(amount)
  const isWithdrawal = type === 'WITHDRAWAL'
  const isExpense = type === 'EXPENSE'
  const isOutflow = isWithdrawal || isExpense
  const available = receiving ? excess : current
  const expectedRemaining = amountNum != null ? (isOutflow ? current - amountNum : current + amountNum) : current
  const exceeds = isOutflow && amountNum != null && amountNum > available
  const remainingNum = toAmount(remaining)
  const finalAmount = didCount && remainingNum != null ? remainingNum : expectedRemaining

  async function handleSubmit(e) {
    e.preventDefault()
    const errs = {}
    if (amountNum == null || amountNum <= 0) errs.amount = tx('Captura un monto mayor a cero')
    if (amountNum != null && amountNum > MAX_AMOUNT) errs.amount = ''
    if (isWithdrawal && !destination) errs.destination = tx('Indica el destino del dinero')
    if (isWithdrawal && destination === 'OTHER' && !destinationOther.trim()) errs.destinationOther = tx('Escribe el destino')
    if (isExpense && !concept.trim()) errs.concept = tx('Escribe el concepto del gasto')
    if (receiving && !personId) errs.person = isExpense ? tx('Indica quién hizo el gasto') : tx('Indica quién retiró')
    if (didCount && remainingNum == null) errs.remaining = tx('Captura cuánto queda')
    setErrors(errs)
    if (Object.keys(errs).length > 0 || exceeds) return
    const msg = receiving
      ? tx('¿Registrar {0} de {1}? Se avisará por correo a los destinatarios del corte.', isExpense ? tx('el gasto') : tx('el retiro'), fmt(amountNum))
      : isWithdrawal
        ? tx('¿Retirar {0} de {1}? Quien abra la caja recibirá {2}.', fmt(amountNum), register.name, fmt(finalAmount))
        : tx('¿Agregar {0} a {1}? Quien abra la caja recibirá {2}.', fmt(amountNum), register.name, fmt(finalAmount))
    if (!(await confirmDialog(msg, { confirmText: isExpense ? tx('Registrar gasto') : isWithdrawal ? tx('Registrar retiro') : tx('Agregar efectivo'), danger: isOutflow }))) return
    setLoading(true)
    try {
      await addClosedRegisterMovement(register.id, {
        type, amount: amountNum,
        personId: isOutflow ? personId : null,
        destination: isWithdrawal ? destination : null,
        destinationOther: isWithdrawal && destination === 'OTHER' ? destinationOther.trim() : null,
        reference: reference.trim() || null,
        concept: concept.trim() || null,
        receiptPath: isExpense ? receiptPath || null : null,
        countedRemaining: didCount ? remainingNum : null,
      })
      notify(isExpense ? tx('Gasto registrado') : isWithdrawal ? tx('Retiro registrado') : tx('Entrada registrada'), 'success')
      onSaved()
    } catch (err) {
      notify(err.response?.data?.message ?? tx('No se pudo registrar el movimiento'), 'error')
    } finally {
      setLoading(false)
    }
  }

  return (
    <Modal
      title={receiving ? tx('Registrar gasto o retiro') : `${register.name} (cerrada)`}
      subtitle={receiving ? tx('De lo que quedó en la caja y no forma parte de tu fondo.') : tx('Movimiento entre turnos. Lo verá el siguiente cajero al recibir.')}
      onClose={onClose} wide
    >
      <form onSubmit={handleSubmit} className="space-y-4">
        <div role="tablist" aria-label={tx('Tipo de movimiento')} className="grid grid-cols-2 gap-1 p-1 bg-gray-100 rounded-xl">
          {(receiving
            ? [{ key: 'EXPENSE', label: tx('Gasto') }, { key: 'WITHDRAWAL', label: tx('Retiro') }]
            : [{ key: 'WITHDRAWAL', label: tx('Retirar') }, { key: 'FLOAT', label: tx('Agregar efectivo') }]).map((t) => (
            <button key={t.key} type="button" role="tab" aria-selected={type === t.key}
              className={`min-h-[40px] rounded-lg text-sm font-semibold ${type === t.key ? 'bg-white shadow text-gray-900' : 'text-gray-600'}`}
              onClick={() => setType(t.key)}>{t.label}</button>
          ))}
        </div>

        <div className="flex justify-between items-center bg-gray-50 rounded-lg p-3">
          <span className="text-sm text-gray-600">
            {receiving ? tx('Excedente') : tx('En caja ahora')}
            {register.pending?.lastUserName && <span className="block text-xs">{tx('Dejó')}{' '}{register.pending.lastUserName}</span>}
          </span>
          <span className="font-bold">{fmt(available)}</span>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <AmountField id="closed-amount" label={isExpense ? tx('Monto del gasto ($)') : isWithdrawal ? tx('Monto a retirar ($)') : tx('Monto a agregar ($)')} value={amount} onChange={setAmount} error={errors.amount} />
          {isWithdrawal ? (
            <div>
              <DestinationSelect id="closed-destination" value={destination} onChange={setDestination} other={destinationOther} onOtherChange={setDestinationOther} otherError={errors.destinationOther} />
              {errors.destination && <p className="text-red-600 text-xs mt-1">{errors.destination}</p>}
            </div>
          ) : (
            <div>
              <label htmlFor="closed-concept" className="text-xs font-medium text-gray-600 block mb-1">{isExpense ? tx('Concepto') : tx('Motivo (opcional)')}</label>
              <input id="closed-concept" className="input" value={concept} onChange={(e) => setConcept(e.target.value)} placeholder={isExpense ? tx('Ej. Pago de garrafón') : tx('Ej. Cambio para el día')} />
              {errors.concept && <p className="text-red-600 text-xs mt-1">{errors.concept}</p>}
            </div>
          )}
        </div>
        {isOutflow && (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <PersonSelect id="closed-person" label={isExpense ? tx('¿Quién hizo el gasto?') : tx('¿Quién retira?')} people={people} value={personId} onChange={setPersonId} />
              {errors.person && <p className="text-red-600 text-xs mt-1">{errors.person}</p>}
            </div>
            <div>
              <label htmlFor="closed-reference" className="text-xs font-medium text-gray-600 block mb-1">{tx('Referencia (opcional)')}</label>
              <input id="closed-reference" className="input" value={reference} onChange={(e) => setReference(e.target.value)} placeholder={tx('Folio, sobre...')} />
            </div>
          </div>
        )}
        {isExpense && <ReceiptInput value={receiptPath} onChange={setReceiptPath} />}
        {exceeds && <p className="text-sm text-red-700">{receiving ? tx('El excedente es de {0}.', fmt(available)) : tx('Solo hay {0} en la caja.', fmt(current))}</p>}

        {!receiving && (
        <div className="border border-gray-200 rounded-xl p-3 space-y-3">
          <label className="flex gap-3 items-start cursor-pointer">
            <input type="checkbox" className="mt-0.5 w-4 h-4" checked={didCount} onChange={(e) => setDidCount(e.target.checked)} />
            <span>
              <span className="block text-sm font-semibold">{tx('Conté lo que queda en la caja')}</span>
              <span className="block text-xs text-gray-500">{tx('Recomendado: el siguiente cajero recibirá sobre tu conteo.')}</span>
            </span>
          </label>
          {didCount && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 items-end">
              <AmountField id="closed-remaining" label={tx('Quedan ($)')} value={remaining} onChange={setRemaining} error={errors.remaining} />
              {remainingNum != null && (
                Math.round((remainingNum - expectedRemaining) * 100) === 0
                  ? <p className="text-sm font-semibold text-green-700 pb-2">{tx('✓ Coincide con lo esperado')}</p>
                  : <p className="text-sm font-semibold text-amber-800 pb-2">{tx('Esperado')}{' '}{fmt(expectedRemaining)}</p>
              )}
            </div>
          )}
        </div>
        )}

        {!receiving && amountNum != null && !exceeds && (
          <p className="text-sm text-blue-900 bg-blue-50 rounded-lg p-3">
           {tx('La entrega pendiente de')}{' '}{register.name}{' '}{tx('queda en')}{' '}<strong>{fmt(finalAmount)}</strong>{didCount ? tx(' y queda como contada por ti') : ''}{tx('. Quien abra la caja verá este movimiento en el desglose.')}
          </p>
        )}

        <div className="flex gap-2 justify-end">
          <button type="button" className="btn-secondary" onClick={onClose}>{tx('Cancelar')}</button>
          <button type="submit" className={isOutflow ? 'btn-danger disabled:opacity-50' : 'bg-green-700 hover:bg-green-800 text-white font-medium px-4 py-2 rounded-lg disabled:opacity-50'} disabled={loading || exceeds}>
            {loading ? '...' : isExpense ? tx('Registrar gasto') : isWithdrawal ? tx('Registrar retiro') : tx('Agregar efectivo')}
          </button>
        </div>
      </form>
    </Modal>
  )
}

/**
 * Forzar el cierre del corte de otro (p. ej. se fue sin cerrar), indicando cómo se contó
 * el efectivo: en persona, a distancia (reportado por el cajero) o sin contar.
 */
export function ForceCloseModal({ register, people, onClose, onSaved }) {
  const { notify, confirmDialog } = useNotify()
  const cut = register.openCut
  const [method, setMethod] = useState('ADMIN_IN_PERSON')
  const [counted, setCounted] = useState('')
  const [reportedById, setReportedById] = useState(cut.userId)
  const [evidencePath, setEvidencePath] = useState('')
  const [reason, setReason] = useState('')
  const [errors, setErrors] = useState({})
  const [loading, setLoading] = useState(false)
  const countedNum = toAmount(counted)
  const reporterName = people.find((p) => p.id === reportedById)?.name ?? cut.userName

  async function handleSubmit(e) {
    e.preventDefault()
    const errs = {}
    if (method !== 'NOT_COUNTED' && countedNum == null) errs.counted = tx('Captura el monto contado')
    if (countedNum != null && countedNum > MAX_AMOUNT) errs.counted = ''
    if (method === 'REMOTE_REPORTED' && !reportedById) errs.reported = tx('Indica quién reportó')
    if (!reason.trim()) errs.reason = tx('Escribe el motivo del cierre forzado')
    if (reason.length > 200) errs.reason = tx('El motivo no puede tener más de 200 caracteres')
    setErrors(errs)
    if (Object.keys(errs).length > 0) return
    if (!(await confirmDialog(tx('¿Forzar el cierre del corte #{0} de {1}?', cut.id, cut.userName), { confirmText: tx('Forzar cierre') }))) return
    setLoading(true)
    try {
      await forceCloseCashCut(cut.id, {
        countMethod: method,
        countedAmount: method === 'NOT_COUNTED' ? null : countedNum,
        reportedById: method === 'REMOTE_REPORTED' ? reportedById : null,
        evidencePath: method === 'REMOTE_REPORTED' ? (evidencePath || null) : null,
        reason: reason.trim(),
      })
      notify(tx('Corte cerrado'), 'success')
      onSaved()
    } catch (err) {
      notify(err.response?.data?.message ?? tx('No se pudo cerrar el corte'), 'error')
    } finally {
      setLoading(false)
    }
  }

  const resultLabel = method === 'ADMIN_IN_PERSON' ? tx('Contado por ti (en persona)')
    : method === 'REMOTE_REPORTED' ? tx('Reportado por {0} a distancia', reporterName) : tx('No contado')

  return (
    <Modal title={tx('Forzar cierre · {0}', register.name)} subtitle={tx('Corte #{0} de {1} · efectivo esperado {2}', cut.id, cut.userName, fmt(cut.expectedCash))} onClose={onClose} wide>
      <form onSubmit={handleSubmit} className="space-y-4">
        <fieldset className="space-y-2">
          <legend className="text-xs font-medium text-gray-600 mb-1">{tx('¿Cómo se contó el efectivo?')}</legend>
          {[
            { value: 'ADMIN_IN_PERSON', title: tx('Contado en persona'), desc: tx('Lo conté yo frente a la caja.') },
            { value: 'REMOTE_REPORTED', title: tx('Contado a distancia'), desc: tx('El cajero contó y me reportó la cantidad (llamada, mensaje o foto).') },
            { value: 'NOT_COUNTED', title: tx('No se contó'), desc: tx('Se entrega el efectivo esperado; el siguiente cajero lo verifica al recibir.') },
          ].map((o) => (
            <label key={o.value} className={`flex gap-3 items-start p-3 rounded-xl cursor-pointer ${method === o.value ? 'border-2 border-purple-600 bg-purple-50' : 'border border-gray-200'}`}>
              <input type="radio" name="count-method" className="mt-1 w-4 h-4" checked={method === o.value} onChange={() => setMethod(o.value)} />
              <span><span className="block font-semibold text-sm">{o.title}</span><span className="block text-sm text-gray-500">{o.desc}</span></span>
            </label>
          ))}
        </fieldset>

        {method !== 'NOT_COUNTED' && (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <AmountField id="force-counted" label={method === 'REMOTE_REPORTED' ? tx('Monto reportado ($)') : tx('Monto contado ($)')} value={counted} onChange={setCounted} error={errors.counted} />
            {method === 'REMOTE_REPORTED' && (
              <div>
                <PersonSelect id="force-reporter" label={tx('¿Quién lo reportó?')} people={people} value={reportedById} onChange={setReportedById} />
                {errors.reported && <p className="text-red-600 text-xs mt-1">{errors.reported}</p>}
              </div>
            )}
          </div>
        )}
        {method === 'REMOTE_REPORTED' && (
          <ReceiptInput value={evidencePath} onChange={setEvidencePath} label={tx('Evidencia (opcional): foto del efectivo o captura del mensaje')} />
        )}

        <div>
          <label htmlFor="force-reason" className="text-xs font-medium text-gray-600 block mb-1">{tx('Motivo del cierre forzado')}{' '}<span className="text-red-500">*</span></label>
          <input id="force-reason" className="input" value={reason} onChange={(e) => setReason(e.target.value)} placeholder={tx('Ej. Salió antes y no cerró su corte')} />
          {errors.reason && <p className="text-red-600 text-xs mt-1">{errors.reason}</p>}
        </div>

        <p className="text-sm text-gray-700 bg-gray-50 rounded-lg p-3">
         {tx('La entrega quedará como')}{' '}<strong>«{resultLabel}»</strong>{tx('. Si el siguiente cajero cuenta otra cantidad, la diferencia se asocia a este conteo.')}
        </p>

        <div className="flex gap-2 justify-end">
          <button type="button" className="btn-secondary" onClick={onClose}>{tx('Cancelar')}</button>
          <button type="submit" className="btn-danger" disabled={loading}>{loading ? '...' : tx('Forzar cierre')}</button>
        </div>
      </form>
    </Modal>
  )
}

/**
 * Resolver la diferencia de una entrega: fue un retiro no registrado (se registra con su
 * fecha real), un faltante confirmado o un error de conteo. La diferencia nunca se borra.
 */
export function ResolveHandoverModal({ handover, people, onClose, onSaved }) {
  const { user } = useAuth()
  const { notify, confirmDialog } = useNotify()
  const diff = Number(handover.difference ?? 0)
  const [resolution, setResolution] = useState(diff < 0 ? 'UNREGISTERED_WITHDRAWAL' : 'COUNT_ERROR')
  const [amount, setAmount] = useState(diff < 0 ? String(Math.abs(diff)) : '')
  const [occurredAt, setOccurredAt] = useState('')
  const [personId, setPersonId] = useState(user?.id ?? null)
  const [destination, setDestination] = useState(null)
  const [destinationOther, setDestinationOther] = useState('')
  // Responsable del faltante: por default quien entregó, salvo que el último conteo lo haya
  // hecho un admin (entonces no es seguro que la diferencia sea suya y se elige a mano).
  const [responsibleId, setResponsibleId] = useState(handover.receivedCountMethod === 'ADMIN_IN_PERSON' ? null : (handover.fromUserId ?? null))
  const [note, setNote] = useState('')
  const [errors, setErrors] = useState({})
  const [loading, setLoading] = useState(false)
  const isShortage = resolution === 'SHORTAGE' && diff < 0
  const responsibleName = people.find((p) => p.id === responsibleId)?.name

  async function handleSubmit(e) {
    e.preventDefault()
    const errs = {}
    const amountNum = toAmount(amount)
    if (isShortage && !responsibleId) errs.responsible = tx('Indica quién es responsable del faltante')
    if (resolution === 'UNREGISTERED_WITHDRAWAL') {
      if (amountNum == null || amountNum <= 0) errs.amount = tx('Captura el monto retirado')
      if (!destination) errs.destination = tx('Indica el destino del dinero')
      if (destination === 'OTHER' && !destinationOther.trim()) errs.destinationOther = tx('Escribe el destino')
    }
    if (!note.trim()) errs.note = tx('La nota es obligatoria')
    if (note.length > 200) errs.note = tx('La nota no puede tener más de 200 caracteres')
    setErrors(errs)
    if (Object.keys(errs).length > 0) return
    const label = resolution === 'UNREGISTERED_WITHDRAWAL' ? tx('retiro no registrado')
      : resolution === 'COUNT_ERROR' ? tx('error de conteo') : (diff < 0 ? tx('faltante confirmado') : tx('sobrante confirmado'))
    const msg = isShortage
      ? tx('¿Resolver como faltante confirmado? Se generará un faltante de {0} a cargo de {1}.', fmt(Math.abs(diff)), responsibleName ?? tx('la persona elegida'))
      : tx('¿Resolver la diferencia como «{0}»? Quedará registrada y no se puede deshacer.', label)
    if (!(await confirmDialog(msg, { confirmText: tx('Resolver'), danger: false }))) return
    setLoading(true)
    try {
      await resolveHandover(handover.cutId, {
        resolution, note: note.trim(),
        ...(isShortage && { responsibleId }),
        ...(resolution === 'UNREGISTERED_WITHDRAWAL' && {
          amount: amountNum, personId, destination,
          destinationOther: destination === 'OTHER' ? destinationOther.trim() : null,
          occurredAt: occurredAt ? `${occurredAt}:00` : null,
        }),
      })
      notify(tx('Diferencia resuelta'), 'success')
      onSaved()
    } catch (err) {
      notify(err.response?.data?.message ?? tx('No se pudo resolver la diferencia'), 'error')
    } finally {
      setLoading(false)
    }
  }

  return (
    <Modal
      title={tx('Resolver diferencia de entrega')}
      subtitle={tx('{0} · de {1} ({2}) a {3} ({4})', handover.registerName ?? tx('Caja'), handover.fromUserName ?? '—', fmtDate(handover.fromClosedAt), handover.toUserName, fmtDate(handover.toOpenedAt))}
      onClose={onClose} wide
    >
      <form onSubmit={handleSubmit} className="space-y-4">
        <div className="bg-gray-50 rounded-lg p-3 space-y-1.5 text-sm">
          <SummaryRow label={tx('Debía recibir')}>{fmt(handover.expected)}</SummaryRow>
          <SummaryRow label={tx('Contó {0}', handover.toUserName)}>{fmt(handover.received)}</SummaryRow>
          <div className="border-t border-gray-200 pt-1.5">
            <SummaryRow label={tx('Diferencia')} strong><span className={diff < 0 ? 'text-red-700' : 'text-amber-800'}>{diff < 0 ? '−' : '+'}{fmt(Math.abs(diff))}</span></SummaryRow>
          </div>
          {/* Quien contó por última vez puede no ser quien entregó (un admin pudo contar al
              retirar con la caja cerrada); solo se nombra cuando es seguro que fue él. */}
          <CountBadge method={handover.receivedCountMethod} name={handover.receivedCountMethod === 'ADMIN_IN_PERSON' ? null : handover.fromUserName} />
          {handover.receiveNote && <p className="text-gray-600">{tx('Nota de')}{' '}{handover.toUserName}: «{handover.receiveNote}»</p>}
        </div>

        <fieldset className="space-y-2">
          <legend className="text-xs font-medium text-gray-600 mb-1">{tx('¿Qué pasó?')}</legend>
          {[
            ...(diff < 0 ? [{ value: 'UNREGISTERED_WITHDRAWAL', title: tx('Fue un retiro que no se registró'), desc: tx('Se registra el retiro con su fecha real, marcado como «registrado después».') }] : []),
            { value: 'SHORTAGE', title: diff < 0 ? tx('Faltante confirmado') : tx('Sobrante confirmado'), desc: diff < 0 ? tx('El dinero no apareció: se genera un faltante a cargo de una persona, que podrá pagarlo o abonarlo.') : tx('La diferencia queda registrada en esta entrega.') },
            { value: 'COUNT_ERROR', title: tx('Error de conteo'), desc: tx('Se volvió a contar y el dinero sí coincide; si el corte sigue abierto, su fondo se corrige.') },
          ].map((o) => (
            <label key={o.value} className={`flex gap-3 items-start p-3 rounded-xl cursor-pointer ${resolution === o.value ? 'border-2 border-purple-600 bg-purple-50' : 'border border-gray-200'}`}>
              <input type="radio" name="resolution" className="mt-1 w-4 h-4" checked={resolution === o.value} onChange={() => setResolution(o.value)} />
              <span><span className="block font-semibold text-sm">{o.title}</span><span className="block text-sm text-gray-500">{o.desc}</span></span>
            </label>
          ))}
        </fieldset>

        {isShortage && (
          <div className="space-y-2">
            <PersonSelect id="resolve-responsible" label={tx('¿Quién es responsable del faltante?')} people={people} value={responsibleId} onChange={setResponsibleId} />
            {errors.responsible && <p className="text-red-600 text-xs">{errors.responsible}</p>}
            <p className="text-sm text-red-900 bg-red-50 rounded-lg p-3">
             {tx('Se generará un faltante de')}{' '}<strong>{fmt(Math.abs(diff))}</strong>{responsibleName ? <>{' '}{tx('a cargo de')}{' '}<strong>{responsibleName}</strong></> : ''}{tx('. Se cobra desde la pestaña')}{' '}<strong>{tx('Faltantes')}</strong>{' '}{tx('(pago completo o abonos).')}
            </p>
          </div>
        )}

        {resolution === 'UNREGISTERED_WITHDRAWAL' && (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <AmountField id="resolve-amount" label={tx('Monto retirado ($)')} value={amount} onChange={setAmount} error={errors.amount} />
            <div>
              <label htmlFor="resolve-when" className="text-xs font-medium text-gray-600 block mb-1">{tx('¿Cuándo se retiró?')}</label>
              <input id="resolve-when" type="datetime-local" className="input" value={occurredAt} onChange={(e) => setOccurredAt(e.target.value)} />
            </div>
            <PersonSelect id="resolve-person" label={tx('¿Quién retiró?')} people={people} value={personId} onChange={setPersonId} />
            <div>
              <DestinationSelect id="resolve-destination" value={destination} onChange={setDestination} other={destinationOther} onOtherChange={setDestinationOther} otherError={errors.destinationOther} />
              {errors.destination && <p className="text-red-600 text-xs mt-1">{errors.destination}</p>}
            </div>
          </div>
        )}

        <div>
          <label htmlFor="resolve-note" className="text-xs font-medium text-gray-600 block mb-1">{tx('Nota')}{' '}<span className="text-red-500">*</span></label>
          <textarea id="resolve-note" className="input" rows={2} value={note} onChange={(e) => setNote(e.target.value)} />
          {errors.note && <p className="text-red-600 text-xs mt-1">{errors.note}</p>}
        </div>

        <p className="text-sm text-gray-700 bg-gray-50 rounded-lg p-3">
         {tx('La diferencia no se borra: queda como')}{' '}<strong>{tx('Resuelta')}</strong>{tx(', con quién la resolvió, cuándo y la causa.')}
        </p>

        <div className="flex gap-2 justify-end">
          <button type="button" className="btn-secondary" onClick={onClose}>{tx('Cancelar')}</button>
          <button type="submit" className="btn-primary" disabled={loading}>{loading ? '...' : tx('Resolver diferencia')}</button>
        </div>
      </form>
    </Modal>
  )
}
