import React from 'react'
import ReactDOM from 'react-dom/client'
import App from './App.jsx'
import { PermisosPublico } from './Permisos.jsx'

ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    {new URLSearchParams(window.location.search).has('permisos') ? <PermisosPublico /> : <App />}
  </React.StrictMode>
)
