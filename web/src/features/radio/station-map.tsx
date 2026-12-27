import 'leaflet/dist/leaflet.css'

import L from 'leaflet'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'

import { cn } from '@/lib/utils'

export type MapPoint = {
  id: number
  name: string
  lat: number
  lng: number
  /** The station's logo, filling the pin. */
  logo: ReactNode
  current?: boolean
}

const TILES = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png'
const ATTRIBUTION = '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
/** The server sends `Referrer-Policy: no-referrer`, and OpenStreetMap refuses tile requests
 * without a referer ("Access denied"). Tiles alone send this site's origin, never its path. */
export const TILE_OPTIONS: L.TileLayerOptions = {
  attribution: ATTRIBUTION,
  maxZoom: 19,
  referrerPolicy: 'strict-origin',
}

/** A world map (Leaflet, OpenStreetMap tiles) with each station's logo in a circle. `onSelect` fires on one;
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
  const pins = useRef(new Map<number, L.Marker>())
  // What React draws each pin's logo into.
  const [slots, setSlots] = useState<ReadonlyMap<number, HTMLElement>>(new Map())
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
    map.current = m
    // The map can mount inside a dialog that is still animating: measure again once it settles.
    const resize = new ResizeObserver(() => m.invalidateSize())
    resize.observe(el.current)
    const markers = pins.current
    return () => {
      resize.disconnect()
      m.remove()
      markers.clear()
      map.current = null
    }
  }, [])

  useEffect(() => {
    const m = map.current
    if (!m) return
    // Pins stay while their station does, so a logo is not loaded again each time a song changes.
    const gone = new Set(pins.current.keys())
    const fresh = new Map<number, HTMLElement>()
    for (const p of points) {
      gone.delete(p.id)
      let pin = pins.current.get(p.id)
      if (!pin) {
        const slot = document.createElement('div')
        fresh.set(p.id, slot)
        pin = L.marker([p.lat, p.lng], {
          icon: L.divIcon({ html: slot, className: 'station-pin', iconSize: [36, 36] }),
          riseOnHover: true,
        })
          .bindTooltip(document.createElement('span'), { offset: [18, 0] })
          .on('click', () => handlers.current.onSelect?.(p.id))
          .addTo(m)
        pins.current.set(p.id, pin)
      }
      pin.setLatLng([p.lat, p.lng]).setZIndexOffset(p.current ? 1000 : 0)
      const name = document.createElement('span')
      name.textContent = p.name // as text: a station's name is whatever its directory says
      pin.setTooltipContent(name)
      pin.getElement()?.setAttribute('aria-label', p.name)
    }
    for (const id of gone) {
      pins.current.get(id)?.remove()
      pins.current.delete(id)
    }
    if (gone.size || fresh.size)
      setSlots((old) => new Map([...old, ...fresh].filter(([id]) => !gone.has(id))))
    if (!fitted.current && points.length) {
      fitted.current = true
      if (points.length === 1) m.setView([points[0].lat, points[0].lng], 5)
      else m.fitBounds(L.latLngBounds(points.map((p) => [p.lat, p.lng])), { padding: [32, 32], maxZoom: 6 })
    }
  }, [points])

  return (
    <>
      <div
        ref={el}
        role="region"
        aria-label={label}
        className={cn('z-0 rounded-lg border-2 border-outline bg-surface', className)}
      />
      {points.map((p) => {
        const slot = slots.get(p.id)
        if (!slot) return null
        return createPortal(
          <span
            className={cn(
              'block size-9 overflow-hidden rounded-full border-2 border-outline bg-surface-raised',
              p.current && 'scale-125 border-4 border-primary',
            )}
          >
            {p.logo}
          </span>,
          slot,
          p.id,
        )
      })}
    </>
  )
}
