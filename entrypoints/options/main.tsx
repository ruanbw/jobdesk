import React from 'react';
import ReactDOM from 'react-dom/client';

import App from './App.tsx';
import { applyTheme, loadTheme } from '@/lib/theme.ts';

import '@/assets/tailwind.css';

void loadTheme().then(applyTheme)

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
