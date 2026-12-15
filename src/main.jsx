import React from 'react'
import ReactDOM from 'react-dom/client'
import App from './App.jsx'
import { PermisosPublico } from './Permisos.jsx'
import { ParkingResidente } from './Parking.jsx'

ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    {new URLSearchParams(window.location.search).has('permisos') ? <PermisosPublico /> : new URLSearchParams(window.location.search).has('parking') ? <ParkingResidente /> : <App />}
  </React.StrictMode>
)
