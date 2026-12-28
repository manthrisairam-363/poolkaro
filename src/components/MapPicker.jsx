// Full-screen "drop a pin" map for an exact pickup or drop point.
//
// The pin stays fixed in the middle; the owner drags the MAP until the pin is on the right gate
// or bus stop, then confirms. "Use my current location" only moves the map — nothing is saved
// until the owner sees the spot and taps Confirm.
//
// Map images and place search: Geoapify (free plan allows commercial use, with the "Powered by
// Geoapify" credit) when VITE_GEOAPIFY_KEY is set in Vercel; otherwise the volunteer-run
// OpenStreetMap servers, which are fine for light use only. Search is always shown: without a key
// it uses OpenStreetMap's Nominatim (one search per tap — their rules forbid search-as-you-type).
// Riders never load this map — they get a Google Maps link — so only owners setting a pin use it.
//
// The bottom-right credit tells you which is live: "Powered by Geoapify" = the key is in the build.
import { useEffect, useRef, useState } from 'react'
import L from 'leaflet'
import 'leaflet/dist/leaflet.css'
import { CITY_CENTER } from '../lib/cities'

const GEOAPIFY_KEY = import.meta.env.VITE_GEOAPIFY_KEY || ''

// Place search stays inside the person's city, so the right result comes up in fewer searches.
const CITY_RADIUS_M = 80000
const cityCenter = (city) => CITY_CENTER[city] || CITY_CENTER.Hyderabad
// "Delhi NCR" is not a place on the map; Noida and Gurgaon are not in "Delhi" either.
const withCity = (text, city) => (city && city !== 'Delhi NCR' ? `${text}, ${city}` : text)

// Same search again (reopening the map, tapping Search twice): no second request.
const searchCache = new Map()
async function geocode(text, city, near) {
  if (!text) return []
  const key = `${city}|${text.trim().toLowerCase()}`
  if (searchCache.has(key)) return searchCache.get(key)
  const r = await lookup(text, city, near)
  if (r.length) searchCache.set(key, r)
  return r
}

async function lookup(text, city, near) {
  if (!GEOAPIFY_KEY) return nominatim(text, city)
  const [clat, clng] = cityCenter(city)
  const p = new URLSearchParams({ text: withCity(text, city), filter: `circle:${clng},${clat},${CITY_RADIUS_M}`, limit: '5', format: 'json', apiKey: GEOAPIFY_KEY })
  if (near) p.set('bias', `proximity:${near[1]},${near[0]}`)
  try {
    const r = await fetch(`https://api.geoapify.com/v1/geocode/search?${p}`)
    if (!r.ok) return []
    const j = await r.json()
    return (j.results || []).map(x => ({ label: x.formatted, lat: x.lat, lng: x.lon }))
  } catch { return [] }
}

