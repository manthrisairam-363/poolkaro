// Exact pickup / drop points of a ride.
//   24_pickup_points.sql  — the typed name, e.g. "Beerappagadda, Uppal"
//   25_point_pins.sql     — the exact map pin (lat/lng) picked on a map
// A typed name alone often can't be found on a map, so the Map button uses the PIN when there is
// one and falls back to searching the name.
//
//   <PickupPoints ride={ride} />            full: two rows, each with a "Map" link
//   <PickupPoints ride={ride} compact />    one small text line, no links (inside tappable cards)
//   <PointField … />                        form field: name + "Set exact spot on map"
//   pointsText(ride)                        lines for WhatsApp share messages
//   writeWithFallback(write, payload)       save even if the database is not updated yet
import { lazy, Suspense, useState } from 'react'

const MapPicker = lazy(() => import('./MapPicker'))   // Leaflet only loads when someone sets a pin

export const POINT_MAX = 80
export const SAME_SPOT_M = 500

const hasPin = (lat, lng) => lat != null && lng != null && lat !== '' && lng !== ''

// Google Maps for a point: the exact pin if there is one, else a search for the name in the city.
// Opening a map link is free — no key, nothing is sent to Google until the user taps it.
export function mapsUrl({ point, lat, lng, city }) {
  const q = hasPin(lat, lng) ? `${lat},${lng}` : [point, city].filter(Boolean).join(', ')
  return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(q)}`
}

// Straight-line distance in metres between two pins.
export function distanceM(a, b) {
  if (!a || !b || !hasPin(a.lat, a.lng) || !hasPin(b.lat, b.lng)) return Infinity
  const R = 6371000, rad = Math.PI / 180
  const dLat = (b.lat - a.lat) * rad, dLng = (b.lng - a.lng) * rad
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) ** 2
  return 2 * R * Math.asin(Math.sqrt(h))
}
export const sameSpot = (a, b) => distanceM(a, b) < SAME_SPOT_M
export const SAME_SPOT_MSG = 'Your pickup and drop pins are at the same place. Set the other one on the map before saving.'

const pinLink = (lat, lng) => `https://maps.google.com/?q=${lat},${lng}`
export function pointsText(r) {
  if (!r) return ''
  const line = (label, point, lat, lng) => {
    if (!point && !hasPin(lat, lng)) return ''
    return `📌 ${label}: ${point || 'pinned on map'}${hasPin(lat, lng) ? ` — ${pinLink(lat, lng)}` : ''}\n`
  }
  return line('Pickup point', r.pickup_point, r.pickup_lat, r.pickup_lng) + line('Drop point', r.drop_point, r.drop_lat, r.drop_lng)
}

// ── How far a ride's pickup and drop are from MY saved commute pins ──
// Straight-line ("as the crow flies") distances, worked out on the phone — no map service, no cost.
// Morning (to office) rides: pickup vs my home, drop vs my office; evening (to home) the other way.
// Returns null when either side lacks pins.
export function rideDistances(ride, commute) {
  if (!ride || !commute) return null
  const home = hasPin(commute.home_lat, commute.home_lng) ? { lat: commute.home_lat, lng: commute.home_lng } : null
  const office = hasPin(commute.office_lat, commute.office_lng) ? { lat: commute.office_lat, lng: commute.office_lng } : null
  const pick = hasPin(ride.pickup_lat, ride.pickup_lng) ? { lat: ride.pickup_lat, lng: ride.pickup_lng } : null
  const drop = hasPin(ride.drop_lat, ride.drop_lng) ? { lat: ride.drop_lat, lng: ride.drop_lng } : null
  if (!pick && !drop) return null
  const orient = (startName, start, endName, end) => ({
    pickupM: pick && start ? distanceM(pick, start) : null, pickupFrom: startName,
    dropM: drop && end ? distanceM(drop, end) : null, dropTo: endName,
  })
  const morning = orient('home', home, 'office', office), evening = orient('office', office, 'home', home)
  let d
  if (ride.ride_type === 'to_home') d = evening
  else if (ride.ride_type === 'to_office') d = morning
  else d = ((morning.pickupM ?? 1e9) + (morning.dropM ?? 1e9)) <= ((evening.pickupM ?? 1e9) + (evening.dropM ?? 1e9)) ? morning : evening
  return d.pickupM == null && d.dropM == null ? null : d
}
// Pickup this close to my start pin counts as "on my route" and is listed first.
export const NEAR_PICKUP_M = 3000
export const fmtDistance = (m) => (m < 1000 ? `${Math.max(50, Math.round(m / 50) * 50)} m` : `${(m / 1000).toFixed(m < 10000 ? 1 : 0)} km`)

