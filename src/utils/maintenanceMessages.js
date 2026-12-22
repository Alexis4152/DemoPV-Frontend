import { tx, LOCALE } from '../i18n'

// Plantilla fija del aviso de mantenimiento que ve cualquiera en el Login (cualquier
// tienda, es de plataforma) — lo único que el SUPER_ADMIN elige al programar una ventana
// son las fechas/horas (ver Maintenance.jsx); el resto del texto es siempre este mismo,
// para que el aviso sea consistente sin importar quién lo programe. Login.jsx y la vista
// previa de Maintenance.jsx comparten estas mismas funciones para no tener el texto
// duplicado (y que nunca se desincronicen entre sí).

function formatDay(iso) {
  return new Date(iso).toLocaleDateString(LOCALE, { weekday: 'long', day: 'numeric', month: 'long' })
}

function formatTime(iso) {
  return new Date(iso).toLocaleTimeString(LOCALE, { hour: '2-digit', minute: '2-digit' })
}

/** Aviso que se ve ANTES de que empiece la ventana (fase "SCHEDULED"). */
export function scheduledMaintenanceMessage(startAt, endAt) {
  const sameDay = new Date(startAt).toDateString() === new Date(endAt).toDateString()
  const when = sameDay
    ? tx('el {0}, de {1} a {2} hrs', formatDay(startAt), formatTime(startAt), formatTime(endAt))
    : tx('del {0} a las {1} hrs, hasta el {2} a las {3} hrs', formatDay(startAt), formatTime(startAt), formatDay(endAt), formatTime(endAt))
  return tx('Estimado usuario: tendremos una ventana de mantenimiento programada {0} (hora aproximada). ', when)
    + tx('Durante ese tiempo el sistema podría no estar disponible. Agradecemos tu paciencia.')
}

/**
 * Piezas del aviso del Login en formato calendario (ver components/login/MaintenanceNotice):
 * la hoja del calendario (mes, día, día de la semana), el título y la línea del horario.
 */
export function maintenanceNoticeParts(startAt, endAt, active) {
  const start = new Date(startAt)
  const end = new Date(endAt)
  const time = (d) => d.toLocaleTimeString(LOCALE, { hour: 'numeric', minute: '2-digit' })
  const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1)
  const tileDate = active ? new Date() : start
  const sameDay = start.toDateString() === end.toDateString()
  const shortDay = (d) => d.toLocaleDateString(LOCALE, { weekday: 'short', day: 'numeric' }).replace(/\./g, '').replace(',', '')
  return {
    tileTop: active ? 'HOY' : tileDate.toLocaleDateString(LOCALE, { month: 'short' }).replace('.', '').toUpperCase(),
    dayNum: tileDate.getDate(),
    dayAbbr: tileDate.toLocaleDateString(LOCALE, { weekday: 'short' }).replace('.', '').toUpperCase(),
    eyebrow: active ? tx('ACCESO DE ADMINISTRADOR') : 'MANTENIMIENTO PROGRAMADO',
    title: active ? tx('Mantenimiento en curso') : cap(formatDay(startAt)),
    range: active
      ? tx('Termina aprox. a las {0}', time(end))
      : sameDay
        ? tx('De {0} a {1} (aprox.)', time(start), time(end))
        : tx('Del {0}, {1}, al {2}, {3} (aprox.)', shortDay(start), time(start), shortDay(end), time(end)),
    body: active
      ? tx('Solo el super admin puede entrar mientras termina el mantenimiento.')
      : tx('El sistema podría no estar disponible en ese horario. Agradecemos tu paciencia.'),
  }
}

/** Aviso que se ve MIENTRAS la ventana está en curso (fase "ACTIVE"). */
export function activeMaintenanceMessage(endAt) {
  return tx('Estimado usuario: en este momento estamos realizando mantenimiento al sistema. ')
    + tx('Hora estimada de finalización: {0} hrs. Agradecemos tu paciencia.', formatTime(endAt))
}
