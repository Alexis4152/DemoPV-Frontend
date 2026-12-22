import { createContext, useCallback, useContext, useEffect, useState } from 'react'

// Modo claro/oscuro (igual que NexGym, context/ThemeContext.jsx): preferencia de cada persona en
// SU navegador, no un dato de la tienda. Por defecto claro, como siempre se ha visto.
const STORAGE_KEY = 'pos_theme'

const ThemeContext = createContext(null)

function readPreference() {
  try {
    return localStorage.getItem(STORAGE_KEY) === 'dark'
  } catch {
    return false
  }
}

export function ThemeProvider({ children }) {
  const [dark, setDark] = useState(readPreference)

  const toggle = useCallback(() => {
    setDark((d) => {
      try {
        localStorage.setItem(STORAGE_KEY, d ? 'light' : 'dark')
      } catch {
        /* almacenamiento bloqueado: el cambio aplica solo a esta visita */
      }
      return !d
    })
  }, [])

  return <ThemeContext.Provider value={{ dark, toggle }}>{children}</ThemeContext.Provider>
}

export const useTheme = () => useContext(ThemeContext)

/**
 * Aplica el modo oscuro a <html> mientras el componente que lo llama esté montado (el Layout
 * del sistema). Al salir (login, apartar en línea, ARCO, aviso de privacidad) se quita: esas
 * pantallas siempre se ven claras.
 */
export function usePortalDarkMode() {
  const { dark } = useTheme()
  useEffect(() => {
    document.documentElement.classList.toggle('dark', dark)
    return () => document.documentElement.classList.remove('dark')
  }, [dark])
}
