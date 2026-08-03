import { useEffect, useRef } from 'react'
import * as maplibregl from 'maplibre-gl'
import 'maplibre-gl/dist/maplibre-gl.css'
import './App.css'

// East Bay / Oakland, centered roughly on the old Key System hub near 12th St.
const OAKLAND_CENTER: [number, number] = [-122.2712, 37.8044]

function App() {
  const mapContainer = useRef<HTMLDivElement>(null)
  const mapRef = useRef<maplibregl.Map | null>(null)

  useEffect(() => {
    if (!mapContainer.current || mapRef.current) return

    mapRef.current = new maplibregl.Map({
      container: mapContainer.current,
      style: 'https://tiles.openfreemap.org/styles/liberty',
      center: OAKLAND_CENTER,
      zoom: 12,
    })

    mapRef.current.addControl(new maplibregl.NavigationControl(), 'top-right')

    return () => {
      mapRef.current?.remove()
      mapRef.current = null
    }
  }, [])

  return (
    <div id="app-root">
      <header id="app-header">
        <h1>Key System Transit — 1941</h1>
        <p>The East Bay's historic streetcar network, reimagined as a modern transit app.</p>
      </header>
      <div id="map" ref={mapContainer} />
    </div>
  )
}

export default App
