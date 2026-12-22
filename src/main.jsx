import React from 'react'
import ReactDOM from 'react-dom/client'
import { loadLanguage } from './i18n'
import './index.css'

/**
 * Entry point de la aplicación (Vite + React). Monta el componente raíz `App`
 * en el nodo `#root` del `index.html`, envuelto en `React.StrictMode`.
 *
 * El diccionario de idioma se carga ANTES de importar la app (igual que NexGym): las constantes
 * de cada pantalla (menú, etiquetas) se traducen al evaluarse su módulo. En español no descarga nada.
 */
loadLanguage().then(async () => {
  const [{ default: App }, { ThemeProvider }] = await Promise.all([
    import('./App.jsx'),
    import('./context/ThemeContext.jsx'),
  ])
  ReactDOM.createRoot(document.getElementById('root')).render(
    <React.StrictMode>
      <ThemeProvider>
        <App />
      </ThemeProvider>
    </React.StrictMode>,
  )
})