export function DistanceLine({ dist, style }) {
  if (!dist) return null
  const parts = []
  if (dist.pickupM != null && dist.pickupM <= 25000) parts.push(`Pickup ~${fmtDistance(dist.pickupM)} from your ${dist.pickupFrom}`)
  if (dist.dropM != null && dist.dropM <= 25000) parts.push(`drop ~${fmtDistance(dist.dropM)} from your ${dist.dropTo}`)
  if (!parts.length) return null
  const near = dist.pickupM != null && dist.pickupM <= NEAR_PICKUP_M
  return (
    <div style={{ fontSize: 11.5, fontWeight: 600, color: near ? '#15803d' : '#64748b', marginTop: 2, marginBottom: 6, ...style }}>
      📍 {parts.join(' · ')}
    </div>
  )
}

// ── Saving while the database may be one step behind the app ──
const PIN_KEYS = ['pickup_lat', 'pickup_lng', 'drop_lat', 'drop_lng', 'home_lat', 'home_lng', 'office_lat', 'office_lng']
const NAME_KEYS = ['pickup_point', 'drop_point', 'home_point', 'office_point']
const strip = (keys) => (o) => { const r = { ...o }; keys.forEach(k => delete r[k]); return r }
export const withoutPins = strip(PIN_KEYS)
export const withoutPoints = strip([...PIN_KEYS, ...NAME_KEYS])
const errText = (e) => `${e?.message || ''} ${e?.details || ''}`
export const isMissingPointColumn = (err) => !!err && /(pickup|drop|home|office)_(point|lat|lng)/.test(errText(err))

// write(payload) must return a Supabase { data, error }. If the database has no pin columns yet
// (25 not run) it saves without pins; if it has no point columns at all (24 not run) it saves
// without points. Everything else about the ride is always saved.
export async function writeWithFallback(write, payload) {
  const map = (fn) => (Array.isArray(payload) ? payload.map(fn) : fn(payload))
  let res = await write(payload)
  if (res.error && /(pickup|drop|home|office)_(lat|lng)/.test(errText(res.error))) res = await write(map(withoutPins))
  if (res.error && /(pickup|drop|home|office)_point/.test(errText(res.error))) res = await write(map(withoutPoints))
  return res
}