// Short, readable name for a pinned spot, e.g. "Road No 1, Prashanth Nagar" — street/place and
// locality, no city or PIN code (the ride already shows the area and city). Empty string if unknown.
const joinShort = (...parts) => {
  const seen = new Set(), out = []
  for (const p of parts) { const t = (p || '').trim(); if (t && !seen.has(t.toLowerCase())) { seen.add(t.toLowerCase()); out.push(t) } }
  return out.slice(0, 2).join(', ').slice(0, 80)
}
// Also returns `places`: the locality names around the pin, most exact first (see areaFromPlaces).
const NOTHING = { label: '', places: [] }
// "Road 1, Beerappagadda, Uppal, Hyderabad - 500039, Telangana, India" → the parts before the city.
function localParts(address, city) {
  const parts = String(address || '').split(',').map(t => t.trim()), c = (city || '').toLowerCase()
  const end = c ? parts.findIndex(t => t.toLowerCase().startsWith(c)) : -1
  return end > 0 ? parts.slice(0, end) : parts.slice(0, 4)
}
async function reverseName(lat, lng) {
  try {
    if (GEOAPIFY_KEY) {
      const p = new URLSearchParams({ lat: String(lat), lon: String(lng), format: 'json', apiKey: GEOAPIFY_KEY })
      const r = await fetch(`https://api.geoapify.com/v1/geocode/reverse?${p}`)
      if (!r.ok) return NOTHING
      const x = (await r.json()).results?.[0]
      if (!x) return NOTHING
      const place = x.name || (x.housenumber && x.street ? `${x.housenumber} ${x.street}` : x.street)
      return {
        label: joinShort(place, x.suburb || x.district || x.neighbourhood, place ? '' : x.address_line1),
        places: [x.neighbourhood, x.quarter, x.suburb, x.village, x.town, x.district, x.name, x.street, ...localParts(x.formatted, x.city)],
      }
    }
    const wait = 1100 - (Date.now() - lastNominatim)
    if (wait > 0) await new Promise(r => setTimeout(r, wait))
    lastNominatim = Date.now()
    const p = new URLSearchParams({ lat: String(lat), lon: String(lng), format: 'jsonv2', zoom: '18', addressdetails: '1' })
    const r = await fetch(`https://nominatim.openstreetmap.org/reverse?${p}`, { headers: { Accept: 'application/json' } })
    if (!r.ok) return NOTHING
    const x = await r.json(), a = x.address || {}
    return {
      label: joinShort(x.name || a.amenity || a.building || a.road, a.neighbourhood || a.suburb || a.quarter || a.city_district),
      places: [a.neighbourhood, a.residential, a.quarter, a.suburb, a.village, a.town, a.city_district, x.name, a.road, ...localParts(x.display_name, a.city)],
    }
  } catch { return NOTHING }
}

// Free fallback search (OpenStreetMap). Rules: max 1 request a second, no search-as-you-type —
// we only search when the user taps Search.
let lastNominatim = 0
async function nominatim(text, city) {
  const wait = 1100 - (Date.now() - lastNominatim)
  if (wait > 0) await new Promise(r => setTimeout(r, wait))
  lastNominatim = Date.now()
  const p = new URLSearchParams({ q: withCity(text, city), format: 'jsonv2', countrycodes: 'in', limit: '5', bounded: '1' })
  const [lat, lng] = cityCenter(city), d = 0.75   // about ±80 km around the city
  p.set('viewbox', `${lng - d},${lat + d},${lng + d},${lat - d}`)
  try {
    const r = await fetch(`https://nominatim.openstreetmap.org/search?${p}`, { headers: { Accept: 'application/json' } })
    if (!r.ok) return []
    const j = await r.json()
    return (j || []).map(x => ({ label: x.display_name, lat: +x.lat, lng: +x.lon }))
  } catch { return [] }
}

