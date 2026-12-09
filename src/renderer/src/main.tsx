import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import App from './App'
import { installScrollbarHover } from './lib/scrollbar-hover'
import './styles.css'

installScrollbarHover()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>
)
