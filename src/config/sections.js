import { tx } from '../i18n'

/**
 * Catálogo de módulos/secciones de la aplicación disponibles para RBAC.
 *
 * Debe reflejar uno a uno el enum `AppSection` del backend: el campo `code` de cada
 * entrada es el mismo string que el backend usa para identificar la sección dentro
 * de un rol (`role.sections`) y dentro de `user.sections` (las secciones habilitadas
 * para el usuario autenticado, derivadas de su rol).
 *
 * Cada entrada define, además del `code`, cómo se representa esa sección en la UI:
 * - `label`: texto mostrado en la navegación.
 * - `icon`: emoji usado como ícono en la navegación.
 * - `to`: ruta de React Router a la que enlaza.
 *
 * Consumido principalmente por:
 * - `Layout.jsx`, para construir el menú de navegación filtrando estas entradas
 *   contra `user.sections` (vía `hasSection` de `AuthContext`).
 * - `PrivateRoute.jsx`, para bloquear el acceso directo por URL a una ruta cuya
 *   sección no esté habilitada para el usuario.
 *
 * Si el backend agrega/renombra un valor de `AppSection`, este arreglo debe
 * actualizarse en conjunto para mantener el RBAC del frontend sincronizado.
 */
export const SECTIONS = [
  { code: 'DASHBOARD', label: tx('Inicio'), icon: '📊', to: '/' },
  { code: 'POS', label: tx('Punto de Venta'), icon: '🛒', to: '/pos' },
  { code: 'INVENTORY', label: tx('Inventario'), icon: '📦', to: '/inventory' },
  { code: 'RAW_MATERIALS', label: tx('Materia prima'), icon: '🧰', to: '/raw-materials' },
  { code: 'SALES', label: tx('Historial de ventas'), icon: '📋', to: '/sales' },
  { code: 'CASH_CUTS', label: tx('Cortes de Caja'), icon: '💰', to: '/cash-cuts' },
  { code: 'APARTADOS', label: tx('Apartados'), icon: '🛍️', to: '/apartados' },
  { code: 'REPORTS', label: tx('Reportes'), icon: '📈', to: '/reports' },
  { code: 'USERS', label: tx('Usuarios'), icon: '👥', to: '/users' },
  { code: 'ROLES', label: tx('Roles y Permisos'), icon: '🔑', to: '/roles' },
  { code: 'OFFERS', label: tx('Ofertas'), icon: '🏷️', to: '/offers' },
]
