import 'leaflet/dist/leaflet.css'

import L from 'leaflet'
import { useEffect, useRef } from 'react'

import { cn } from '@/lib/utils'

export type MapPoint = { id: number; name: string; lat: number; lng: number; current?: boolean }

const TILES = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png'
const ATTRIBUTION = '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
/** The server sends `Referrer-Policy: no-referrer`, and OpenStreetMap refuses tile requests
 * without a referer ("Access denied"). Tiles alone send this site's origin, never its path. */
export const TILE_OPTIONS: L.TileLayerOptions = {
  attribution: ATTRIBUTION,
  maxZoom: 19,
  referrerPolicy: 'strict-origin',
}

/** A world map (Leaflet, OpenStreetMap tiles) with a dot per station. `onSelect` fires on a dot;
 * `onPick` fires on any other click, with its coordinates (the station form uses it). */
export function StationMap({
  points,
  onSelect,
  onPick,
  className,
  label,
}: {
  points: MapPoint[]
  onSelect?: (id: number) => void
  onPick?: (lat: number, lng: number) => void
  className?: string
  label: string
}) {
  const el = useRef<HTMLDivElement>(null)
  const map = useRef<L.Map | null>(null)
  const layer = useRef<L.LayerGroup | null>(null)
  const fitted = useRef(false)
  const handlers = useRef({ onSelect, onPick })
  useEffect(() => {
    handlers.current = { onSelect, onPick }
  })

  useEffect(() => {
    if (!el.current) return
    const m = L.map(el.current, { worldCopyJump: true, minZoom: 1 }).setView([30, 0], 2)
    L.tileLayer(TILES, TILE_OPTIONS).addTo(m)
    m.on('click', (e: L.LeafletMouseEvent) => {
      const { lat, lng } = e.latlng.wrap()
      handlers.current.onPick?.(Math.round(lat * 1e5) / 1e5, Math.round(lng * 1e5) / 1e5)
    })
    layer.current = L.layerGroup().addTo(m)
    map.current = m
    // The map can mount inside a dialog that is still animating: measure again once it settles.
    const resize = new ResizeObserver(() => m.invalidateSize())
    resize.observe(el.current)
    return () => {
      resize.disconnect()
      m.remove()
      map.current = null
    }
  }, [])

  useEffect(() => {
    const m = map.current
    const group = layer.current
    if (!m || !group) return
    group.clearLayers()
    const css = getComputedStyle(document.documentElement)
    const fg = css.getPropertyValue('--fg').trim() || '#111'
    const accent = css.getPropertyValue('--krill-accent').trim() || '#f50'
    for (const p of points) {
      L.circleMarker([p.lat, p.lng], {
        radius: p.current ? 9 : 7,
        color: fg,
        weight: 2,
        fillColor: accent,
        fillOpacity: p.current ? 1 : 0.85,
        bubblingMouseEvents: false,
      })
        .bindTooltip(p.name)
        .on('click', () => handlers.current.onSelect?.(p.id))
        .addTo(group)
    }
    if (!fitted.current && points.length) {
      fitted.current = true
      if (points.length === 1) m.setView([points[0].lat, points[0].lng], 5)
      else m.fitBounds(L.latLngBounds(points.map((p) => [p.lat, p.lng])), { padding: [32, 32], maxZoom: 6 })
    }
  }, [points])

  return (
    <div
      ref={el}
      role="region"
      aria-label={label}
      className={cn('z-0 rounded-lg border-2 border-outline bg-surface', className)}
    />
  )
}
