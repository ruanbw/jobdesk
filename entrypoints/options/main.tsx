import React from 'react'
import ReactDOM from 'react-dom/client'

import { syncThemeFromApp, watchThemeChanges } from '@/lib/theme.ts'
import App from './App.tsx'

import '@/assets/tailwind.css'

void syncThemeFromApp()
watchThemeChanges()

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
)