export default function MapPicker({ title = 'Set the exact spot', initial, areaHint, city = 'Hyderabad', onConfirm, onClose }) {
  const box = useRef(null)
  const map = useRef(null)
  const [center, setCenter] = useState(null)
  const [locating, setLocating] = useState(false)
  const [note, setNote] = useState('')
  const [query, setQuery] = useState('')
  const [results, setResults] = useState([])
  const [searching, setSearching] = useState(false)
  const [confirming, setConfirming] = useState(false)

  // Confirm: also look up a readable name for the spot (at most 4 s — never block the pin on it).
  async function confirm() {
    if (!center || confirming) return
    // Still looking at the whole city: nobody has chosen a spot yet.
    if (map.current && map.current.getZoom() < 14) { setNote('Search your place or zoom in until you see your street, then confirm.'); return }
    setConfirming(true)
    const found = await Promise.race([reverseName(center.lat, center.lng), new Promise(r => setTimeout(() => r(NOTHING), 4000))])
    onConfirm({ ...center, ...found })
  }

  useEffect(() => {
    const start = initial?.lat != null ? [initial.lat, initial.lng] : cityCenter(city)
    const m = L.map(box.current, { zoomControl: false, attributionControl: true, zoomAnimation: false /* closing mid-animation crashes Leaflet */ }).setView(start, initial?.lat != null ? 17 : 12)
    L.control.zoom({ position: 'topright' }).addTo(m)
    if (GEOAPIFY_KEY) {
      L.tileLayer(`https://maps.geoapify.com/v1/tile/osm-bright/{z}/{x}/{y}.png?apiKey=${GEOAPIFY_KEY}`, {
        maxZoom: 20,
        attribution: 'Powered by <a href="https://www.geoapify.com/" target="_blank" rel="noopener">Geoapify</a> | © <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> contributors',
      }).addTo(m)
    } else {
      L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
        maxZoom: 19,
        attribution: '© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> contributors',
      }).addTo(m)
    }
    const update = () => { const c = m.getCenter(); setCenter({ lat: +c.lat.toFixed(6), lng: +c.lng.toFixed(6) }) }
    m.on('move', update)
    update()
    map.current = m
    window.__ckMap = m   // for automated tests only

    // No pin yet: jump to the area the ride starts/ends in, when we can look it up.
    if (initial?.lat == null && areaHint) {
      const from = m.getCenter()
      // The answer can come late: if the person already moved the map, leave it where they put it.
      geocode(areaHint, city).then(r => { if (r[0] && map.current === m && m.getCenter().equals(from)) m.setView([r[0].lat, r[0].lng], 15, { animate: false }) })
    }

    const prev = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => {
      document.body.style.overflow = prev
      map.current = null
      if (window.__ckMap === m) delete window.__ckMap
      // Closing while the map is still sliding to a place: stop the animation first, or Leaflet
      // throws from its next animation frame after the map is gone.
      try { m.stop(); m.off(); m.remove() } catch (_) {}
    }
  }, [])

  // Phone Back button / iPhone swipe-back closes the map instead of leaving Post Ride.
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose
  useEffect(() => {
    let closedByBack = false
    window.history.pushState({ ckMapPicker: true }, '')
    const onPop = () => { closedByBack = true; onCloseRef.current?.() }
    window.addEventListener('popstate', onPop)
    return () => {
      window.removeEventListener('popstate', onPop)
      if (!closedByBack && window.history.state?.ckMapPicker) window.history.back()
    }
  }, [])

  function goToMyLocation() {
    if (!navigator.geolocation) { setNote('This phone cannot share its location. Drag the map to the spot instead.'); return }
    setLocating(true); setNote('')
    navigator.geolocation.getCurrentPosition(
      pos => {
        setLocating(false)
        const { latitude, longitude, accuracy } = pos.coords
        map.current?.setView([latitude, longitude], 18, { animate: false })
        setNote(accuracy > 60
          ? `Your location is approximate (about ±${Math.round(accuracy)} m). Drag the map so the pin is on the exact spot.`
          : 'Moved to your current location. Check the pin is on the right spot, then confirm.')
      },
      err => {
        setLocating(false)
        setNote(err.code === 1
          ? 'Location permission was denied. Allow location for CarpoolKaro in your phone settings, or drag the map to the spot.'
          : 'Could not get your location. Drag the map to the spot instead.')
      },
      { enableHighAccuracy: true, timeout: 12000, maximumAge: 0 },
    )
  }

  async function search(e) {
    e?.preventDefault()
    if (!query.trim()) return
    setSearching(true)
    const c = map.current?.getCenter()
    const r = await geocode(query.trim(), city, c ? [c.lat, c.lng] : null)
    setResults(r); setSearching(false)
    if (!r.length) setNote('No place found. Drag the map to the spot instead.')
  }

  const btn = { border: 'none', borderRadius: 12, fontWeight: 800, fontSize: 15, cursor: 'pointer', padding: '14px 16px' }

  return (
    <div style={{ position: 'fixed', inset: 0, zIndex: 9000, background: '#fff', display: 'flex', flexDirection: 'column' }}>
      {/* Header */}
      {/* The app draws under the iPhone status bar (black-translucent), so the header starts below it. */}
      <div style={{ background: '#111', color: '#fff', padding: 'calc(12px + env(safe-area-inset-top)) 14px 12px', display: 'flex', alignItems: 'center', gap: 12, flexShrink: 0 }}>
        <button onClick={onClose} aria-label="Back" style={{ background: '#2a2a2a', border: 'none', color: '#fff', fontSize: 14, fontWeight: 700, cursor: 'pointer', padding: '8px 12px', borderRadius: 10, flexShrink: 0 }}>← Back</button>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ fontWeight: 800, fontSize: 16 }}>{title}</div>
          <div style={{ fontSize: 11, color: '#aaa' }}>Drag the map until the pin is exactly on the spot</div>
        </div>
      </div>

      {(
        <form onSubmit={search} style={{ display: 'flex', gap: 8, padding: '8px 12px', background: '#f8fafc', borderBottom: '1px solid #e2e8f0', flexShrink: 0 }}>
          <input value={query} onChange={e => setQuery(e.target.value)} placeholder="Search a place, e.g. Uppal metro"
            style={{ flex: 1, padding: '10px 12px', border: '1.5px solid #e2e8f0', borderRadius: 10, fontSize: 14 }} />
          <button type="submit" disabled={searching} style={{ ...btn, padding: '10px 14px', fontSize: 13, background: '#111', color: '#fff' }}>{searching ? '…' : 'Search'}</button>
        </form>
      )}

      {/* Map with a fixed centre pin */}
      <div style={{ position: 'relative', flex: 1, minHeight: 0 }}>
        <div ref={box} style={{ position: 'absolute', inset: 0 }} />
        <div aria-hidden style={{ position: 'absolute', left: '50%', top: '50%', transform: 'translate(-50%, -100%)', zIndex: 500, pointerEvents: 'none', fontSize: 40, lineHeight: 1, filter: 'drop-shadow(0 2px 3px rgba(0,0,0,.35))' }}>📍</div>
        <div aria-hidden style={{ position: 'absolute', left: '50%', top: '50%', width: 8, height: 8, marginLeft: -4, marginTop: -4, borderRadius: '50%', background: 'rgba(0,0,0,.35)', zIndex: 499, pointerEvents: 'none' }} />
        {results.length > 0 && (
          <div style={{ position: 'absolute', top: 8, left: 12, right: 12, zIndex: 600, background: '#fff', borderRadius: 12, boxShadow: '0 4px 16px rgba(0,0,0,.15)', overflow: 'hidden' }}>
            {results.map((r, i) => (
              <button key={i} onClick={() => { map.current?.setView([r.lat, r.lng], 17, { animate: false }); setResults([]); setNote('Moved to the search result. Adjust the pin if needed, then confirm.') }}
                style={{ display: 'block', width: '100%', textAlign: 'left', background: 'none', border: 'none', borderTop: i ? '1px solid #f1f5f9' : 'none', padding: '10px 12px', fontSize: 13, cursor: 'pointer' }}>
                📍 {r.label}
              </button>
            ))}
          </div>
        )}
      </div>

      {/* Actions */}
      <div style={{ padding: '12px 14px calc(12px + env(safe-area-inset-bottom))', background: '#fff', borderTop: '1px solid #e2e8f0', flexShrink: 0 }}>
        {note && <div style={{ fontSize: 12, color: '#475569', background: '#f1f5f9', borderRadius: 10, padding: '8px 10px', marginBottom: 10, lineHeight: 1.5 }}>{note}</div>}
        <button onClick={goToMyLocation} disabled={locating}
          style={{ ...btn, width: '100%', background: '#eff6ff', color: '#1d4ed8', marginBottom: 8, opacity: locating ? 0.6 : 1 }}>
          {locating ? 'Finding you…' : '🎯 Use my current location'}
        </button>
        <button onClick={confirm} disabled={!center || confirming}
          style={{ ...btn, width: '100%', background: '#facc15', color: '#111', opacity: confirming ? 0.7 : 1 }}>
          {confirming ? 'Saving the spot…' : '✅ Confirm this spot'}
        </button>
      </div>
    </div>
  )
}
