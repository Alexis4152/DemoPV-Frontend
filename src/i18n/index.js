/**
 * Idioma de la interfaz (ES | EN), igual que en NexGym (src/i18n/index.js). Estilo gettext: el
 * texto en español ES la clave y {@link tx} busca su traducción en en.json. Si una frase no está en
 * el diccionario se muestra en español: nunca se rompe la pantalla.
 *
 * Es preferencia de cada persona en SU navegador (localStorage), no un dato de la tienda.
 * Cambiar de idioma recarga la página: todo (menús, constantes, fechas) se evalúa de nuevo en el
 * idioma elegido. La sesión se conserva (token en localStorage).
 */
const STORAGE_KEY = 'pos_lang'
export const LANGUAGES = ['es', 'en']

function initial() {
  try {
    const saved = localStorage.getItem(STORAGE_KEY)
    if (LANGUAGES.includes(saved)) return saved
  } catch {
    /* almacenamiento no disponible: español */
  }
  return 'es'
}

export const LANG = initial()
/** Configuración regional para Intl (fechas, números, moneda). La moneda sigue siendo MXN. */
export const LOCALE = LANG === 'en' ? 'en-US' : 'es-MX'

if (typeof document !== 'undefined') document.documentElement.lang = LANG

/** Diccionario del idioma activo. El inglés se descarga solo si se eligió (no pesa para quien usa español). */
let dictionary = {}

/** Se llama antes de montar la app (main.jsx): las constantes de cada pantalla se traducen al importarse. */
export async function loadLanguage() {
  if (LANG === 'en') dictionary = (await import('./en.json')).default
}

export function setLang(lang) {
  if (!LANGUAGES.includes(lang) || lang === LANG) return
  try {
    localStorage.setItem(STORAGE_KEY, lang)
  } catch {
    /* sin almacenamiento: solo esta carga */
  }
  window.location.reload()
}

/** Traduce un texto. Los valores variables van como {0}, {1}…: tx('Hola, {0}', nombre). */
export function tx(text, ...args) {
  let s = Object.prototype.hasOwnProperty.call(dictionary, text) ? dictionary[text] : text
  args.forEach((a, i) => {
    s = s.split(`{${i}}`).join(a ?? '')
  })
  return s
}

/**
 * Traduce un texto que viene del servidor (nombres de reportes, columnas, estados…): si está en el
 * diccionario se muestra en inglés; si no (un nombre de producto, de cliente…), se deja tal cual.
 */
export function txs(text) {
  if (typeof text !== 'string') return text
  return Object.prototype.hasOwnProperty.call(dictionary, text) ? dictionary[text] : text
}
