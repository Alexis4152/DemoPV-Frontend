import { useEffect, useRef, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import {
  getProductsPage, createProduct, updateProduct, adjustStock, deleteProduct, searchProducts, getProductByBarcode, getProductReservedStats,
  getProductImages, uploadProductImage, setPrimaryProductImage, deleteProductImage, getSiblingStock,
  getBulkImportTemplate, bulkImportProducts, getInventoryCountSheetExcel, getInventoryCountSheetPdf,
  getBarcodesMissingCount, generateBarcodes, getBarcodeLabelsPdf, getBarcodeSheetPdf, importStockFile,
} from '../api/products'
import { barcodeNotFoundMessage, foreignTiendaOf } from '../utils/barcode'
import { getCategories } from '../api/categories'
import { useAuth } from '../context/AuthContext'
import { useNotify } from '../context/NotifyContext'
import { resolveMediaUrl } from '../utils/media'
import { openOrDownloadBlob } from '../utils/downloadBlob'
import { resizeImage } from '../utils/resizeImage'
import { listPrinters, getLabelPrinterName, setLabelPrinterName, printLabelsPdf } from '../utils/printer'
import IconButton from '../components/IconButton'
import InventoryMovements from './inventory/InventoryMovements'
import { PencilIcon, SlidersIcon, ArchiveIcon, BarcodeIcon } from '../components/icons'
import ModalCloseButton from '../components/ModalCloseButton'
import useEscapeClose from '../hooks/useEscapeClose'
import useTableSort from '../hooks/useTableSort'
import SortableTh from '../components/SortableTh'
import { tx, LOCALE } from '../i18n'

const fmt = (n) => new Intl.NumberFormat(LOCALE, { style: 'currency', currency: 'MXN' }).format(n ?? 0)

const emptyForm = { name: '', description: '', barcode: '', price: '', cost: '', stock: '', minStock: 5, unit: 'pieza', categoryId: '', isReservable: false, isMadeToOrder: false, apartadoDiscountPercent: '' }
const PAGE_SIZES = [10, 20, 50, 100]

// Mismo límite que ProductImageService en el backend (ver ese archivo) — validarlo aquí
// también evita el viaje redondo al servidor solo para enterarse de que pesa de más, y dice
// el motivo exacto en vez de un error genérico de red al fallar la subida.
const MAX_IMAGE_MB = 5
// Tope de fotos por producto — mismo valor que ProductImageService.MAX_IMAGES_PER_PRODUCT.
const MAX_IMAGES = 3

// Tamaño de etiqueta del PDF de códigos: el del rollo de la impresora de etiquetas. Fijo,
// no lo elige el usuario; para otro rollo, cambiar aquí por otra clave de
// BarcodeLabelPdfService.SIZES (50x25, 51x25, 50x30, 40x30, 60x40).
const LABEL_SIZE = '50x30'
// Aviso de stock bajo: hasta este número de productos se listan los nombres; arriba de
// eso solo se muestra la cantidad.
const LOW_STOCK_NAMES_LIMIT = 10

// Motivos al quitar piezas (mismos valores que StockOutReason en el backend). Las tres
// primeras cuentan como merma en Movimientos.
const OUT_REASONS = [
  { value: 'MERMA_DANADO', label: tx('Merma – dañado') },
  { value: 'MERMA_CADUCADO', label: tx('Merma – caducado') },
  { value: 'MERMA_ROBO', label: tx('Merma – robo/extravío') },
  { value: 'COUNT_DIFFERENCE', label: tx('Diferencia de conteo') },
  { value: 'RETURN_TO_SUPPLIER', label: tx('Devolución a proveedor') },
  { value: 'INTERNAL_USE', label: tx('Uso interno') },
  { value: 'OTHER', label: tx('Otro') },
]
// Nombres que parecen de impresora de etiquetas, para sugerirla/detectarla en QZ Tray.
const LABEL_PRINTER_PATTERN = /aiyin|ayin|label|etiqueta|zebra|xprinter/i

// Con `responseType: 'blob'` un error del backend también llega como Blob — hay que
// leerlo para sacar el `message` del JSON.
async function blobErrorMessage(err, fallback) {
  try {
    const data = err.response?.data
    if (data instanceof Blob) return JSON.parse(await data.text()).message ?? fallback
    return data?.message ?? fallback
  } catch {
    return fallback
  }
}

// Mensaje de error al subir una foto. Un 413 lo contesta el proxy (no el backend) cuando el
// cuerpo excede su límite, así que no trae `message` — se explica aquí en vez de dar el
// error genérico.
function imageUploadError(err, fallback) {
  if (err.response?.status === 413) return tx('La imagen es demasiado pesada para el servidor')
  return err.response?.data?.message ?? fallback
}

// -> los params que espera GET /products/page. Único filtro de disponibilidad que queda
// (ver `lowStockOnly`) es "stock bajo", como un botón de encendido/apagado — los que
// filtraban por historial de ventas ("sin ventas"/"más vendidos") se quitaron junto con
// la columna "Vendidos".
function availabilityParams(lowStockOnly) {
  return lowStockOnly ? { lowStock: true } : {}
}


/**
 * Página "Inventario": administración del catálogo de productos de la tienda del usuario
 * (alta/edición/desactivación) y ajustes manuales de stock fuera del flujo normal de venta
 * (entradas por compra, salidas por merma/corrección). También muestra un aviso persistente
 * con los productos que están en su stock mínimo o por debajo (`lowStockItems`).
 *
 * Paginación server-side (igual patrón que Sales/CashCuts): `GET /products/page` hace la
 * búsqueda de texto, el filtro de categoría y el de stock bajo (`lowStockOnly`, un botón
 * de encendido/apagado, no un combo) todo en el servidor, para que esta pantalla siga
 * respondiendo rápido aunque el catálogo crezca a miles de productos — a diferencia de
 * antes, que traía el catálogo completo de un jalón y filtraba en el cliente. El texto de
 * búsqueda lleva un debounce de 250ms (ver el `useEffect` que llama a `loadPage`) para no
 * pegarle a la API en cada tecla.
 *
 * Control de acceso (vía `hasAction`, solo frontend — el backend es quien realmente lo
 * hace cumplir): permisos de Inventario en Roles y Permisos — "Agregar" (alta), "Editar"
 * (datos del producto), "Eliminar" (desactivar) y "Ajustar stock" (agregar/quitar piezas
 * y "Actualizar existencias"). Admin/supervisor/super admin los tienen todos.
 *
 * Lector de código de barras (altas/bajas): el escaneo se captura a nivel de documento
 * (no hace falta tener el foco en ningún campo en particular — ver el `useEffect` de
 * `onKeyDown` más abajo, que distingue un escaneo de tecleo humano por la velocidad entre
 * teclas) y hace una búsqueda EXACTA por código. Si el código ya existe y el usuario puede
 * editar o desactivar, le pregunta qué quiere hacer (editar, ajustar stock, desactivar);
 * si solo puede ajustar stock, va directo a "Ajustar stock" (modo "Agregar piezas"). Si no
 * existe, abre el modal de "Nuevo producto" con el código ya precargado.
 */
export default function Inventory() {
  const { user, isAdmin, isSuperAdmin, hasAction } = useAuth()
  // Sin ningún límite de descuento de apartados en "Datos de la tienda", el backend
  // rechaza cualquier oferta pública (ProductService#validateApartadoDiscountPercent) —
  // se deshabilita el campo desde aquí en vez de dejar capturar algo que va a fallar.
  const apartadoDiscountsDisabled = user?.tienda?.maxApartadoDiscountAmount == null
    && user?.tienda?.maxApartadoDiscountPercent == null
  const { notify, confirmDialog } = useNotify()
  // Permite llegar con el filtro ya aplicado desde afuera (ej. la tarjeta "Stock bajo" del
  // Dashboard enlaza a `/inventory?availability=lowStock`). Solo se lee al montar — un
  // valor desconocido o ausente cae en 'all', el default de siempre.
  const [searchParams] = useSearchParams()
  const [pageData, setPageData] = useState({ content: [], totalElements: 0, totalPages: 0 })
  const [categories, setCategories] = useState([])
  const [countSheetLoading, setCountSheetLoading] = useState(null)
  // Menú "Más opciones" del encabezado (descargas de inventario y carga masiva).
  const [moreOpen, setMoreOpen] = useState(false)
  // Pestaña activa: 'products' (catálogo) o 'movements' (solo admin/supervisor).
  const [tab, setTab] = useState('products')
  const moreMenuRef = useRef(null)
  // Productos activos sin código (aviso + botón "Generar códigos").
  const [missingBarcodes, setMissingBarcodes] = useState(0)
  const [generatingBarcodes, setGeneratingBarcodes] = useState(false)
  // Modal de impresión de etiquetas: { product } para uno solo, { product: null } para todos.
  const [labelModal, setLabelModal] = useState(null)
  const [labelCopies, setLabelCopies] = useState('1')
  const [labelLoading, setLabelLoading] = useState(false)
  // Impresora de etiquetas (QZ Tray): la guardada en esta computadora o la que se está
  // eligiendo; `labelPrinters` = lista de QZ (null mientras carga, [] si QZ no responde).
  const [labelPrinter, setLabelPrinter] = useState('')
  const [labelPrinters, setLabelPrinters] = useState(null)
  const [choosingPrinter, setChoosingPrinter] = useState(false)
  const [search, setSearch] = useState('')
  const [filterCat, setFilterCat] = useState('')
  // Único filtro de disponibilidad: stock bajo, como botón de encendido/apagado (no un
  // combo — ver `availabilityParams`).
  const [lowStockOnly, setLowStockOnly] = useState(() => searchParams.get('availability') === 'lowStock')
  const [page, setPage] = useState(0)
  // Orden de la tabla por encabezado (se aplica en el servidor; ver useTableSort).
  const tableSort = useTableSort('sort:inventory')
  const onSort = (k) => { tableSort.toggle(k); setPage(0) }
  const [size, setSize] = useState(20)
  // Map productId -> piezas actualmente descontadas del stock por apartados ACTIVE (ya
  // confirmados), para la columna "Apartados" — a propósito NO incluye PENDING, que
  // todavía no descuenta stock real (mostrarlo sería confuso: parecería que ya falta
  // esa pieza cuando en realidad sigue completa en el inventario). Cubre TODO el
  // catálogo (no solo la página actual) porque es un query agregado ligero.
  const [reservedStats, setReservedStats] = useState(new Map())
  // Selección múltiple (checkboxes de la tabla) para marcar/quitar "reservable" en lote —
  // sin esto, habilitar apartados para un catálogo ya existente significaba entrar
  // producto por producto. Solo cubre los productos de la página actual (ver `products`).
  const [selectedIds, setSelectedIds] = useState(() => new Set())
  const [bulkUpdating, setBulkUpdating] = useState(false)
  const [bulkDiscountModal, setBulkDiscountModal] = useState(false)
  const [bulkDiscountValue, setBulkDiscountValue] = useState('')
  const [showModal, setShowModal] = useState(false)
  const [editProduct, setEditProduct] = useState(null)
  const [form, setForm] = useState(emptyForm)
  // Galería de fotos del producto en edición (ver `openEdit`) — pensada sobre todo para
  // exhibirlo en la tienda pública de apartados.
  const [productImages, setProductImages] = useState([])
  const [uploadingImage, setUploadingImage] = useState(false)
  // Fotos elegidas para un producto NUEVO, antes de que exista un id al que subirlas de
  // verdad (ver `handleSave`) — se suben todas justo después de que la creación responde.
  // `previewUrl` es un blob local (URL.createObjectURL), solo para la vista previa.
  const [pendingImages, setPendingImages] = useState([])
  const [adjustModal, setAdjustModal] = useState(null)
  const [adjustDirection, setAdjustDirection] = useState('IN')
  const [adjustQty, setAdjustQty] = useState('')
  const [adjustReason, setAdjustReason] = useState('')
  // Motivo obligatorio al quitar piezas (ver OUT_REASONS); define si cuenta como merma.
  const [adjustOutReason, setAdjustOutReason] = useState('')
  // Errores de validación por campo del modal "Ajustar stock" ({ quantity/reason: mensaje })
  // — aparte de `fieldErrors` del modal de producto, son formularios distintos.
  const [adjustFieldErrors, setAdjustFieldErrors] = useState({})
  const [loading, setLoading] = useState(false)
  // Carga de la tabla paginada (loadPage), separado de `loading` (que es del formulario de
  // guardar/ajustar) para que un refresco en segundo plano de la tabla no deshabilite ni
  // cambie el texto del botón "Guardar"/"Confirmar" de un modal abierto al mismo tiempo.
  const [tableLoading, setTableLoading] = useState(true)
  // Error general del modal de producto (uno solo, para reglas de negocio sin campo
  // asociado — ej. "elige una tienda" — o cualquier fallo que no venga de @Valid).
  const [error, setError] = useState('')
  // Errores de validación por campo del modal de producto: { nombreDelCampo: mensaje },
  // tal como los manda GlobalExceptionHandler#handleValidation — se muestran justo debajo
  // de su input y ponen en rojo el asterisco de "obligatorio" de ese campo (ver handleSave).
  const [fieldErrors, setFieldErrors] = useState({})
  const [lowStockItems, setLowStockItems] = useState([])
  const [adjustNotice, setAdjustNotice] = useState('')
  const [scanCode, setScanCode] = useState('')
  const [choiceModal, setChoiceModal] = useState(null)
  // Modal "Buscar en tiendas asociadas" (ver SiblingStockModal más abajo) — visible para
  // cualquier rol, no solo ADMIN: es una consulta de solo lectura entre sucursales del
  // mismo Supervisor, útil para cualquiera que atienda al cliente en el mostrador.
  const [showSiblingStock, setShowSiblingStock] = useState(false)
  // Modal "Carga masiva" (requiere permiso "Agregar" de Inventario) — `bulkImportResult` queda
  // null mientras no se ha subido nada; una vez subido, se queda con el resumen (creados/
  // errores) para mostrarlo dentro del mismo modal hasta que lo cierren.
  const [bulkImportModal, setBulkImportModal] = useState(false)
  // "Actualizar existencias" (hoja de inventario con "Cantidad real" → stock).
  const [stockImportModal, setStockImportModal] = useState(false)
  const [stockImportFile, setStockImportFile] = useState(null)
  const [stockImporting, setStockImporting] = useState(false)
  const [stockImportResult, setStockImportResult] = useState(null)
  const [bulkImportFile, setBulkImportFile] = useState(null)
  const [bulkImporting, setBulkImporting] = useState(false)
  const [bulkImportResult, setBulkImportResult] = useState(null)
  const scanInputRef = useRef(null)
  const modalOpenRef = useRef(false)

  /**
   * Trae la página actual del catálogo usando `page`/`size`, el texto de búsqueda y los
   * filtros de categoría/disponibilidad vigentes — todo resuelto en el servidor (ver
   * `GET /products/page`). Se re-ejecuta automáticamente (ver el `useEffect` de abajo,
   * con debounce de 250ms sobre el texto) cada vez que cambia cualquiera de esos valores.
   */
  function loadPage() {
    setTableLoading(true)
    setSelectedIds(new Set()) // la página/filtro cambió, la selección anterior ya no corresponde a lo que se ve
    getProductsPage({
      q: search.trim() || undefined,
      categoryId: filterCat || undefined,
      ...availabilityParams(lowStockOnly),
      ...tableSort.params,
      page,
      size,
    }).then((r) => setPageData(r.data.data ?? { content: [], totalElements: 0, totalPages: 0 }))
      .finally(() => setTableLoading(false))
  }

  // Debounce de 250ms sobre el texto de búsqueda (mismo patrón que POS.jsx), para no
  // pegarle a la API en cada tecla; categoría/disponibilidad/página/tamaño no necesitan
  // debounce, son cambios discretos (un select o un botón), así que disparan de inmediato.
  useEffect(() => {
    const t = setTimeout(loadPage, 250)
    return () => clearTimeout(t)
  }, [search, filterCat, lowStockOnly, page, size, tableSort.sort])

  /**
   * Recarga las fuentes de datos "auxiliares" que no dependen de la página/filtro actual:
   * las categorías (para el filtro y el formulario), la lista de productos en stock
   * mínimo o por debajo (`lowStock: true`, hasta 200) que alimenta el aviso amarillo
   * persistente, y las piezas actualmente apartadas por producto (columna "Apartados" —
   * ver `reservedStats`). Se llama al montar y después de cualquier operación que pueda
   * cambiar existencias o catálogo (guardar producto, ajustar stock, desactivar producto),
   * junto con `loadPage()` para refrescar también la tabla.
   */
  function loadAux() {
    getCategories().then((r) => setCategories(r.data.data ?? []))
    searchProducts({ lowStock: true, size: 200 }).then((r) => setLowStockItems(r.data.data ?? []))
    getProductReservedStats().then((r) => setReservedStats(new Map((r.data.data ?? []).map(([id, qty]) => [id, Number(qty)]))))
    getBarcodesMissingCount().then((r) => setMissingBarcodes(Number(r.data.data) || 0)).catch(() => {})
  }

  /** Asigna el consecutivo de la tienda a todos los productos sin código (orden alfabético). */
  async function handleGenerateBarcodes() {
    const msg = tx('Se asignará un código a {0} producto{1} sin código, en orden alfabético. Los códigos generados ya no se podrán modificar. ¿Continuar?', missingBarcodes, missingBarcodes === 1 ? '' : 's')
    if (!(await confirmDialog(msg, { confirmText: tx('Generar códigos'), danger: false }))) return
    setGeneratingBarcodes(true)
    try {
      const r = await generateBarcodes()
      notify(r.data.message ?? tx('Códigos generados'), 'success')
      reloadAll()
    } catch (err) {
      notify(err.response?.data?.message ?? tx('No se pudieron generar los códigos'), 'error')
    } finally {
      setGeneratingBarcodes(false)
    }
  }

  function openLabels(product) {
    setLabelCopies('1')
    setLabelModal({ product })
    const saved = getLabelPrinterName()
    setLabelPrinter(saved)
    // Solo SUPER_ADMIN ve y elige la impresora de etiquetas; los demás usan la que quedó
    // configurada en esta computadora (ver handlePrintLabels).
    setChoosingPrinter(isSuperAdmin && !saved)
    if (isSuperAdmin && !saved) loadLabelPrinters()
  }

  /**
   * Impresora de etiquetas a usar: la elegida/guardada; si no hay ninguna (y no es
   * SUPER_ADMIN, que la elige a mano), la que parezca de etiquetas entre las que ve QZ
   * Tray, y se guarda para la próxima. null si no se encontró.
   */
  async function resolveLabelPrinter() {
    if (labelPrinter) return labelPrinter
    if (isSuperAdmin) return null
    const names = await listPrinters()
    const found = names.find((n) => LABEL_PRINTER_PATTERN.test(n)) || null
    if (found) setLabelPrinterName(found)
    return found
  }

  /** Impresoras que ve QZ Tray, para elegir la de etiquetas (una vez por computadora). */
  async function loadLabelPrinters() {
    setLabelPrinters(null)
    try {
      const names = await listPrinters()
      setLabelPrinters(names)
      // Sugerir la que parezca de etiquetas, sin guardarla hasta que se imprima.
      setLabelPrinter((cur) => cur || names.find((n) => LABEL_PRINTER_PATTERN.test(n)) || '')
    } catch {
      setLabelPrinters([])
    }
  }

  /** Valida las copias y arma el body del PDF; null si no son válidas. */
  function labelRequestBody() {
    const copies = Number(labelCopies)
    if (!Number.isInteger(copies) || copies < 1 || copies > 500) {
      notify(tx('Las copias deben ser de 1 a 500'), 'error')
      return null
    }
    const product = labelModal.product
    return { productIds: product ? [product.id] : [], copies, size: LABEL_SIZE }
  }

  /** Genera el PDF de etiquetas y lo manda directo a la impresora de etiquetas (QZ Tray). */
  async function handlePrintLabels() {
    const body = labelRequestBody()
    if (!body) return
    setLabelLoading(true)
    try {
      let printer
      try {
        printer = await resolveLabelPrinter()
      } catch {
        throw new Error(tx('No se pudo conectar con QZ Tray en esta computadora. Usa "Descargar PDF".'))
      }
      if (!printer) {
        throw new Error(isSuperAdmin
          ? tx('Elige la impresora de etiquetas')
          : tx('No hay impresora de etiquetas configurada en esta computadora. Pide al administrador del portal que la configure, o usa "Descargar PDF".'))
      }
      setLabelPrinterName(printer)
      const pdf = (await getBarcodeLabelsPdf(body)).data
      const [widthMm, heightMm] = LABEL_SIZE.split('x').map(Number)
      await printLabelsPdf(pdf, { widthMm, heightMm })
      notify(tx('Etiquetas enviadas a la impresora'), 'success')
      setLabelModal(null)
    } catch (err) {
      notify(err.response ? await blobErrorMessage(err, tx('No se pudieron generar las etiquetas')) : err.message, 'error')
    } finally {
      setLabelLoading(false)
    }
  }

  /** Respaldo sin QZ Tray (ej. celular): abre el PDF para imprimir o compartir. */
  async function handleDownloadLabels() {
    const body = labelRequestBody()
    if (!body) return
    const product = labelModal.product
    const filename = `etiquetas-${product ? product.barcode : new Date().toISOString().slice(0, 10)}.pdf`
    setLabelLoading(true)
    try {
      await openOrDownloadBlob(() => getBarcodeLabelsPdf(body), filename, 'application/pdf')
      setLabelModal(null)
    } catch (err) {
      notify(await blobErrorMessage(err, tx('No se pudieron generar las etiquetas')), 'error')
    } finally {
      setLabelLoading(false)
    }
  }

  useEffect(() => { loadAux() }, [])

  /** Refresca tabla + datos auxiliares tras una operación que puede afectar a ambos (guardar, ajustar, desactivar). */
  function reloadAll() {
    loadPage()
    loadAux()
  }

  const products = pageData.content ?? []
  const totalElements = pageData.totalElements ?? 0
  const totalPages = pageData.totalPages ?? 0
  const rangeFrom = totalElements === 0 ? 0 : page * size + 1
  const rangeTo = Math.min(totalElements, page * size + products.length)

  /**
   * Abre el modal de producto en modo "alta": limpia el formulario y cualquier error
   * previo. Si viene de un escaneo de un código desconocido (`prefillBarcode`), lo
   * precarga en el formulario para no tener que volver a teclearlo. `pendingImages` se
   * reinicia igual que el resto — las fotos elegidas en un alta cancelada no deben
   * arrastrarse a la siguiente.
   */
  function openNew(prefillBarcode) {
    setEditProduct(null)
    setForm({ ...emptyForm, barcode: prefillBarcode ?? '' })
    setProductImages([])
    pendingImages.forEach((p) => URL.revokeObjectURL(p.previewUrl))
    setPendingImages([])
    setError('')
    setFieldErrors({})
    setShowModal(true)
  }

  /**
   * Abre el modal de producto en modo "edición", precargando el formulario con los datos
   * del producto seleccionado y su galería de fotos (`getProductImages`) — a diferencia de
   * `openNew`, aquí las fotos SÍ se suben al instante (ver `handleUploadImage`), porque el
   * producto ya tiene un id al que asociarlas.
   */
  function openEdit(p) {
    setEditProduct(p)
    setForm({
      name: p.name, description: p.description ?? '', barcode: p.barcode ?? '',
      price: p.price, cost: p.cost ?? '', stock: p.stock,
      minStock: p.minStock, unit: p.unit, categoryId: p.category?.id ?? '',
      isReservable: !!p.isReservable,
      isMadeToOrder: !!p.isMadeToOrder,
      apartadoDiscountPercent: p.apartadoDiscountPercent ?? '',
    })
    setProductImages([])
    getProductImages(p.id).then((r) => setProductImages(r.data.data ?? [])).catch(() => {})
    setError('')
    setFieldErrors({})
    setShowModal(true)
  }

  /** Sube una foto nueva para el producto en edición y refresca la galería del modal. */
  async function handleUploadImage(e) {
    const original = e.target.files?.[0]
    if (!original || !editProduct) return
    setUploadingImage(true)
    try {
      const file = await resizeImage(original)
      if (file.size > MAX_IMAGE_MB * 1024 * 1024) {
        notify(tx('La imagen pesa demasiado — el máximo permitido es {0} MB', MAX_IMAGE_MB), 'error')
        return
      }
      await uploadProductImage(editProduct.id, file)
      const r = await getProductImages(editProduct.id)
      setProductImages(r.data.data ?? [])
    } catch (err) {
      notify(imageUploadError(err, tx('No se pudo subir la foto')), 'error')
    } finally {
      setUploadingImage(false)
      e.target.value = ''
    }
  }

  /**
   * Contraparte de `handleUploadImage` para un producto NUEVO: como todavía no existe un
   * id al que subir la foto, solo la guarda en memoria con una vista previa local
   * (`URL.createObjectURL`) — la subida real ocurre en `handleSave`, justo después de que
   * la creación del producto responde con su id.
   */
  async function handleStageImage(e) {
    const original = e.target.files?.[0]
    if (!original) return
    const file = await resizeImage(original)
    if (file.size > MAX_IMAGE_MB * 1024 * 1024) {
      notify(tx('La imagen pesa demasiado — el máximo permitido es {0} MB', MAX_IMAGE_MB), 'error')
      e.target.value = ''
      return
    }
    setPendingImages((prev) => prev.length >= MAX_IMAGES ? prev : [...prev, { file, previewUrl: URL.createObjectURL(file) }])
    e.target.value = ''
  }

  function handleRemovePendingImage(index) {
    setPendingImages((prev) => {
      URL.revokeObjectURL(prev[index].previewUrl)
      return prev.filter((_, i) => i !== index)
    })
  }

  async function handleSetPrimaryImage(imageId) {
    await setPrimaryProductImage(editProduct.id, imageId)
    const r = await getProductImages(editProduct.id)
    setProductImages(r.data.data ?? [])
  }

  async function handleDeleteImage(imageId) {
    if (!(await confirmDialog(tx('¿Quitar esta foto?'), { confirmText: tx('Quitar') }))) return
    await deleteProductImage(editProduct.id, imageId)
    const r = await getProductImages(editProduct.id)
    setProductImages(r.data.data ?? [])
  }

  /**
   * Abre el modal de "Ajustar stock" para `p` en modo "Agregar piezas" (el modo por
   * default tras un escaneo). `initialQty` deja la cantidad en 1 cuando se abre a raíz de
   * un escaneo (ese primer escaneo ya cuenta como la primera pieza — ver
   * `handleScannedCode`); al abrirse desde el botón "Ajustar" de la tabla se deja vacía,
   * para que el usuario teclee la cantidad a mano sin un valor de partida que no pidió.
   */
  function openAdjust(p, initialQty = '') {
    setAdjustModal(p)
    setAdjustDirection('IN')
    setAdjustQty(initialQty)
    setAdjustReason('')
    setAdjustOutReason('')
    setAdjustFieldErrors({})
  }

  /**
   * Punto único al que llegan tanto el campo "Escanear código de barras" como el listener
   * global de teclado (ver más abajo): busca coincidencia EXACTA por código. Si el producto
   * ya existe, le pregunta al usuario qué quiere hacer (editar o ajustar stock) mediante
   * `choiceModal` — salvo que no tenga permiso de editar (no ADMIN), en cuyo caso va
   * directo a "Ajustar stock", su única opción real. Si no existe, abre "Nuevo producto"
   * con el código ya precargado, para dar de alta sin volver a teclearlo.
   */
  async function handleScannedCode(code) {
    // Con el modal de "Ajustar stock" ya abierto, volver a escanear el MISMO producto suma
    // 1 a la cantidad en vez de reabrir otro modal — así se puede ajustar varias piezas
    // seguidas con la pistola lectora sin tocar el teclado. Un código distinto se ignora
    // con un aviso, en vez de cambiar de producto a medio ajuste.
    if (adjustModal) {
      if (code === adjustModal.barcode) {
        setAdjustQty((q) => String((Number(q) || 0) + 1))
      } else {
        notify(tx('Código "{0}" no coincide con el producto que estás ajustando', code), 'warning')
      }
      return
    }
    const found = (await getProductByBarcode(code).catch(() => null))?.data?.data
    if (found) {
      const canAdjust = hasAction('INVENTORY', 'ADJUST_STOCK')
      if (hasAction('INVENTORY', 'EDIT') || hasAction('INVENTORY', 'DELETE')) setChoiceModal(found)
      else if (canAdjust) openAdjust(found, '1')
      else notify(tx('"{0}" — stock actual: {1} {2}', found.name, found.stock, found.unit), 'info')
    } else if (foreignTiendaOf(code, user?.tienda?.id)) {
      // Código generado de otra tienda: no se ofrece darlo de alta aquí con ese código.
      notify(barcodeNotFoundMessage(code, user?.tienda?.id), 'warning')
    } else if (hasAction('INVENTORY', 'CREATE')) {
      notify(tx('Código "{0}" no encontrado — completa los datos para darlo de alta', code), 'info')
      openNew(code)
    } else {
      notify(tx('Código "{0}" no encontrado', code), 'warning')
    }
  }

  /** Maneja el Enter del campo "Escanear código de barras" (lo manda automáticamente un lector tras "teclear" el código). */
  async function handleScanKeyDown(e) {
    if (e.key !== 'Enter') return
    e.preventDefault()
    const code = scanCode.trim()
    if (!code) return
    setScanCode('')
    await handleScannedCode(code)
    scanInputRef.current?.focus()
  }

  // El listener global de abajo se monta una sola vez (deps `[]`, ver ese efecto) para no
  // reinstalar el listener en cada tecla — así que su callback NO puede llamar directo a
  // `handleScannedCode`: esa función se vuelve a crear en cada render y cerraría sobre un
  // `adjustModal`/`isAdmin` obsoletos (siempre los del montaje inicial), por lo que un
  // segundo escaneo con el modal de ajuste ya abierto nunca lo detectaba y reiniciaba el
  // flujo en vez de sumar. Este ref siempre apunta a la versión más reciente.
  const handleScannedCodeRef = useRef(handleScannedCode)
  useEffect(() => { handleScannedCodeRef.current = handleScannedCode })

  // Mantiene al día si hay algún modal abierto con campos de texto propios (producto, o la
  // elección editar/ajustar), para que el listener global de escaneo no interfiera con lo
  // que el usuario esté tecleando ahí (p. ej. el campo código de barras del formulario de
  // "Nuevo producto"). El modal de "Ajustar stock" queda fuera a propósito: mientras está
  // abierto, seguir escaneando el mismo producto debe sumar a la cantidad (ver
  // `handleScannedCode`), no bloquearse.
  useEffect(() => { modalOpenRef.current = showModal || !!choiceModal || bulkImportModal }, [showModal, choiceModal, bulkImportModal])

  // Captura de escaneo "global": igual que en el POS, una pistola lectora teclea cada
  // carácter en milisegundos y termina con Enter, mucho más rápido que una persona
  // escribiendo a mano — así que no hace falta tener el foco en el campo de escaneo
  // específico. Se descarta cualquier secuencia con tiempo entre teclas mayor a
  // SCAN_GAP_MS (probablemente un Enter humano, no un escaneo) y se ignora mientras haya
  // algún modal abierto o el foco ya esté en el campo de escaneo (que maneja su propio
  // Enter arriba).
  useEffect(() => {
    const SCAN_GAP_MS = 50
    const MIN_CODE_LENGTH = 3
    let buffer = ''
    let lastTime = 0

    function onKeyDown(e) {
      if (modalOpenRef.current || e.ctrlKey || e.metaKey || e.altKey) return
      const now = Date.now()
      const gap = now - lastTime
      lastTime = now

      if (e.key === 'Enter') {
        const code = buffer
        buffer = ''
        if (code.length < MIN_CODE_LENGTH || gap >= SCAN_GAP_MS) return
        if (document.activeElement === scanInputRef.current) return
        e.preventDefault()
        handleScannedCodeRef.current(code)
        return
      }

      if (e.key.length === 1) {
        buffer = gap < SCAN_GAP_MS ? buffer + e.key : e.key
      }
    }

    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [])

  // Cierra con ESC el modal que esté abierto, descartando lo capturado — mismo
  // comportamiento que su X / "Cancelar". Etiquetas y Actualizar existencias no se cierran
  // mientras procesan (igual que su X).
  useEffect(() => {
    if (!showModal && !adjustModal && !choiceModal && !bulkDiscountModal && !bulkImportModal
        && !labelModal && !stockImportModal) return
    function onKeyDown(e) {
      if (e.key !== 'Escape') return
      if (showModal) setShowModal(false)
      else if (adjustModal) setAdjustModal(null)
      else if (choiceModal) setChoiceModal(null)
      else if (bulkDiscountModal) setBulkDiscountModal(false)
      else if (bulkImportModal) setBulkImportModal(false)
      else if (labelModal && !labelLoading) setLabelModal(null)
      else if (stockImportModal && !stockImporting) setStockImportModal(false)
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [showModal, adjustModal, choiceModal, bulkDiscountModal, bulkImportModal, labelModal, labelLoading, stockImportModal, stockImporting])

  /**
   * Valida el formulario de producto del lado del cliente, replicando exactamente los
   * límites que ya exige `ProductRequest` en el backend (mismos textos de mensaje) — para
   * detectar el error ANTES de pedir confirmación de guardado (ver `handleSave`), en vez
   * de hacerlo hasta después del viaje redondo al servidor. El backend sigue siendo quien
   * de verdad decide (esto no lo reemplaza, solo adelanta el aviso más común).
   *
   * @returns {{[field: string]: string}} vacío si el formulario es válido
   */
  function validateProductForm() {
    const errors = {}
    // Nombre/Precio/Categoría ya no llevan el atributo HTML `required` (ver el JSX del
    // modal) — ese globo nativo del navegador se disparaba ANTES de que este formulario
    // alcanzara a correr, tapando por completo nuestro propio manejo de errores. Estos
    // tres checks son quienes ahora cubren "obligatorio", con el mismo texto debajo del
    // campo que usa cualquier otro error.
    if (!form.name.trim()) errors.name = tx('El nombre es obligatorio')
    else if (form.name.length > 200) errors.name = tx('El nombre no puede tener más de 200 caracteres')
    if (form.barcode.length > 100) errors.barcode = tx('El código de producto no puede tener más de 100 caracteres')
    if (form.unit.length > 20) errors.unit = tx('La unidad no puede tener más de 20 caracteres')
    if (form.description.length > 500) errors.description = tx('La descripción no puede tener más de 500 caracteres')
    // Máximos alineados al límite real de columna en Postgres (ver ProductRequest en el
    // backend): NUMERIC(12,2) para price/cost, INTEGER para stock/minStock — sin esto, un
    // valor absurdamente grande pasaba hasta el backend y tronaba con un error crudo de
    // "numeric field overflow" en vez de un mensaje claro.
    if (form.price === '') errors.price = tx('El precio es obligatorio')
    else if (Number(form.price) > 9999999999.99) errors.price = tx('El precio no puede ser mayor a 9,999,999,999.99')
    if (form.cost !== '' && Number(form.cost) > 9999999999.99) errors.cost = tx('El costo no puede ser mayor a 9,999,999,999.99')
    // Al crear se exige stock inicial (mínimo 1); al editar el campo ni se envía como
    // cambio (ver "Stock actual" en el modal), así que no se valida. Un producto "por
    // pedido" tampoco exige stock — nunca se fabrica/trae hasta que alguien lo pide.
    if (!editProduct && !form.isMadeToOrder && (form.stock === '' || Number(form.stock) < 1)) errors.stock = tx('Captura el stock inicial (mínimo 1)')
    else if (form.stock !== '' && Number(form.stock) > 2147483647) errors.stock = tx('El stock no puede ser mayor a 2,147,483,647')
    if (form.minStock !== '' && Number(form.minStock) > 2147483647) errors.minStock = tx('El stock mínimo no puede ser mayor a 2,147,483,647')
    if (!form.categoryId) errors.categoryId = tx('Selecciona una categoría')
    if (form.apartadoDiscountPercent !== '') {
      const pct = Number(form.apartadoDiscountPercent)
      if (pct < 0) errors.apartadoDiscountPercent = tx('El descuento de apartado no puede ser negativo')
      else if (pct > 100) errors.apartadoDiscountPercent = tx('El descuento de apartado no puede ser mayor a 100')
    }
    return errors
  }

  /**
   * Guarda el formulario de producto, ya sea creando uno nuevo o actualizando
   * `editProduct` según cuál esté seteado. Convierte los campos numéricos (vienen como
   * string desde los inputs) antes de enviarlos. Si el backend rechaza la operación,
   * muestra el mensaje de error dentro del propio modal (no usa `notify`) para que el
   * usuario pueda corregir sin perder lo capturado. Al guardar con éxito cierra el modal
   * y recarga el catálogo completo (para reflejar el nuevo/actualizado producto y, si
   * cambió el stock inicial, el aviso de stock mínimo).
   *
   * La categoría solo se elige de las existentes: desde aquí ya no se pueden crear
   * categorías nuevas (se dan de alta en la pantalla de Categorías).
   *
   * Pide confirmación explícita antes de tocar el backend (crear o editar), para evitar
   * altas/ediciones accidentales por un clic de más — pero solo si el formulario ya pasó
   * la validación local (ver `validateProductForm`): no tiene sentido preguntar "¿deseas
   * agregar/guardar?" si el backend lo va a rechazar de todas formas.
   */
  async function handleSave(e) {
    e.preventDefault()
    const validationErrors = validateProductForm()
    if (Object.keys(validationErrors).length > 0) {
      // Advertencia de validación local, NO el mismo mensaje que un fallo real del
      // backend (ver el catch de abajo) — aquí todavía no se intentó guardar nada.
      setFieldErrors(validationErrors)
      setError('')
      notify(tx('Revisa los campos marcados en rojo'), 'error')
      return
    }
    const confirmMsg = editProduct
      ? tx('¿Deseas guardar los cambios de "{0}"?', form.name)
      : tx('¿Deseas agregar el producto "{0}"?', form.name)
    if (!(await confirmDialog(confirmMsg, { confirmText: editProduct ? tx('Guardar cambios') : tx('Agregar'), danger: false }))) return
    setLoading(true)
    setError('')
    setFieldErrors({})
    try {
      const categoryId = form.categoryId
      const payload = { ...form, price: Number(form.price), cost: form.cost ? Number(form.cost) : null,
        stock: Number(form.stock), minStock: Number(form.minStock), categoryId: Number(categoryId),
        // La oferta solo aplica si el producto sale en la tienda pública y la tienda
        // permite descuentos de apartado; si no, se manda vacía (el campo solo se oculta
        // o deshabilita, no se borra, y un valor viejo se seguiría enviando).
        apartadoDiscountPercent: !form.isReservable || apartadoDiscountsDisabled || form.apartadoDiscountPercent === ''
          ? null : Number(form.apartadoDiscountPercent) }
      if (editProduct) {
        await updateProduct(editProduct.id, payload)
      } else {
        // Las fotos elegidas antes de guardar (`pendingImages`) recién se suben AQUÍ: no
        // existe un id de producto al que asociarlas hasta que la creación responde.
        const created = (await createProduct(payload)).data.data
        for (const { file } of pendingImages) {
          // El producto ya se creó — si una foto falla al subir (red, servidor, etc.) no
          // debe tumbar todo el flujo ni fingir que no pasó nada: se avisa aparte y se
          // sigue con las demás, en vez del `.catch(() => {})` de antes que lo escondía.
          await uploadProductImage(created.id, file)
            .catch((err) => notify(imageUploadError(err, tx('No se pudo subir "{0}"', file.name)), 'error'))
        }
      }
      pendingImages.forEach((p) => URL.revokeObjectURL(p.previewUrl))
      setPendingImages([])
      setShowModal(false)
      reloadAll()
      notify(editProduct ? tx('Producto editado correctamente') : tx('Producto guardado correctamente'), 'success')
    } catch (err) {
      // Errores de validación (ver GlobalExceptionHandler#handleValidation en el backend)
      // traen { campo: mensaje } en `data` — se reparten a `fieldErrors` para mostrarse
      // justo debajo de cada input y poner su asterisco en rojo. Cualquier otro tipo de
      // error (regla de negocio, 500, etc.) no tiene campo asociado: va al mensaje general.
      const data = err.response?.data?.data
      if (data && typeof data === 'object' && !Array.isArray(data)) {
        setFieldErrors(data)
        setError('')
      } else {
        setFieldErrors({})
        setError(err.response?.data?.message ?? tx('Error al guardar'))
      }
      notify(editProduct ? tx('Error al guardar el producto') : tx('Error al registrar el producto'), 'error')
    } finally {
      setLoading(false)
    }
  }

  // Valores derivados del modal de "Ajustar stock", recalculados en cada render mientras
  // el modal está abierto:
  // - adjustQtyNum: cantidad siempre positiva que el usuario capturó (el signo lo decide
  //   `adjustDirection`, no el input).
  // - adjustSignedQty: la cantidad ya con signo según la dirección elegida (IN suma, OUT
  //   resta) — es lo que se manda al backend.
  // - adjustPreviewStock: stock resultante que se le muestra al usuario ANTES de confirmar,
  //   para que vea el efecto del ajuste; si queda negativo, el formulario bloquea el envío
  //   (ver `disabled` del botón "Guardar" más abajo) porque el stock no puede ser negativo.
  const adjustQtyNum = Math.abs(Number(adjustQty) || 0)
  const adjustSignedQty = adjustDirection === 'OUT' ? -adjustQtyNum : adjustQtyNum
  const adjustPreviewStock = adjustModal ? adjustModal.stock + adjustSignedQty : null
  // Mismo límite que ProductService#adjustStock en el backend (máximo de un INTEGER de
  // Postgres) — sin filtro de longitud en el input de Cantidad, nada impide teclear 40
  // dígitos seguidos; Number() de eso da un float gigante que JS renderiza en notación
  // científica ("8.78e+37") en el "Nuevo stock" de abajo, ilegible para el usuario. Cubre
  // ambas direcciones (agregar Y quitar) porque compara el resultado ya con signo aplicado.
  const adjustPreviewExceedsLimit = adjustQtyNum > 2147483647 || adjustPreviewStock > 2147483647

  /**
   * Envía el ajuste manual de stock (entrada o salida, ver `adjustSignedQty`) para el
   * producto en `adjustModal`. Tras un ajuste exitoso recarga el catálogo/lista de stock
   * mínimo y, si el producto quedó en su nivel mínimo o por debajo, muestra un aviso rojo
   * adicional (`adjustNotice`) con el nombre y las existencias restantes — distinto del
   * aviso amarillo general de `lowStockItems`, que solo se refresca al volver a cargar.
   *
   * Pide confirmación explícita antes de tocar el backend, con el verbo (agregar/quitar)
   * y la cantidad ya resueltos según `adjustDirection`.
   */
  async function handleAdjust(e) {
    e.preventDefault()
    // Validación local ANTES del modal de confirmación — mismo criterio que
    // validateProductForm: sin `required`/`min` nativos (ver el JSX del modal), así que
    // esto es lo único que impide mandar una cantidad en 0 o un motivo demasiado largo.
    const validationErrors = {}
    if (adjustQtyNum <= 0) validationErrors.quantity = tx('La cantidad debe ser mayor a 0')
    // Mismo límite que ProductService#adjustStock en el backend: el stock resultante
    // (actual + esta cantidad) no puede pasar el máximo de un INTEGER de Postgres — sin
    // esto, un valor muy alto pasaba hasta el backend y ahí desbordaba la aritmética.
    else if (adjustPreviewExceedsLimit) {
      validationErrors.quantity = tx('El número es excesivamente grande — el máximo permitido es 2,147,483,647')
    }
    if (adjustReason.length > 200) validationErrors.reason = tx('El comentario no puede tener más de 200 caracteres')
    if (adjustDirection === 'OUT' && !adjustOutReason) validationErrors.outReason = tx('Elige el motivo de la salida')
    if (Object.keys(validationErrors).length > 0) {
      setAdjustFieldErrors(validationErrors)
      notify(tx('Revisa los campos marcados en rojo'), 'error')
      return
    }
    setAdjustFieldErrors({})
    const confirmMsg = adjustDirection === 'IN'
      ? tx('¿Deseas agregar {0} {1} a "{2}"?', adjustQtyNum, adjustModal.unit, adjustModal.name)
      : tx('¿Deseas quitar {0} {1} de "{2}"?', adjustQtyNum, adjustModal.unit, adjustModal.name)
    if (!(await confirmDialog(confirmMsg, { confirmText: tx('Confirmar'), danger: adjustDirection === 'OUT' }))) return
    setLoading(true)
    try {
      const res = await adjustStock(adjustModal.id, {
        quantity: adjustSignedQty,
        reason: adjustReason,
        outReason: adjustDirection === 'OUT' ? adjustOutReason : null,
      })
      const updated = res.data.data
      setAdjustModal(null)
      setAdjustQty('')
      setAdjustReason('')
      reloadAll()
      notify(
        adjustDirection === 'IN'
          ? tx('{0} {1} agregada(s) a "{2}"', adjustQtyNum, adjustModal.unit, adjustModal.name)
          : tx('{0} {1} descontada(s) de "{2}"', adjustQtyNum, adjustModal.unit, adjustModal.name),
        'success'
      )
      if (updated && updated.stock <= updated.minStock) {
        setAdjustNotice(tx('⚠️ "{0}" ya está en su nivel mínimo de stock ({1} {2} disponibles)', updated.name, updated.stock, updated.unit))
      }
    } catch (err) {
      const data = err.response?.data?.data
      if (data && typeof data === 'object' && !Array.isArray(data)) {
        setAdjustFieldErrors(data)
      } else {
        setAdjustFieldErrors({})
      }
      notify(err.response?.data?.message ?? tx('Error al ajustar el stock'), 'error')
    } finally {
      setLoading(false)
    }
  }

  /**
   * Da de baja un producto. Pide confirmación primero. El texto de la UI ("Desactivar",
   * no "Eliminar") sugiere que el backend hace una baja lógica (soft delete) en vez de
   * borrar el registro, para conservar el historial de ventas/movimientos que lo
   * referencian — pero esto no puede confirmarse desde el frontend, solo se documenta lo
   * que la UI comunica.
   */
  async function handleDelete(p) {
    if (!(await confirmDialog(tx('¿Desactivar "{0}"?', p.name), { confirmText: tx('Desactivar') }))) return
    try {
      await deleteProduct(p.id)
      reloadAll()
      notify(tx('"{0}" desactivado correctamente', p.name), 'success')
    } catch (err) {
      notify(err.response?.data?.message ?? tx('Error al desactivar el producto'), 'error')
    }
  }

  /** Marca/desmarca el checkbox de una fila de la tabla. */
  function toggleSelect(productId) {
    setSelectedIds((prev) => {
      const next = new Set(prev)
      if (next.has(productId)) next.delete(productId)
      else next.add(productId)
      return next
    })
  }

  /** Marca todas las filas de la página actual si no están todas ya marcadas; si ya lo estaban, las desmarca. */
  function toggleSelectAll() {
    setSelectedIds((prev) => (prev.size === products.length ? new Set() : new Set(products.map((p) => p.id))))
  }

  /**
   * Base común de los payloads de actualización en lote: todos los campos del producto tal
   * como ya están, para que el PUT de edición (que exige el payload completo, no solo lo
   * que cambia) no borre por accidente algo que esta acción en particular no pretendía
   * tocar — ej. sin esto, "Agregar a apartados" en lote borraría el descuento de oferta
   * que un producto ya tuviera, al no reenviarlo.
   */
  function baseBulkPayload(p) {
    return {
      name: p.name, description: p.description, barcode: p.barcode,
      price: p.price, cost: p.cost, minStock: p.minStock, unit: p.unit,
      categoryId: p.category?.id, isReservable: p.isReservable, apartadoDiscountPercent: p.apartadoDiscountPercent,
    }
  }

  /**
   * Marca o quita "reservable" (aparece en la tienda pública de apartados) para todos los
   * productos seleccionados de un jalón — sin esto, habilitar un catálogo ya existente
   * significaba entrar producto por producto.
   */
  async function handleBulkReservable(value) {
    const targets = products.filter((p) => selectedIds.has(p.id))
    if (targets.length === 0) return
    const plural = targets.length === 1 ? '' : 's'
    const askMsg = value
      ? tx('¿Deseas agregar a la tienda pública de apartados {0} producto{1}?', targets.length, plural)
      : tx('¿Deseas quitar de la tienda pública de apartados {0} producto{1}?', targets.length, plural)
    if (!(await confirmDialog(askMsg, { confirmText: tx('Confirmar'), danger: false }))) return
    setBulkUpdating(true)
    try {
      await Promise.all(targets.map((p) => updateProduct(p.id, { ...baseBulkPayload(p), isReservable: value })))
      notify((targets.length === 1 ? tx('{0} producto actualizado', 1) : tx('{0} productos actualizados', targets.length)), 'success')
      setSelectedIds(new Set())
      reloadAll()
    } catch (err) {
      notify(err.response?.data?.message ?? tx('No se pudo actualizar en lote'), 'error')
    } finally {
      setBulkUpdating(false)
    }
  }

  /**
   * Aplica (o quita, con `percent=null`) el mismo descuento de oferta pública a todos los
   * productos seleccionados — para no tener que escribirlo producto por producto cuando
   * varios comparten la misma promoción.
   */
  async function handleBulkDiscount(percent) {
    const targets = products.filter((p) => selectedIds.has(p.id))
    if (targets.length === 0) return
    setBulkUpdating(true)
    try {
      await Promise.all(targets.map((p) => updateProduct(p.id, { ...baseBulkPayload(p), apartadoDiscountPercent: percent })))
      notify(tx('Descuento actualizado en {0} producto{1}', targets.length, targets.length === 1 ? '' : 's'), 'success')
      setSelectedIds(new Set())
      reloadAll()
    } catch (err) {
      notify(err.response?.data?.message ?? tx('No se pudo aplicar el descuento en lote'), 'error')
    } finally {
      setBulkUpdating(false)
    }
  }

  /** Descarga un blob ya en memoria (plantilla o reporte de errores) con el nombre dado. */
  function downloadBlob(blob, filename) {
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = filename
    a.click()
    URL.revokeObjectURL(url)
  }

  /** Descarga la plantilla de carga masiva (ADMIN/SUPER_ADMIN/SUPERVISOR). */
  async function handleDownloadTemplate() {
    try {
      const res = await getBulkImportTemplate()
      downloadBlob(res.data, 'plantilla-carga-masiva-productos.xlsx')
    } catch (err) {
      notify(tx('No se pudo descargar la plantilla'), 'error')
    }
  }

  // Cierra "Más opciones" al hacer clic fuera del menú o con Escape.
  useEffect(() => {
    if (!moreOpen) return
    const onDown = (e) => { if (!moreMenuRef.current?.contains(e.target)) setMoreOpen(false) }
    const onKey = (e) => { if (e.key === 'Escape') setMoreOpen(false) }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [moreOpen])

  // Hoja de conteo físico (producto, cantidad actual, "Cantidad real" en blanco). Libre
  // para cualquiera con acceso a Inventario — no depende de ninguna acción (ver
  // ProductController#countSheetExcel). `countSheetLoading` = formato en curso.
  async function handleDownloadCountSheet(format) {
    setCountSheetLoading(format)
    const filename = `inventario-${new Date().toISOString().slice(0, 10)}.${format}`
    try {
      if (format === 'pdf') {
        await openOrDownloadBlob(getInventoryCountSheetPdf, filename, 'application/pdf')
      } else {
        const res = await getInventoryCountSheetExcel()
        downloadBlob(res.data, filename)
      }
    } catch (err) {
      notify(tx('No se pudo generar el inventario'), 'error')
    } finally {
      setCountSheetLoading(null)
    }
  }

  /** Hoja tamaño carta con nombre + código de barras de cada producto, en orden alfabético. */
  async function handleDownloadBarcodeSheet() {
    setCountSheetLoading('sheet')
    try {
      await openOrDownloadBlob(getBarcodeSheetPdf, `codigos-${new Date().toISOString().slice(0, 10)}.pdf`, 'application/pdf')
    } catch (err) {
      notify(await blobErrorMessage(err, tx('No se pudo generar la hoja de códigos')), 'error')
    } finally {
      setCountSheetLoading(null)
    }
  }

  function openStockImport() {
    setStockImportFile(null)
    setStockImportResult(null)
    setStockImportModal(true)
  }

  /** Sube la hoja de inventario llenada; el stock queda en la "Cantidad real" de cada fila. */
  async function handleStockImportSubmit(e) {
    e.preventDefault()
    if (!stockImportFile) return
    setStockImporting(true)
    try {
      const r = await importStockFile(stockImportFile)
      setStockImportResult(r.data.data)
      if (r.data.data?.updated > 0) reloadAll()
    } catch (err) {
      notify(err.response?.data?.message ?? tx('No se pudo procesar el archivo'), 'error')
    } finally {
      setStockImporting(false)
    }
  }

  function openBulkImport() {
    setBulkImportModal(true)
    setBulkImportFile(null)
    setBulkImportResult(null)
  }

  /**
   * Sube el archivo de carga masiva y se queda con el resultado (no cierra el modal solo):
   * el admin necesita ver el resumen de creados/errores antes de decidir qué hacer.
   */
  async function handleBulkImportSubmit(e) {
    e.preventDefault()
    if (!bulkImportFile) return
    setBulkImporting(true)
    try {
      const res = await bulkImportProducts(bulkImportFile)
      setBulkImportResult(res.data.data)
      reloadAll()
    } catch (err) {
      notify(err.response?.data?.message ?? tx('No se pudo procesar el archivo'), 'error')
    } finally {
      setBulkImporting(false)
    }
  }

  /** Decodifica el Excel de errores (viene en base64 dentro de la misma respuesta) y lo descarga. */
  function handleDownloadErrorReport() {
    const bytes = Uint8Array.from(atob(bulkImportResult.errorReportBase64), (c) => c.charCodeAt(0))
    const blob = new Blob([bytes], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' })
    downloadBlob(blob, 'errores-carga-masiva-productos.xlsx')
  }

  // Carga masiva (plantilla + subida) va bajo el permiso "Agregar" de Inventario — crea
  // productos igual que "+ Nuevo producto". La selección en lote (checkbox por fila,
  // reservable/descuento) va bajo "Editar" — son ediciones masivas. Antes estaban fijos a
  // isAdmin/isSuperAdmin; ahora respetan actionGrants de roles personalizados también.
  const canBulkImport = hasAction('INVENTORY', 'CREATE')
  const canBulkEdit = hasAction('INVENTORY', 'EDIT')
  // Agregar/quitar piezas y "Actualizar existencias": permiso "Ajustar stock", separado de
  // "Editar" (mismo criterio que ProductService#canAdjustStock en el backend).
  const canAdjustStock = hasAction('INVENTORY', 'ADJUST_STOCK')

  // Pestañas Productos | Movimientos: Movimientos solo para admin/supervisor/super admin
  // (el backend también lo exige, ver InventoryActivityService).
  const tabs = isAdmin && (
    <div className="flex gap-1 bg-gray-100 rounded-full p-1 w-fit mb-4">
      {[{ id: 'products', label: tx('📦 Productos') }, { id: 'movements', label: tx('📜 Movimientos') }].map((t) => (
        <button
          key={t.id} type="button"
          className={`px-4 py-1.5 rounded-full text-sm font-medium transition-colors ${tab === t.id ? 'bg-white text-purple-700 shadow-sm' : 'text-gray-500 hover:text-gray-700'}`}
          onClick={() => setTab(t.id)}
        >{t.label}</button>
      ))}
    </div>
  )

  if (isAdmin && tab === 'movements') {
    return (
      <div>
        <h2 className="text-2xl font-bold text-gray-900 mb-6">{tx('Inventario')}</h2>
        {tabs}
        <InventoryMovements categories={categories} />
      </div>
    )
  }

  return (
    <div>
      <div className="flex flex-wrap items-center justify-between gap-2 mb-6">
        <h2 className="text-2xl font-bold text-gray-900">{tx('Inventario')}</h2>
        <div className="flex flex-wrap gap-2">
          {hasAction('INVENTORY', 'CREATE') && <button className="btn-primary" onClick={() => openNew()}>{tx('+ Nuevo producto')}</button>}
          <div className="relative" ref={moreMenuRef}>
            <button
              type="button" className="btn-secondary text-sm h-full"
              aria-haspopup="menu" aria-expanded={moreOpen}
              onClick={() => setMoreOpen((o) => !o)}
            >
              {countSheetLoading ? tx('Generando…') : tx('Más opciones ▾')}
            </button>
            {moreOpen && (
              <div role="menu" className="absolute right-0 mt-1 w-60 bg-white border border-gray-200 rounded-lg shadow-lg py-1 z-30">
                {[
                  { label: tx('📊 Inventario Excel'), onClick: () => handleDownloadCountSheet('xlsx'), show: true, disabled: countSheetLoading !== null },
                  { label: tx('📄 Inventario PDF'), onClick: () => handleDownloadCountSheet('pdf'), show: true, disabled: countSheetLoading !== null },
                  { label: tx('🏷️ Generar códigos{0}', missingBarcodes > 0 ? ` (${missingBarcodes})` : ''), onClick: handleGenerateBarcodes, show: canBulkEdit, disabled: missingBarcodes === 0 || generatingBarcodes },
                  { label: tx('🖨️ Imprimir todos los códigos'), onClick: () => openLabels(null), show: true },
                  { label: tx('📑 Hoja de códigos (PDF)'), onClick: handleDownloadBarcodeSheet, show: true, disabled: countSheetLoading !== null },
                  { label: tx('⬇️ Plantilla de carga masiva'), onClick: handleDownloadTemplate, show: canBulkImport },
                  { label: tx('📤 Carga masiva'), onClick: openBulkImport, show: canBulkImport },
                  { label: tx('📥 Actualizar existencias (Excel)'), onClick: openStockImport, show: canAdjustStock },
                ].filter((o) => o.show).map((o) => (
                  <button
                    key={o.label} type="button" role="menuitem"
                    className="w-full text-left px-4 py-2 text-sm text-gray-700 hover:bg-gray-50 disabled:opacity-40"
                    disabled={o.disabled}
                    onClick={() => { setMoreOpen(false); o.onClick() }}
                  >
                    {o.label}
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>

      {tabs}

      {adjustNotice && (
        <div className="bg-red-50 border border-red-200 text-red-800 text-sm rounded-lg px-4 py-3 mb-4 flex items-center justify-between">
          <span>{adjustNotice}</span>
          <button className="text-red-400 hover:text-red-600 ml-4" onClick={() => setAdjustNotice('')}>✕</button>
        </div>
      )}

      {missingBarcodes > 0 && (
        <div className="bg-blue-50 border border-blue-200 text-blue-800 text-sm rounded-lg px-4 py-3 mb-4 flex flex-wrap items-center justify-between gap-2">
          <span>🏷️ {missingBarcodes}{' '}{missingBarcodes > 1 ? tx('productos') : tx('producto')}{' '}{tx('sin código de producto.')}</span>
          {canBulkEdit && (
            <button type="button" className="btn-primary text-sm" disabled={generatingBarcodes} onClick={handleGenerateBarcodes}>
              {generatingBarcodes ? tx('Generando…') : tx('Generar códigos')}
            </button>
          )}
        </div>
      )}

      {/* Con más de LOW_STOCK_NAMES_LIMIT productos solo se indica la cantidad: la lista de
          nombres se volvía un bloque enorme. El detalle se ve con el filtro "Stock bajo". */}
      {lowStockItems.length > 0 && (
        <div className="bg-yellow-50 border border-yellow-200 text-yellow-800 text-sm rounded-lg px-4 py-3 mb-4">
          ⚠️ {lowStockItems.length}{' '}{lowStockItems.length > 1 ? tx('productos') : tx('producto')}{' '}{tx('en stock mínimo o por debajo')}
          {lowStockItems.length <= LOW_STOCK_NAMES_LIMIT && <>: {lowStockItems.map((p) => p.name).join(', ')}</>}
        </div>
      )}

      {/* Escaneo de código de barras: alta/ajuste rápido, independiente del filtro de abajo.
          Mismo fondo blanco que el buscador de abajo (antes tenía un tinte del color de
          marca, pero con colores de marca oscuros/apagados el texto quedaba ilegible —
          ver feedback del usuario). */}
      <div className="relative mb-4 max-w-md">
        <span className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400 text-sm pointer-events-none">📷</span>
        <input
          ref={scanInputRef}
          className="input pl-9 py-1.5"
          placeholder={tx('Escanear código de barras (alta / ajuste rápido)')}
          value={scanCode}
          onChange={(e) => setScanCode(e.target.value)}
          onKeyDown={handleScanKeyDown}
        />
      </div>

      {/* Filters — flex-wrap, con "Limpiar filtros" al final (mismo patrón que Sales.jsx/
          CashCuts.jsx/Users.jsx/Apartados.jsx): solo aparece si hay algo que limpiar. */}
      <div className="flex flex-wrap gap-3 mb-4 items-center">
        <input className="input flex-1 min-w-[220px]" placeholder={tx('Buscar por nombre o código...')} value={search}
          onChange={(e) => { setSearch(e.target.value); setPage(0) }} />
        <select className="input w-52" value={filterCat} onChange={(e) => { setFilterCat(e.target.value); setPage(0) }}>
          <option value="">{tx('Todas las categorías')}</option>
          {categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
        <button
          type="button"
          className={`px-3 py-2 rounded-lg text-sm font-medium border transition-colors ${
            lowStockOnly ? 'bg-red-600 text-white border-red-600' : 'bg-white text-gray-600 border-gray-200 hover:bg-gray-50'}`}
          onClick={() => { setLowStockOnly((v) => !v); setPage(0) }}
        >
         {tx('⚠️ Stock bajo')}
        </button>
        <button
          type="button"
          className="px-3 py-2 rounded-lg text-sm font-medium border border-gray-200 bg-white text-gray-600 hover:bg-gray-50 transition-colors"
          onClick={() => setShowSiblingStock(true)}
          title={tx('Ver si una sucursal de tu mismo grupo tiene existencias de un producto')}
        >
         {tx('🏬 Buscar en tiendas asociadas')}
        </button>
        {(search || filterCat || lowStockOnly) && (
          <button
            type="button" className="btn-secondary text-sm"
            onClick={() => { setSearch(''); setFilterCat(''); setLowStockOnly(false); setPage(0) }}
          >
           {tx('Limpiar filtros')}
          </button>
        )}
      </div>

      {/* Table */}
      <div className="card p-0 overflow-hidden">
        {canBulkEdit && selectedIds.size > 0 && (
          <div className="flex items-center justify-between gap-3 px-4 py-2 border-b border-gray-100 bg-purple-50">
            <span className="text-xs text-gray-600">{selectedIds.size}{' '}{selectedIds.size === 1 ? tx('seleccionado') : tx('seleccionados')}</span>
            <div className="flex items-center gap-2">
              <button
                className="px-3 py-1.5 rounded-lg text-xs font-semibold bg-purple-600 text-white hover:bg-purple-700 transition-colors disabled:opacity-50"
                disabled={bulkUpdating}
                onClick={() => handleBulkReservable(true)}
              >
               {tx('📷 Agregar a apartados')}
              </button>
              <button
                className="px-3 py-1.5 rounded-lg text-xs font-semibold border border-purple-600 text-purple-600 hover:bg-purple-100 transition-colors disabled:opacity-50"
                disabled={bulkUpdating}
                onClick={() => handleBulkReservable(false)}
              >
               {tx('Quitar de apartados')}
              </button>
              <button
                className="px-3 py-1.5 rounded-lg text-xs font-semibold border border-purple-600 text-purple-600 hover:bg-purple-100 transition-colors disabled:opacity-50"
                disabled={bulkUpdating}
                onClick={() => { setBulkDiscountValue(''); setBulkDiscountModal(true) }}
              >
               {tx('💸 Aplicar descuento')}
              </button>
            </div>
          </div>
        )}
        <div className="overflow-x-auto">
        <table className="w-full text-sm min-w-[760px]">
          <thead className="bg-gray-50 border-b border-gray-100">
            {/* Fila de agrupación: marca "En línea"/"Descuento"/"Apartados" como el bloque
                de datos de la tienda pública de apartados, para diferenciarlas a simple
                vista del resto (que son datos de mostrador/inventario normal). */}
            <tr>
              <th colSpan={(canBulkEdit ? 1 : 0) + 6} className="bg-gray-50"></th>
              <th colSpan={3} className="text-center px-2 py-1 text-[11px] font-semibold text-purple-700 bg-purple-50 border-l-2 border-purple-200">
               {tx('🛍️ Tienda en línea de apartados')}
              </th>
              <th className="bg-gray-50"></th>
            </tr>
            <tr>
              {canBulkEdit && (
                <th className="px-4 py-3 w-8">
                  <input type="checkbox" checked={products.length > 0 && selectedIds.size === products.length} onChange={toggleSelectAll} aria-label={tx('Seleccionar todos')} />
                </th>
              )}
              <SortableTh label={tx('Producto')} sortKey="name" sort={tableSort.sort} onSort={onSort} className="text-left px-4 py-3 font-medium text-gray-600" align="left" />
              <SortableTh label={tx('Categoría')} sortKey="category" sort={tableSort.sort} onSort={onSort} className="text-left px-4 py-3 font-medium text-gray-600" align="left" />
              <SortableTh label={tx('Código')} sortKey="barcode" sort={tableSort.sort} onSort={onSort} className="text-left px-4 py-3 font-medium text-gray-600" align="left" />
              <SortableTh label={tx('Precio')} sortKey="price" sort={tableSort.sort} onSort={onSort} className="text-left px-4 py-3 font-medium text-gray-600" align="left" />
              <SortableTh label={tx('Stock')} sortKey="stock" sort={tableSort.sort} onSort={onSort} className="text-left px-4 py-3 font-medium text-gray-600" align="left" />
              <SortableTh label={tx('Mín.')} sortKey="minStock" sort={tableSort.sort} onSort={onSort} className="text-left px-4 py-3 font-medium text-gray-600" align="left" />
              <th className="text-left px-2 py-3 w-20 font-medium text-purple-700 bg-purple-50/60 border-l-2 border-purple-200">{tx('En línea')}</th>
              <th className="text-left px-2 py-3 w-20 font-medium text-purple-700 bg-purple-50/60">{tx('Descuento')}</th>
              <th className="text-left px-4 py-3 font-medium text-purple-700 bg-purple-50/60">{tx('Apartados')}</th>
              <th className="px-4 py-3"></th>
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-50">
            {products.map((p) => (
              <tr key={p.id} className={`hover:bg-gray-50 ${selectedIds.has(p.id) ? 'bg-purple-50/50' : ''}`}>
                {canBulkEdit && (
                  <td className="px-4 py-3">
                    <input type="checkbox" checked={selectedIds.has(p.id)} onChange={() => toggleSelect(p.id)} aria-label={tx('Seleccionar {0}', p.name)} />
                  </td>
                )}
                <td className="px-4 py-3 font-medium text-gray-900">
                  {p.name}
                  {p.isMadeToOrder && (
                    <span className="block text-xs font-normal text-amber-600 mt-0.5">{tx('🛠️ Por pedido')}</span>
                  )}
                </td>
                <td className="px-4 py-3 text-gray-500">{p.category?.name}</td>
                <td className="px-4 py-3 text-gray-400 font-mono text-xs">{p.barcode}</td>
                <td className="px-4 py-3 text-gray-700">{fmt(p.price)}</td>
                <td className="px-4 py-3">
                  {p.isMadeToOrder ? (
                    <span className="text-xs text-gray-400 italic">{tx('Sin inventario')}</span>
                  ) : (
                    <span className={`font-semibold ${p.stock <= p.minStock ? 'text-red-600' : 'text-green-600'}`}>
                      {p.stock} {p.unit}
                    </span>
                  )}
                </td>
                <td className="px-4 py-3 text-gray-400">{p.minStock}</td>
                <td className="px-2 py-3 bg-purple-50/30 border-l-2 border-purple-100">
                  {p.isReservable
                    ? <span className="text-xs px-1.5 py-0.5 rounded-full bg-purple-100 text-purple-700">{tx('📷 Sí')}</span>
                    : <span className="text-xs text-gray-300">{tx('No')}</span>}
                </td>
                <td className="px-2 py-3 bg-purple-50/30">
                  {p.apartadoDiscountPercent > 0
                    ? <span className="text-xs font-semibold text-red-600">-{Number(p.apartadoDiscountPercent)}%</span>
                    : <span className="text-xs text-gray-300">—</span>}
                </td>
                <td className="px-4 py-3 bg-purple-50/30">
                  {reservedStats.get(p.id) > 0
                    ? <span className="text-xs font-semibold px-2 py-1 rounded-full bg-amber-100 text-amber-700">{reservedStats.get(p.id)} {p.unit}</span>
                    : <span className="text-xs text-gray-300">—</span>}
                </td>
                <td className="px-4 py-3">
                  <div className="flex gap-2 justify-end">
                    {p.barcode && (
                      <IconButton icon={BarcodeIcon} label={tx('Imprimir código')} onClick={() => openLabels(p)} />
                    )}
                    {hasAction('INVENTORY', 'EDIT') && (
                      <IconButton icon={PencilIcon} label={tx('Editar')} variant="primary" onClick={() => openEdit(p)} />
                    )}
                    {canAdjustStock && (
                      <IconButton icon={SlidersIcon} label={tx('Ajustar stock')} variant="purple" onClick={() => openAdjust(p)} />
                    )}
                    {hasAction('INVENTORY', 'DELETE') && (
                      <IconButton icon={ArchiveIcon} label={tx('Desactivar')} variant="danger" onClick={() => handleDelete(p)} />
                    )}
                  </div>
                </td>
              </tr>
            ))}
            {products.length === 0 && (
              <tr><td colSpan={canBulkEdit ? 11 : 10} className="px-4 py-8 text-center text-gray-400">{tableLoading ? tx('Cargando...') : tx('Sin productos')}</td></tr>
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
            <span>{tx('por página ·')}{' '}{totalElements === 0 ? tx('sin resultados') : tx('{0}–{1} de {2}', rangeFrom, rangeTo, totalElements)}</span>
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

      {/* Product modal */}
      {showModal && (
        <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50 p-4">
          <div className="relative bg-white rounded-xl shadow-xl w-full max-w-lg p-6 max-h-[90vh] overflow-y-auto">
            <ModalCloseButton onClick={() => setShowModal(false)} />
            <h3 className="text-lg font-bold mb-4 pr-8">{editProduct ? tx('Editar producto') : tx('Nuevo producto')}</h3>
            <form onSubmit={handleSave} className="space-y-3">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {/* Sin `required` nativo en Nombre/Precio/Categoría a propósito (ver
                    validateProductForm): el globo del navegador se disparaba antes de que
                    este formulario corriera, tapando nuestro propio manejo de errores. */}
                <div><label className="text-xs font-medium text-gray-600">{tx('Nombre')}{' '}<span className={fieldErrors.name ? 'text-red-600' : ''}>*</span></label>
                  <input className="input" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
                  {fieldErrors.name && <p className="text-red-600 text-xs mt-1">{fieldErrors.name}</p>}</div>
                {/* Un código generado por el sistema puede estar ya impreso en etiquetas: no
                    se edita (el backend también lo rechaza). Vacío = se genera al guardar. */}
                {editProduct?.barcodeGenerated ? (
                  <div><label className="text-xs font-medium text-gray-600">{tx('Código de producto')}</label>
                    <input className="input bg-gray-100 text-gray-500 font-mono" value={form.barcode} disabled />
                    <p className="text-xs text-gray-400 mt-1">{tx('Generado por el sistema, no se puede modificar')}</p></div>
                ) : (
                  <div><label className="text-xs font-medium text-gray-600">{tx('Código de producto')}</label>
                    <input className="input" value={form.barcode} placeholder={tx('Vacío = se genera automáticamente')} onChange={(e) => setForm({ ...form, barcode: e.target.value })} />
                    {fieldErrors.barcode && <p className="text-red-600 text-xs mt-1">{fieldErrors.barcode}</p>}</div>
                )}
                <div><label className="text-xs font-medium text-gray-600">{tx('Precio venta')}{' '}<span className={fieldErrors.price ? 'text-red-600' : ''}>*</span></label>
                  <input className="input" type="number" step="0.01" value={form.price} onChange={(e) => setForm({ ...form, price: e.target.value })} />
                  {fieldErrors.price && <p className="text-red-600 text-xs mt-1">{fieldErrors.price}</p>}</div>
                <div><label className="text-xs font-medium text-gray-600">{tx('Costo')}</label>
                  <input className="input" type="number" step="0.01" value={form.cost} onChange={(e) => setForm({ ...form, cost: e.target.value })} />
                  {fieldErrors.cost && <p className="text-red-600 text-xs mt-1">{fieldErrors.cost}</p>}</div>
                {/* Al editar, el backend ignora `stock` (ProductService#update): todo cambio de
                    existencias pasa por "Ajustar stock" para quedar registrado como movimiento
                    de inventario. Por eso aquí solo se muestra, con acceso directo al ajuste. */}
                {editProduct ? (
                  <div><label className="text-xs font-medium text-gray-600">{tx('Stock actual')}</label>
                    <input className="input bg-gray-100 text-gray-500" type="number" value={form.stock} disabled />
                    {canAdjustStock && (
                      <button
                        type="button"
                        className="text-xs text-blue-600 hover:underline mt-1"
                        onClick={() => { const p = editProduct; setShowModal(false); openAdjust(p) }}
                      >{tx('Cambiar con "Ajustar stock"')}</button>
                    )}</div>
                ) : (
                  <div><label className="text-xs font-medium text-gray-600">{tx('Stock inicial')}{' '}<span className={fieldErrors.stock ? 'text-red-600' : ''}>*</span></label>
                    <input className="input" type="number" value={form.stock} onChange={(e) => setForm({ ...form, stock: e.target.value })} />
                    {fieldErrors.stock && <p className="text-red-600 text-xs mt-1">{fieldErrors.stock}</p>}</div>
                )}
                <div><label className="text-xs font-medium text-gray-600">{tx('Stock mínimo')}</label>
                  <input className="input" type="number" value={form.minStock} onChange={(e) => setForm({ ...form, minStock: e.target.value })} />
                  {fieldErrors.minStock && <p className="text-red-600 text-xs mt-1">{fieldErrors.minStock}</p>}</div>
                <div><label className="text-xs font-medium text-gray-600">{tx('Unidad')}</label>
                  <input className="input" value={form.unit} onChange={(e) => setForm({ ...form, unit: e.target.value })} />
                  {fieldErrors.unit && <p className="text-red-600 text-xs mt-1">{fieldErrors.unit}</p>}</div>
                <div><label className="text-xs font-medium text-gray-600">{tx('Categoría')}{' '}<span className={fieldErrors.categoryId ? 'text-red-600' : ''}>*</span></label>
                  <select className="input" value={form.categoryId} onChange={(e) => setForm({ ...form, categoryId: e.target.value })}>
                    <option value="">{tx('Seleccionar...')}</option>
                    {categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                  </select>
                  {fieldErrors.categoryId && <p className="text-red-600 text-xs mt-1">{fieldErrors.categoryId}</p>}
                </div>
              </div>
              <div><label className="text-xs font-medium text-gray-600">{tx('Descripción')}</label>
                <textarea className="input" rows={2} value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} />
                {fieldErrors.description && <p className="text-red-600 text-xs mt-1">{fieldErrors.description}</p>}</div>

              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={form.isReservable}
                  onChange={(e) => setForm({ ...form, isReservable: e.target.checked })}
                />
                <span className="text-sm text-gray-700">{tx('📷 Mostrar en la tienda pública de apartados')}</span>
              </label>

              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={form.isMadeToOrder}
                  onChange={(e) => setForm({ ...form, isMadeToOrder: e.target.checked })}
                />
                <span className="text-sm text-gray-700">{tx('🛠️ Por pedido (se vende/aparta sin importar el stock, nunca descuenta inventario)')}</span>
              </label>

              {form.isReservable && (
                <div>
                  <label className="text-xs font-medium text-gray-600 block">{tx('Descuento en apartados (%)')}</label>
                  <p className="text-xs text-gray-400 mb-1">{tx('Oferta que se le muestra al cliente en la tienda pública. Déjalo vacío si no hay oferta.')}</p>
                  {/* Sin min/max nativos a propósito: el navegador los valida con su propio
                      globo emergente ANTES de que este formulario alcance a correr — con
                      eso, el rango 0-100 lo reporta el backend (@DecimalMin/@DecimalMax en
                      ProductRequest) y se muestra igual que cualquier otro error, como texto
                      debajo del campo (fieldErrors.apartadoDiscountPercent de abajo). */}
                  <input
                    className="input sm:max-w-[160px]" type="number" step="1"
                    placeholder={tx('Sin oferta')}
                    value={apartadoDiscountsDisabled ? '' : form.apartadoDiscountPercent}
                    onChange={(e) => setForm({ ...form, apartadoDiscountPercent: e.target.value })}
                    disabled={apartadoDiscountsDisabled}
                  />
                  {apartadoDiscountsDisabled && (
                    <p className="text-xs text-amber-600 mt-1">{tx('Para ofrecer descuento, primero configura un límite de descuento de apartados en "Datos de la tienda".')}</p>
                  )}
                  {fieldErrors.apartadoDiscountPercent && <p className="text-red-600 text-xs mt-1">{fieldErrors.apartadoDiscountPercent}</p>}
                </div>
              )}

              <div className="border-t border-gray-100 pt-3">
                <label className="text-xs font-medium text-gray-600 block mb-2">{tx('Fotos')}</label>
                <div className="flex flex-wrap gap-2 mb-2">
                  {editProduct ? (
                    <>
                      {productImages.map((img) => (
                        <div key={img.id} className="relative group">
                          <img
                            src={resolveMediaUrl(img.path)} alt=""
                            className={`w-16 h-16 object-cover rounded-lg border-2 ${img.isPrimary ? 'border-purple-500' : 'border-gray-200'}`}
                          />
                          <div className="absolute inset-0 bg-black/50 opacity-0 group-hover:opacity-100 transition-opacity rounded-lg flex items-center justify-center gap-1">
                            {!img.isPrimary && (
                              <button type="button" title={tx('Hacer portada')} className="text-white text-xs" onClick={() => handleSetPrimaryImage(img.id)}>⭐</button>
                            )}
                            <button type="button" title={tx('Quitar')} className="text-white text-xs" onClick={() => handleDeleteImage(img.id)}>✕</button>
                          </div>
                        </div>
                      ))}
                      {productImages.length < MAX_IMAGES && (
                      <label className="w-16 h-16 rounded-lg border-2 border-dashed border-gray-300 flex items-center justify-center cursor-pointer text-gray-400 hover:border-purple-400 hover:text-purple-500 text-xs text-center">
                        {uploadingImage ? '...' : tx('+ Foto')}
                        <input type="file" accept="image/png,image/jpeg,image/webp" className="hidden" onChange={handleUploadImage} disabled={uploadingImage} />
                      </label>
                      )}
                    </>
                  ) : (
                    <>
                      {/* Producto nuevo: todavía no hay id al que subir nada, solo se guardan
                          en memoria (`pendingImages`) — la subida real pasa en `handleSave`,
                          justo después de crear el producto. */}
                      {pendingImages.map((img, idx) => (
                        <div key={img.previewUrl} className="relative group">
                          <img src={img.previewUrl} alt="" className={`w-16 h-16 object-cover rounded-lg border-2 ${idx === 0 ? 'border-purple-500' : 'border-gray-200'}`} />
                          <div className="absolute inset-0 bg-black/50 opacity-0 group-hover:opacity-100 transition-opacity rounded-lg flex items-center justify-center">
                            <button type="button" title={tx('Quitar')} className="text-white text-xs" onClick={() => handleRemovePendingImage(idx)}>✕</button>
                          </div>
                        </div>
                      ))}
                      {pendingImages.length < MAX_IMAGES && (
                      <label className="w-16 h-16 rounded-lg border-2 border-dashed border-gray-300 flex items-center justify-center cursor-pointer text-gray-400 hover:border-purple-400 hover:text-purple-500 text-xs text-center">
                       {tx('+ Foto')}
                        <input type="file" accept="image/png,image/jpeg,image/webp" className="hidden" onChange={handleStageImage} />
                      </label>
                      )}
                    </>
                  )}
                </div>
                <p className="text-xs text-gray-400">{tx('La primera foto (borde morado) es la portada del catálogo público.')}</p>
                <p className="text-xs text-gray-400">{tx('Hasta')}{' '}{MAX_IMAGES}{' '}{tx('fotos. PNG, JPG o WEBP, máximo')}{' '}{MAX_IMAGE_MB}{' '}{tx('MB por foto.')}</p>
              </div>

              {error && <p className="bg-red-50 border border-red-200 text-red-700 text-sm rounded-lg px-4 py-3">{error}</p>}
              <div className="flex gap-2 justify-end pt-2">
                <button type="button" className="btn-secondary" onClick={() => setShowModal(false)}>{tx('Cancelar')}</button>
                <button type="submit" className="btn-primary" disabled={loading}>{loading ? tx('Guardando...') : tx('Guardar')}</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Choice modal: tras un escaneo de un código ya existente, pregunta qué hacer (solo ADMIN llega aquí) */}
      {choiceModal && (
        <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50 p-4">
          <div className="relative bg-white rounded-xl shadow-xl w-full max-w-sm p-6">
            <ModalCloseButton onClick={() => setChoiceModal(null)} />
            <h3 className="text-lg font-bold mb-1 pr-8">{tx('Producto encontrado')}</h3>
            <p className="text-sm text-gray-500 mb-4">{choiceModal.name}{' '}{tx('— código')}{' '}{choiceModal.barcode}</p>
            <div className="grid grid-cols-1 gap-2">
              {hasAction('INVENTORY', 'EDIT') && (
                <button
                  type="button"
                  className="btn-secondary"
                  onClick={() => { const p = choiceModal; setChoiceModal(null); openEdit(p) }}
                >{tx('✏️ Editar producto')}</button>
              )}
              {canAdjustStock && (
                <button
                  type="button"
                  className="btn-primary"
                  onClick={() => { const p = choiceModal; setChoiceModal(null); openAdjust(p, '1') }}
                >{tx('➕ Ajustar stock')}</button>
              )}
              {hasAction('INVENTORY', 'DELETE') && (
                <button
                  type="button"
                  className="btn-secondary text-red-600"
                  onClick={() => { const p = choiceModal; setChoiceModal(null); handleDelete(p) }}
                >{tx('🚫 Desactivar producto')}</button>
              )}
            </div>
            <button type="button" className="text-sm text-gray-400 hover:text-gray-600 mt-4 w-full text-center" onClick={() => setChoiceModal(null)}>{tx('Cancelar')}</button>
          </div>
        </div>
      )}

      {/* Adjust modal */}
      {adjustModal && (
        <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50 p-4">
          <div className="relative bg-white rounded-xl shadow-xl w-full max-w-sm p-6 max-h-[90vh] overflow-y-auto">
            <ModalCloseButton onClick={() => setAdjustModal(null)} />
            <h3 className="text-lg font-bold mb-1 pr-8">{tx('Ajustar stock')}</h3>
            <p className="text-sm text-gray-500 mb-4">{adjustModal.name}{' '}{tx('— actual:')}{' '}{adjustModal.stock} {adjustModal.unit}{' '}{tx('· mínimo:')}{' '}{adjustModal.minStock} {adjustModal.unit}</p>
            <form onSubmit={handleAdjust} className="space-y-3">
              <div>
                <label className="text-xs font-medium text-gray-600 block mb-1">{tx('¿Qué quieres hacer? *')}</label>
                <div className="grid gap-2 grid-cols-2">
                  <button type="button"
                    className={`py-2 rounded-lg text-sm font-semibold border transition-colors ${
                      adjustDirection === 'IN' ? 'bg-green-600 text-white border-green-600' : 'bg-white text-gray-600 border-gray-200 hover:bg-gray-50'}`}
                    onClick={() => { setAdjustDirection('IN'); setAdjustFieldErrors({}) }}
                  >{tx('➕ Agregar piezas')}</button>
                  <button type="button"
                    className={`py-2 rounded-lg text-sm font-semibold border transition-colors ${
                      adjustDirection === 'OUT' ? 'bg-red-600 text-white border-red-600' : 'bg-white text-gray-600 border-gray-200 hover:bg-gray-50'}`}
                    onClick={() => { setAdjustDirection('OUT'); setAdjustFieldErrors({}) }}
                  >{tx('➖ Quitar piezas')}</button>
                </div>
              </div>
              {/* Sin `min`/`required` nativos a propósito (ver handleAdjust): el globo del
                  navegador se disparaba antes de que este formulario corriera. */}
              <div>
                <label className="text-xs font-medium text-gray-600">{tx('Cantidad de piezas')}{' '}<span className={adjustFieldErrors.quantity ? 'text-red-600' : ''}>*</span></label>
                <div className="flex items-center gap-2">
                  <button type="button" className="w-9 h-9 rounded border text-gray-600 hover:bg-gray-100 text-lg leading-none"
                    onClick={() => setAdjustQty((q) => String(Math.max(0, (Number(q) || 0) - 1)))}>−</button>
                  {/* type="text" a propósito, no "number": un <input type="number"> deja
                      teclear "e" (notación científica, ej. "1e10") y la normaliza sola —
                      con solo dígitos (inputMode numérico para el teclado del celular) eso
                      ya no puede pasar. */}
                  <input className="input text-center" type="text" inputMode="numeric" value={adjustQty}
                    onChange={(e) => setAdjustQty(e.target.value.replace(/[^0-9]/g, ''))} />
                  <button type="button" className="w-9 h-9 rounded border text-gray-600 hover:bg-gray-100 text-lg leading-none"
                    onClick={() => setAdjustQty((q) => String((Number(q) || 0) + 1))}>+</button>
                </div>
                {adjustFieldErrors.quantity && <p className="text-red-600 text-xs mt-1">{adjustFieldErrors.quantity}</p>}
              </div>
              {adjustQtyNum > 0 && (
                <div className={`text-sm rounded-lg px-3 py-2 ${(adjustPreviewStock < 0 || adjustPreviewExceedsLimit) ? 'bg-red-50 text-red-700' : 'bg-gray-50 text-gray-700'}`}>
                  {adjustPreviewExceedsLimit ? (
                    tx('El número es excesivamente grande — el máximo permitido es 2,147,483,647')
                  ) : (
                    <>
                     {tx('Nuevo stock:')}{' '}<span className="font-bold">{adjustPreviewStock}</span> {adjustModal.unit}
                      {adjustPreviewStock < 0 && tx(' — no puede ser negativo')}
                    </>
                  )}
                </div>
              )}
              {adjustDirection === 'OUT' && (
                <div>
                  <label className="text-xs font-medium text-gray-600">{tx('Motivo de la salida')}{' '}<span className={adjustFieldErrors.outReason ? 'text-red-600' : ''}>*</span></label>
                  <select className="input" value={adjustOutReason} onChange={(e) => setAdjustOutReason(e.target.value)}>
                    <option value="">{tx('Elige el motivo…')}</option>
                    {OUT_REASONS.map((r) => <option key={r.value} value={r.value}>{r.label}</option>)}
                  </select>
                  {adjustFieldErrors.outReason && <p className="text-red-600 text-xs mt-1">{adjustFieldErrors.outReason}</p>}
                </div>
              )}
              <div>
                <label className="text-xs font-medium text-gray-600">{adjustDirection === 'OUT' ? tx('Comentario (opcional)') : tx('Motivo')}</label>
                <input className="input" value={adjustReason} onChange={(e) => setAdjustReason(e.target.value)}
                  placeholder={adjustDirection === 'OUT' ? tx('Ej. se rompió al acomodar') : tx('Compra, corrección...')} />
                {adjustFieldErrors.reason && <p className="text-red-600 text-xs mt-1">{adjustFieldErrors.reason}</p>}
              </div>
              <div className="flex gap-2 justify-end pt-2">
                <button type="button" className="btn-secondary" onClick={() => setAdjustModal(null)}>{tx('Cancelar')}</button>
                <button type="submit" className="btn-primary" disabled={loading || adjustQtyNum === 0 || adjustPreviewStock < 0 || adjustPreviewExceedsLimit}>
                  {loading ? tx('Guardando...') : tx('Guardar')}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Bulk discount modal */}
      {bulkDiscountModal && (
        <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50 p-4">
          <div className="relative bg-white rounded-xl shadow-xl w-full max-w-sm p-6">
            <ModalCloseButton onClick={() => setBulkDiscountModal(false)} />
            <h3 className="text-lg font-bold mb-1 pr-8">{tx('Aplicar descuento de oferta')}</h3>
            <p className="text-sm text-gray-500 mb-4">
              A {selectedIds.size}{' '}{selectedIds.size === 1 ? tx('producto') : tx('productos')}{' '}{selectedIds.size === 1 ? tx('seleccionado') : tx('seleccionados')}{' '}{tx('— se le muestra al cliente en la tienda pública.')}
            </p>
            <label className="text-xs font-medium text-gray-600">{tx('Descuento (%)')}</label>
            <input
              className="input" type="number" min="0" max="100" step="1" autoFocus placeholder={tx('Ej. 15')}
              value={bulkDiscountValue}
              onChange={(e) => setBulkDiscountValue(e.target.value)}
            />
            <div className="flex gap-2 justify-end pt-4">
              <button type="button" className="btn-secondary" onClick={() => setBulkDiscountModal(false)}>{tx('Cancelar')}</button>
              <button
                type="button" className="text-xs font-semibold text-red-600 hover:underline mr-auto"
                onClick={async () => { await handleBulkDiscount(null); setBulkDiscountModal(false) }}
              >
               {tx('Quitar descuento')}
              </button>
              <button
                type="button" className="btn-primary" disabled={bulkDiscountValue === ''}
                onClick={async () => { await handleBulkDiscount(Number(bulkDiscountValue)); setBulkDiscountModal(false) }}
              >
               {tx('Aplicar')}
              </button>
            </div>
          </div>
        </div>
      )}

      {showSiblingStock && <SiblingStockModal onClose={() => setShowSiblingStock(false)} />}

      {/* Etiquetas de código de barras: PDF con una etiqueta por página (LABEL_SIZE). En PC
          "Imprimir" lo manda directo a la impresora de etiquetas vía QZ Tray; "Descargar
          PDF" es el respaldo (celular: se comparte a la app de la impresora). */}
      {labelModal && (
        <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50 p-4">
          <div className="relative bg-white rounded-xl shadow-xl w-full max-w-sm p-6">
            <ModalCloseButton onClick={() => !labelLoading && setLabelModal(null)} />
            <h3 className="text-lg font-bold mb-1 pr-8">{tx('🖨️ Imprimir códigos')}</h3>
            <p className="text-sm text-gray-500 mb-4">
              {labelModal.product
                ? <>{labelModal.product.name} — <span className="font-mono">{labelModal.product.barcode}</span></>
                : tx('Todos los productos con código, en orden alfabético.')}
            </p>
            <label className="text-xs font-medium text-gray-600">{labelModal.product ? tx('Cantidad de etiquetas') : tx('Etiquetas por producto')}</label>
            <input className="input" type="number" min="1" max="500" value={labelCopies} onChange={(e) => setLabelCopies(e.target.value)} />
            {/* Impresora de etiquetas: solo SUPER_ADMIN la ve y la elige (una vez por
                computadora, se recuerda); para los demás no se muestra. */}
            {!isSuperAdmin ? null : choosingPrinter ? (
              <div className="mt-3">
                <label className="text-xs font-medium text-gray-600">{tx('Impresora de etiquetas')}</label>
                {labelPrinters === null ? (
                  <p className="text-sm text-gray-400">{tx('Buscando impresoras…')}</p>
                ) : labelPrinters.length === 0 ? (
                  <p className="text-sm text-amber-700">{tx('No se pudo conectar con QZ Tray en esta computadora. Usa "Descargar PDF".')}</p>
                ) : (
                  <select className="input" value={labelPrinter} onChange={(e) => setLabelPrinter(e.target.value)}>
                    <option value="">{tx('Elige la impresora…')}</option>
                    {labelPrinters.map((n) => <option key={n} value={n}>{n}</option>)}
                  </select>
                )}
              </div>
            ) : (
              <p className="text-xs text-gray-500 mt-3">
               {tx('Impresora:')}{' '}<span className="font-medium">{labelPrinter}</span>{' '}
                <button type="button" className="text-purple-600 hover:underline" onClick={() => { setChoosingPrinter(true); loadLabelPrinters() }}>{tx('Cambiar')}</button>
              </p>
            )}
            <div className="flex flex-wrap gap-2 justify-end pt-4">
              <button type="button" className="btn-secondary" disabled={labelLoading} onClick={() => setLabelModal(null)}>{tx('Cancelar')}</button>
              <button type="button" className="btn-secondary" disabled={labelLoading} onClick={handleDownloadLabels}>{tx('Descargar PDF')}</button>
              <button type="button" className="btn-primary" disabled={labelLoading || (isSuperAdmin && !labelPrinter)} onClick={handlePrintLabels}>
                {labelLoading ? tx('Imprimiendo…') : tx('Imprimir')}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Carga masiva de productos por Excel — requiere permiso "Agregar" de Inventario (ver el botón que lo abre). */}
      {bulkImportModal && (
        <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50 p-4">
          <div className="relative bg-white rounded-xl shadow-xl w-full max-w-md p-6 max-h-[90vh] overflow-y-auto">
            <ModalCloseButton onClick={() => setBulkImportModal(false)} />
            <h3 className="text-lg font-bold mb-1 pr-8">{tx('Carga masiva de productos')}</h3>

            {!bulkImportResult ? (
              <>
                <p className="text-sm text-gray-500 mb-4">
                 {tx('Sube un Excel con el mismo formato que la plantilla — cada fila válida da de alta un producto nuevo. Un código de producto repetido (contra el catálogo o dentro del mismo archivo) se reporta como error, nunca actualiza el producto existente.')}
                </p>
                <form onSubmit={handleBulkImportSubmit} className="space-y-3">
                  <input
                    type="file" accept=".xlsx"
                    onChange={(e) => setBulkImportFile(e.target.files?.[0] || null)}
                    className="text-sm"
                  />
                  <div className="flex gap-2 justify-end pt-2">
                    <button type="button" className="btn-secondary" onClick={() => setBulkImportModal(false)} disabled={bulkImporting}>{tx('Cancelar')}</button>
                    <button type="submit" className="btn-primary" disabled={!bulkImportFile || bulkImporting}>
                      {bulkImporting ? tx('Procesando...') : tx('Subir archivo')}
                    </button>
                  </div>
                </form>
              </>
            ) : (
              <>
                <p className="text-sm text-gray-700 mb-1">
                  <span className="font-semibold text-green-700">{bulkImportResult.created}</span>{' '}{bulkImportResult.created === 1 ? tx('producto') : tx('productos')}{' '}{bulkImportResult.created === 1 ? tx('creado') : tx('creados')}
                  {bulkImportResult.errorCount > 0 && (
                    <> — <span className="font-semibold text-red-600">{bulkImportResult.errorCount}</span>{' '}{tx('con error')}</>
                  )}
                </p>
                {bulkImportResult.errorCount > 0 && (
                  <div className="mt-3 space-y-1.5 max-h-64 overflow-y-auto">
                    {bulkImportResult.errors.map((e, i) => (
                      <div key={i} className="text-xs bg-red-50 text-red-700 rounded px-3 py-2">
                        <span className="font-semibold">{tx('Fila')}{' '}{e.row}:</span> {e.message}
                      </div>
                    ))}
                    {bulkImportResult.errorCount > bulkImportResult.errors.length && (
                      <p className="text-xs text-gray-400 pt-1">
                       {tx('y')}{' '}{bulkImportResult.errorCount - bulkImportResult.errors.length}{' '}{bulkImportResult.errorCount - bulkImportResult.errors.length === 1 ? tx('error') : tx('errores')}{' '}{tx('más — descarga el reporte completo abajo.')}
                      </p>
                    )}
                  </div>
                )}
                <div className="flex gap-2 justify-end pt-4">
                  {bulkImportResult.errorReportBase64 && (
                    <button type="button" className="btn-secondary text-sm mr-auto" onClick={handleDownloadErrorReport}>
                     {tx('⬇️ Descargar reporte de errores')}
                    </button>
                  )}
                  <button type="button" className="btn-secondary" onClick={openBulkImport}>{tx('Cargar otro archivo')}</button>
                  <button type="button" className="btn-primary" onClick={() => setBulkImportModal(false)}>{tx('Cerrar')}</button>
                </div>
              </>
            )}
          </div>
        </div>
      )}

      {/* Actualizar existencias: la hoja de inventario en Excel, con "Cantidad real" llenada,
          deja el stock de cada producto en esa cantidad (ver StockImportService). */}
      {stockImportModal && (
        <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50 p-4">
          <div className="relative bg-white rounded-xl shadow-xl w-full max-w-md p-6 max-h-[90vh] overflow-y-auto">
            <ModalCloseButton onClick={() => !stockImporting && setStockImportModal(false)} />
            <h3 className="text-lg font-bold mb-1 pr-8">{tx('Actualizar existencias')}</h3>

            {!stockImportResult ? (
              <>
                <ol className="text-sm text-gray-600 mb-4 list-decimal pl-5 space-y-1">
                  <li>
                   {tx('Descarga la hoja de inventario:')}{' '}
                    <button type="button" className="text-purple-600 hover:underline font-medium" disabled={countSheetLoading !== null} onClick={() => handleDownloadCountSheet('xlsx')}>
                      {countSheetLoading === 'xlsx' ? tx('Generando…') : tx('Inventario Excel')}
                    </button>
                  </li>
                  <li>{tx('Escribe en')}{' '}<span className="font-medium">{tx('"Cantidad real"')}</span>{' '}{tx('lo que contaste. Deja vacíos los productos que no quieras cambiar.')}</li>
                  <li>{tx('Sube el archivo: cada producto queda con su cantidad real.')}</li>
                </ol>
                {missingBarcodes > 0 && (
                  <p className="text-xs text-amber-700 bg-amber-50 rounded px-3 py-2 mb-3">{tx('Hay')}{' '}{missingBarcodes}{' '}{missingBarcodes > 1 ? tx('productos') : tx('producto')}{' '}{tx('sin código: genera los códigos antes de descargar la hoja, o esas filas no se podrán actualizar.')}</p>
                )}
                <form onSubmit={handleStockImportSubmit} className="space-y-3">
                  <input type="file" accept=".xlsx" onChange={(e) => setStockImportFile(e.target.files?.[0] || null)} className="text-sm" />
                  <div className="flex gap-2 justify-end pt-2">
                    <button type="button" className="btn-secondary" onClick={() => setStockImportModal(false)} disabled={stockImporting}>{tx('Cancelar')}</button>
                    <button type="submit" className="btn-primary" disabled={!stockImportFile || stockImporting}>
                      {stockImporting ? tx('Procesando...') : tx('Subir archivo')}
                    </button>
                  </div>
                </form>
              </>
            ) : (
              <>
                <p className="text-sm text-gray-700 mb-1">
                  <span className="font-semibold text-green-700">{stockImportResult.updated}</span>{' '}{stockImportResult.updated === 1 ? tx('actualizado') : tx('actualizados')}
                  {' · '}<span className="font-semibold">{stockImportResult.unchanged}</span>{' '}{tx('sin cambio')}
                  {stockImportResult.errorCount > 0 && (
                    <> · <span className="font-semibold text-red-600">{stockImportResult.errorCount}</span>{' '}{tx('con error')}</>
                  )}
                </p>
                {stockImportResult.totalRows === 0 && (
                  <p className="text-sm text-gray-500">{tx('El archivo no tenía ninguna "Cantidad real" capturada.')}</p>
                )}
                {stockImportResult.errorCount > 0 && (
                  <div className="mt-3 space-y-1.5 max-h-64 overflow-y-auto">
                    {stockImportResult.errors.map((e, i) => (
                      <div key={i} className="text-xs bg-red-50 text-red-700 rounded px-3 py-2">
                        <span className="font-semibold">{tx('Fila')}{' '}{e.row}:</span> {e.message}
                      </div>
                    ))}
                    {stockImportResult.errorCount > stockImportResult.errors.length && (
                      <p className="text-xs text-gray-400 pt-1">{tx('y')}{' '}{stockImportResult.errorCount - stockImportResult.errors.length}{' '}{tx('error(es) más.')}</p>
                    )}
                  </div>
                )}
                <div className="flex gap-2 justify-end pt-4">
                  <button type="button" className="btn-secondary" onClick={openStockImport}>{tx('Cargar otro archivo')}</button>
                  <button type="button" className="btn-primary" onClick={() => setStockImportModal(false)}>{tx('Cerrar')}</button>
                </div>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  )
}

/**
 * Modal "Buscar en tiendas asociadas": consulta de solo lectura de stock disponible en las
 * sucursales que comparten el mismo Supervisor de tiendas que la del usuario en sesión (ver
 * `getSiblingStock`/`TiendaRepository#findSiblingTiendas` en el backend) — nunca la propia
 * tienda, esa ya se ve en la tabla principal de Inventario.
 *
 * Visible para cualquier rol con acceso a esta pantalla, no solo ADMIN: un cajero o
 * vendedor también necesita poder decirle a un cliente "no lo tenemos aquí, pero sí en la
 * sucursal X" sin que eso le dé acceso a nada más de esa otra tienda. Si la tienda del
 * usuario no tiene un Supervisor asignado (o no tiene sucursales hermanas), el backend
 * regresa una página vacía en vez de un error — se muestra igual que "sin resultados".
 */
function SiblingStockModal({ onClose }) {
  useEscapeClose(true, onClose)
  const [q, setQ] = useState('')
  const [results, setResults] = useState([])
  const [searched, setSearched] = useState(false)
  const [loading, setLoading] = useState(false)

  // Debounce de 350ms (un poco más largo que el resto de buscadores de la app porque este
  // le pega a varias tiendas a la vez) — no busca nada con menos de 2 caracteres, para no
  // pegarle a la API con cada letra de una búsqueda que apenas empieza.
  useEffect(() => {
    if (q.trim().length < 2) {
      setResults([])
      setSearched(false)
      return
    }
    setLoading(true)
    const t = setTimeout(() => {
      getSiblingStock({ q: q.trim(), size: 50 })
        .then((r) => setResults(r.data.data?.content ?? []))
        .finally(() => { setLoading(false); setSearched(true) })
    }, 350)
    return () => clearTimeout(t)
  }, [q])

  return (
    <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50 p-4">
      <div className="relative bg-white rounded-xl shadow-xl w-full max-w-lg p-6 max-h-[80vh] overflow-y-auto">
        <ModalCloseButton onClick={onClose} />
        <h3 className="text-lg font-bold mb-1 pr-8">{tx('🏬 Buscar en tiendas asociadas')}</h3>
        <p className="text-sm text-gray-500 mb-4">
         {tx('Busca un producto por nombre o código para ver si hay existencias en otras sucursales de tu mismo grupo.')}
        </p>
        <input
          className="input" autoFocus placeholder={tx('Nombre o código del producto...')}
          value={q} onChange={(e) => setQ(e.target.value)}
        />

        <div className="mt-4">
          {loading ? (
            <p className="text-sm text-gray-400 text-center py-6">{tx('Buscando...')}</p>
          ) : !searched ? (
            <p className="text-sm text-gray-400 text-center py-6">{tx('Escribe al menos 2 letras para buscar.')}</p>
          ) : results.length === 0 ? (
            <p className="text-sm text-gray-400 text-center py-6">
             {tx('Sin resultados en tiendas asociadas — puede que ninguna tenga existencias de eso, o que tu tienda no tenga sucursales asociadas todavía.')}
            </p>
          ) : (
            <div className="border border-gray-200 rounded-lg divide-y divide-gray-100">
              {results.map((p) => (
                <div key={`${p.tienda?.id}-${p.id}`} className="flex items-center justify-between px-3 py-2 text-sm">
                  <div className="min-w-0">
                    <p className="font-medium text-gray-900 truncate">{p.name}</p>
                    <p className="text-xs text-gray-400">🏬 {p.tienda?.name ?? '—'}</p>
                  </div>
                  <span className="text-green-600 font-semibold text-sm shrink-0 ml-3">{p.stock} {p.unit}</span>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="flex justify-end pt-4">
          <button type="button" className="btn-secondary" onClick={onClose}>{tx('Cerrar')}</button>
        </div>
      </div>
    </div>
  )
}