// ── Form field: a name riders read + an exact pin on the map ──
export function PointField({ label, placeholder, value, onText, pin, onPin, otherPin, otherLabel, areaHint, city, dark = false, pickerTitle }) {
  const [open, setOpen] = useState(false)
  const [undo, setUndo] = useState(null)   // the owner's own text, replaced by the map's name for the spot
  const pinned = pin && hasPin(pin.lat, pin.lng)
  const clash = pinned && sameSpot(pin, otherPin)
  const inp = dark
    ? { width: '100%', padding: '12px 14px', background: '#222', border: '1.5px solid #333', borderRadius: 10, color: '#fff', fontSize: 14, boxSizing: 'border-box' }
    : { width: '100%', padding: '11px 14px', border: '1.5px solid #e2e8f0', borderRadius: 10, fontSize: 14, boxSizing: 'border-box', background: '#fff' }
  return (
    <div style={{ marginBottom: 12 }}>
      {label && <div style={{ fontSize: 12, fontWeight: 600, color: dark ? '#aaa' : '#334155', marginBottom: 4 }}>{label}</div>}
      <input style={inp} maxLength={POINT_MAX} placeholder={placeholder} value={value} onChange={e => { onText(e.target.value); setUndo(null) }} />
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 6, flexWrap: 'wrap' }}>
        <button type="button" onClick={() => setOpen(true)} style={{
          border: 'none', borderRadius: 9, padding: '8px 12px', fontSize: 12.5, fontWeight: 700, cursor: 'pointer',
          background: pinned ? (dark ? '#052e16' : '#dcfce7') : (dark ? '#0b1e3d' : '#eff6ff'),
          color: pinned ? (dark ? '#4ade80' : '#166534') : '#2563eb',
        }}>
          {pinned ? '✅ Exact spot pinned · Change' : '📍 Set exact spot on map'}
        </button>
        {pinned && (
          <>
            <a href={mapsUrl({ lat: pin.lat, lng: pin.lng })} target="_blank" rel="noopener noreferrer" style={{ fontSize: 12, color: '#2563eb', fontWeight: 600 }}>View</a>
            <button type="button" onClick={() => onPin(null)} style={{ background: 'none', border: 'none', fontSize: 12, color: dark ? '#888' : '#64748b', cursor: 'pointer', padding: 0 }}>Remove pin</button>
          </>
        )}
      </div>
      {undo != null && (
        <div style={{ fontSize: 11.5, color: dark ? '#9ca3af' : '#64748b', marginTop: 6 }}>
          Name filled from the map.{' '}
          <button type="button" onClick={() => { onText(undo); setUndo(null) }} style={{ background: 'none', border: 'none', padding: 0, color: '#2563eb', fontSize: 11.5, fontWeight: 600, cursor: 'pointer' }}>
            Keep my text: “{undo.length > 40 ? undo.slice(0, 40) + '…' : undo}”
          </button>
          <div style={{ marginTop: 2 }}>Tip: add a landmark, e.g. “…, near the metro gate 2”.</div>
        </div>
      )}
      {clash && (
        <div style={{ fontSize: 12, color: '#dc2626', fontWeight: 600, marginTop: 6 }}>
          ⚠️ This pin is at the same place as the {otherLabel || 'other point'}. Set the right spot for each.
        </div>
      )}
      {open && (
        <Suspense fallback={<div style={{ position: 'fixed', inset: 0, zIndex: 9000, background: '#fff', display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#64748b' }}>Loading map…</div>}>
          <MapPicker title={pickerTitle || label} initial={pinned ? pin : null} areaHint={value || areaHint} city={city}
            onClose={() => setOpen(false)}
            onConfirm={(c) => {
              onPin({ lat: c.lat, lng: c.lng })
              // Replace the typed name with the map's name for the pinned spot, and offer the old text back.
              if (c.label && c.label !== value) { if (value.trim()) setUndo(value); else setUndo(null); onText(c.label) }
              setOpen(false)
            }} />
        </Suspense>
      )}
    </div>
  )
}

// ── Showing the points on a ride ──
export default function PickupPoints({ ride, compact = false, dark = false, style }) {
  if (!ride) return null
  const pickupPin = hasPin(ride.pickup_lat, ride.pickup_lng), dropPin = hasPin(ride.drop_lat, ride.drop_lng)
  if (!ride.pickup_point && !ride.drop_point && !pickupPin && !dropPin) return null
  const city = ride.city || 'Hyderabad'

  if (compact) {
    const a = ride.pickup_point || (pickupPin ? 'Exact pickup pinned' : '—')
    const b = ride.drop_point || (dropPin ? 'exact drop pinned' : '')
    return (
      <div style={{ fontSize: 11, color: dark ? '#9ca3af' : '#64748b', marginTop: 4, lineHeight: 1.4, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', ...style }}>
        📌 {a}{b ? ` → ${b}` : ''}
      </div>
    )
  }

  const rows = [
    ['Pickup point', ride.pickup_point, ride.pickup_lat, ride.pickup_lng, pickupPin, '#3b82f6'],
    ['Drop point', ride.drop_point, ride.drop_lat, ride.drop_lng, dropPin, '#f59e0b'],
  ].filter(([, p, , , pinned]) => p || pinned)

  return (
    <div style={{ background: dark ? '#1a1a1a' : '#f8fafc', border: `1px solid ${dark ? '#2a2a2a' : '#e2e8f0'}`, borderRadius: 10, padding: '8px 12px', marginBottom: 10, ...style }}>
      {rows.map(([label, point, lat, lng, pinned, color], i) => (
        <div key={label} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '5px 0', borderTop: i ? `1px solid ${dark ? '#2a2a2a' : '#eef2f7'}` : 'none' }}>
          <span style={{ width: 8, height: 8, borderRadius: '50%', background: color, flexShrink: 0 }} />
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ fontSize: 10, fontWeight: 700, color: dark ? '#888' : '#94a3b8', textTransform: 'uppercase' }}>
              {label}{pinned && <span style={{ color: '#16a34a', marginLeft: 6, textTransform: 'none' }}>· exact pin</span>}
            </div>
            <div style={{ fontSize: 13, fontWeight: 600, color: dark ? '#eee' : '#0f172a', wordBreak: 'break-word' }}>{point || 'Pinned on map'}</div>
          </div>
          <a href={mapsUrl({ point, lat, lng, city })} target="_blank" rel="noopener noreferrer" onClick={e => e.stopPropagation()}
            style={{ flexShrink: 0, fontSize: 11, fontWeight: 700, color: '#2563eb', textDecoration: 'none', background: dark ? '#0b1e3d' : '#eff6ff', borderRadius: 8, padding: '5px 9px' }}>
            🗺️ Map
          </a>
        </div>
      ))}
    </div>
  )
}
