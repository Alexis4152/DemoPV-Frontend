import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { getSalesSummary } from '../api/reports'
import { getOpenCashCutForDashboard } from '../api/cashCuts'
import { searchProducts } from '../api/products'
import { getApartadosPendingCount } from '../api/apartados'
import { useAuth } from '../context/AuthContext'
import { todayLocalDateStr } from '../utils/date'
import usePolling from '../hooks/usePolling'
import { tx, LOCALE } from '../i18n'

/**
 * Tarjeta de indicador (KPI) reutilizada por el Dashboard para mostrar un valor
 * destacado (ej. ventas del mes) con una etiqueta y, opcionalmente, un subtítulo.
 *
 * Si recibe `to`, la tarjeta completa es un link (con hover) hacia esa ruta — usado por
 * "Stock bajo" para llevar directo a Inventario con el filtro ya aplicado; el resto de
 * las tarjetas no son clicables (no pasan `to`).
 */
function StatCard({ label, value, sub, color, to }) {
  const content = (
    <>
      <p className="text-sm text-gray-500">{label}</p>
      <p className={`text-2xl font-bold mt-1 ${color}`}>{value}</p>
      {sub && <p className="text-xs text-gray-400 mt-1">{sub}</p>}
    </>
  )
  if (to) {
    return <Link to={to} className="card hover:shadow-md transition-shadow block">{content}</Link>
  }
  return <div className="card">{content}</div>
}

// Formatea un número como moneda MXN para mostrarlo en las tarjetas de indicadores.
function fmt(n) {
  return new Intl.NumberFormat(LOCALE, { style: 'currency', currency: 'MXN' }).format(n ?? 0)
}

/**
 * Tarjeta "Venta diaria": venta del día en curso y, si el ADMIN configuró una meta
 * (`Tienda.dailySalesGoal`, pantalla "Datos de la tienda"), el monto meta y el % de
 * avance con una barra de progreso. Sin meta configurada, solo se muestra la venta del
 * día. Enlaza a Ventas con el filtro del día en curso ya aplicado.
 */
// `total` es lo vendido hoy (sin restar devoluciones: esas van en su propia tarjeta) y es
// contra lo que se mide la meta; `net` es lo que queda después de las devoluciones de hoy.
function DailySalesCard({ total, net, refunds, goal, to }) {
  const hasGoal = goal != null && Number(goal) > 0
  const pct = hasGoal ? Math.min(Math.round((total / goal) * 100), 100) : null
  const barColor = pct >= 100 ? 'bg-green-600' : pct >= 50 ? 'bg-amber-500' : 'bg-purple-600'
  return (
    <Link to={to} className="card hover:shadow-md transition-shadow block">
      <p className="text-sm text-gray-500">{tx('Venta diaria')}</p>
      <p className="text-2xl font-bold mt-1 text-purple-700">{fmt(total)}</p>
      {Number(refunds) > 0 && <p className="text-xs text-gray-500 mt-0.5">{tx('Neto después de devoluciones:')}{' '}<span className={Number(net) < 0 ? 'text-red-600 font-medium' : 'font-medium'}>{fmt(net)}</span></p>}
      {hasGoal ? (
        <>
          <p className="text-xs text-gray-400 mt-1">{tx('Meta:')}{' '}{fmt(goal)} · {pct}%</p>
          <div className="h-1.5 bg-gray-100 rounded-full mt-2 overflow-hidden">
            <div className={`h-full ${barColor}`} style={{ width: `${pct}%` }} />
          </div>
        </>
      ) : (
        <p className="text-xs text-gray-400 mt-1">{tx('Sin meta definida')}</p>
      )}
    </Link>
  )
}

/**
 * Pantalla de inicio ("Dashboard") con un resumen general del estado de la tienda del
 * usuario en sesión (o de todas las tiendas si es `SUPER_ADMIN`, según lo que el backend
 * decida filtrar). Sirve a todos los roles con la sección `DASHBOARD` habilitada.
 *
 * Muestra cinco indicadores: ventas totales del mes en curso, venta del día en curso
 * (contra la meta diaria configurada en "Datos de la tienda", si hay una), ticket
 * promedio, si hay un corte de caja abierto en este momento, y cantidad de productos con
 * stock bajo; además de accesos rápidos a Punto de Venta, Inventario, Apartados y Reportes.
 *
 * Cuando hay productos en stock bajo, esa tarjeta es un link a Inventario con el filtro
 * "Stock bajo" ya aplicado (`?availability=lowStock`, que `Inventory.jsx` lee al montar);
 * si no hay ninguno, la tarjeta no es clicable (no tendría nada que filtrar). "Ventas del
 * mes" y "Venta diaria" enlazan a Ventas con el rango de fechas correspondiente ya aplicado
 * (`?from=...&to=...`, que `Sales.jsx` lee al montar) y "Corte de caja" enlaza directo a
 * Cortes de Caja (sin filtro — solo lleva a la pantalla, sin importar si hay uno abierto).
 *
 * Cada tarjeta y acceso rápido depende del "Ver" de su módulo en Roles y Permisos
 * (`hasSection`): si el rol no ve Historial de ventas, no salen Ventas del mes / Venta
 * diaria / Ticket promedio; sin Cortes de Caja no sale "Corte de caja"; sin Inventario no
 * salen "Stock bajo" ni su acceso rápido; y lo mismo para Punto de Venta, Apartados y
 * Reportes. Tampoco se consulta el dato de una tarjeta oculta.
 *
 * Cada indicador se obtiene de un endpoint distinto y se cargan en paralelo (no bloqueante
 * entre sí); si alguno falla, simplemente no se muestra su valor (los `.catch(() => {})`
 * evitan que un error en un indicador tumbe a los demás).
 */
// Rango de fechas fijo: del día 1 del mes actual a hoy. Se usa tanto para pedir el
// resumen de ventas del mes como para armar el link de "Ventas del mes" hacia Sales.jsx
// (`?from=...&to=...`), así que vive fuera del componente en vez de dentro del useEffect.
function currentMonthRange() {
  const today = todayLocalDateStr()
  const firstOfMonth = today.slice(0, 8) + '01'
  return { firstOfMonth, today }
}

export default function Dashboard() {
  const { user, hasSection } = useAuth()
  const canSales = hasSection('SALES')
  const canCashCuts = hasSection('CASH_CUTS')
  const canInventory = hasSection('INVENTORY')
  const canPos = hasSection('POS')
  const canApartados = hasSection('APARTADOS')
  const canReports = hasSection('REPORTS')
  const hasStats = canSales || canCashCuts || canInventory
  const [summary, setSummary] = useState(null)
  const [todaySummary, setTodaySummary] = useState(null)
  const [cashCut, setCashCut] = useState(null)
  const [lowStock, setLowStock] = useState(0)
  const [pendingApartados, setPendingApartados] = useState(0)
  const { firstOfMonth, today } = currentMonthRange()

  // Apartados PENDING (por revisar), para el acceso rápido de abajo — mismo conteo que
  // el badge del sidebar (Layout.jsx). Es lo ÚNICO del Dashboard que se refresca solo
  // (ver `usePolling` abajo): el resto de los indicadores solo se consulta al entrar al
  // módulo, montado aparte para no arrastrarlos al polling de este.
  function loadPendingApartados() {
    if (!canApartados) return
    getApartadosPendingCount()
      .then((r) => setPendingApartados(r.data.data ?? 0))
      .catch(() => {})
  }

  useEffect(() => {
    if (canSales) {
      getSalesSummary(firstOfMonth, today)
        .then((r) => setSummary(r.data.data))
        .catch(() => {})

      // Venta del día en curso, para la tarjeta "Venta diaria" (venta vs. meta configurada).
      getSalesSummary(today, today)
        .then((r) => setTodaySummary(r.data.data))
        .catch(() => {})
    }

    // Corte de caja abierto (si existe) en este momento, para el indicador "Corte de caja".
    if (canCashCuts) {
      getOpenCashCutForDashboard()
        .then((r) => setCashCut(r.data.data))
        .catch(() => {})
    }

    // Solo se usa el conteo de resultados (no la lista completa) para el indicador de
    // stock bajo; el size:200 es un límite práctico para no traer más de lo necesario.
    if (canInventory) {
      searchProducts({ lowStock: true, size: 200 })
        .then((r) => setLowStock(r.data.data?.length ?? 0))
        .catch(() => {})
    }

    loadPendingApartados()
  }, [])

  // Refresca solo el conteo de apartados pendientes, cada Tienda.pollingIntervalSeconds
  // (ajustable en "Datos de la tienda") y también al recuperar el foco de la pestaña.
  usePolling(loadPendingApartados, user?.tienda?.pollingIntervalSeconds)

  return (
    <div>
      <div className="flex flex-wrap items-center justify-between gap-3 mb-6">
        <h2 className="text-2xl font-bold text-gray-900">{tx('Inicio')}</h2>
        {/* Acceso directo al escaparate público, igual que el botón "Abrir tienda en línea"
            de Apartados.jsx/StoreInfo.jsx — arriba a la derecha de la página. */}
        {user?.tienda?.apartadosEnabled && user?.tienda?.publicSlug && (
          <a
            href={`/apartar/${user.tienda.publicSlug}`} target="_blank" rel="noopener noreferrer"
            className="inline-flex items-center gap-1 text-sm text-purple-600 hover:text-purple-800 font-medium"
          >
           {tx('🌐 Tienda en línea ↗')}
          </a>
        )}
      </div>

      {hasStats && (
      <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6 gap-4 mb-8">
        {canSales && (<>
        <StatCard
          label={tx('Ventas del mes')}
          value={fmt(summary?.grossSales ?? summary?.totalSales)}
          sub={`${summary?.totalTransactions ?? 0} transacciones${Number(summary?.refundsTotal) > 0 ? tx(' · neto {0}', fmt(summary.totalSales)) : ''}`}
          color="text-purple-700"
          to={`/sales?from=${firstOfMonth}&to=${today}`}
        />
        <DailySalesCard
          total={todaySummary?.grossSales ?? todaySummary?.totalSales ?? 0}
          net={todaySummary?.totalSales ?? 0}
          refunds={todaySummary?.refundsTotal}
          goal={user?.tienda?.dailySalesGoal}
          to={`/sales?from=${today}&to=${today}`}
        />
        {/* Devoluciones hechas hoy (de ventas de cualquier día): no se restan de la Venta
            diaria (ahí solo se ve el neto como dato aparte). Enlaza a Ventas filtrando "Devuelta", sin fecha: la venta devuelta
            hoy pudo ser de días anteriores. */}
        <StatCard
          label={tx('Devoluciones de hoy')}
          value={fmt(todaySummary?.refundsTotal)}
          sub={`${todaySummary?.refundsCount ?? 0} ${todaySummary?.refundsCount === 1 ? tx('venta devuelta') : tx('ventas devueltas')}`}
          color={Number(todaySummary?.refundsTotal) > 0 ? 'text-red-600' : 'text-gray-400'}
          to="/sales?status=REFUNDED"
        />
        <StatCard
          label={tx('Ticket promedio')}
          value={fmt(summary?.grossAverageTicket ?? summary?.averageTicket)}
          color="text-blue-600"
        />
        </>)}
        {canCashCuts && (
        <StatCard
          label={tx('Corte de caja')}
          value={cashCut ? 'Abierto' : 'Cerrado'}
          sub={cashCut ? tx('Desde {0}', new Date(cashCut.openedAt).toLocaleString(LOCALE)) : ''}
          color={cashCut ? 'text-green-600' : 'text-gray-400'}
          to="/cash-cuts"
        />
        )}
        {canInventory && (
        <StatCard
          label={tx('Stock bajo')}
          value={lowStock}
          sub={lowStock > 0 ? tx('Ver en inventario →') : tx('productos con bajo inventario')}
          color={lowStock > 0 ? 'text-red-600' : 'text-green-600'}
          to={lowStock > 0 ? '/inventory?availability=lowStock' : undefined}
        />
        )}
      </div>
      )}

      <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 gap-4">
        {canPos && (
        <Link to="/pos" className="card hover:shadow-md transition-shadow flex items-center gap-4 cursor-pointer">
          <span className="text-3xl">🛒</span>
          <div>
            <p className="font-semibold text-gray-900">{tx('Nueva Venta')}</p>
            <p className="text-sm text-gray-500">{tx('Ir al punto de venta')}</p>
          </div>
        </Link>
        )}
        {canInventory && (
        <Link to="/inventory" className="card hover:shadow-md transition-shadow flex items-center gap-4 cursor-pointer">
          <span className="text-3xl">📦</span>
          <div>
            <p className="font-semibold text-gray-900">{tx('Inventario')}</p>
            <p className="text-sm text-gray-500">{tx('Gestionar productos')}</p>
          </div>
        </Link>
        )}
        {canApartados && (
        <div className="card hover:shadow-md transition-shadow">
          <Link to="/apartados?status=PENDING" className="flex items-center gap-4 cursor-pointer">
            <span className="relative text-3xl">
              🛍️
              {pendingApartados > 0 && (
                <span className="absolute -top-1.5 -right-2 bg-red-500 text-white text-[10px] leading-none rounded-full min-w-[15px] h-[15px] flex items-center justify-center px-0.5">
                  {pendingApartados > 9 ? '9+' : pendingApartados}
                </span>
              )}
            </span>
            <div>
              <p className="font-semibold text-gray-900">{tx('Apartados')}</p>
              <p className={`text-sm ${pendingApartados > 0 ? 'text-red-600 font-medium' : 'text-gray-500'}`}>
                {pendingApartados}{' '}{pendingApartados === 1 ? tx('pendiente') : tx('pendientes')}
              </p>
            </div>
          </Link>
        </div>
        )}
        {canReports && (
        <Link to="/reports" className="card hover:shadow-md transition-shadow flex items-center gap-4 cursor-pointer">
          <span className="text-3xl">📈</span>
          <div>
            <p className="font-semibold text-gray-900">{tx('Reportes')}</p>
            <p className="text-sm text-gray-500">{tx('Ver estadísticas')}</p>
          </div>
        </Link>
        )}
      </div>
    </div>
  )
}
