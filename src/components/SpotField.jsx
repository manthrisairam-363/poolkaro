// One question per place: "where exactly?" — answered with a pin on the map.
//
// The area (Uppal, HITEC City…) that ride matching uses is worked out from the pin, so nobody
// has to give the same place twice. It is always shown under the pin and can be corrected.
// If the map can't tell the area, or the person can't use the map, they pick it from the list.
//
//   <SpotField … />         one place (used by CommuteSetup and PinPrompt)
//   <AreaField … />         the area list on its own
//   outsideCity(pin, city)  true when a pin is clearly in another city
import { lazy, Suspense, useState } from 'react'
import { getZones, cityKeyFor, resolveArea, areaFromPlaces, CITY_CENTER } from '../lib/cities'
import { distanceM, sameSpot, mapsUrl, POINT_MAX } from './PickupPoints'

const MapPicker = lazy(() => import('./MapPicker'))   // Leaflet only loads when someone opens the map

export const slug = s => (s || '').toLowerCase().trim().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')

const CITY_RADIUS_M = 90000
export const outsideCity = (pin, city) => {
  const c = CITY_CENTER[city] || CITY_CENTER.Hyderabad
  return !!pin && distanceM(pin, { lat: c[0], lng: c[1] }) > CITY_RADIUS_M
}

const toArea = (a) => ({ custom: false, label: a.name, area: slug(a.name), zone: a.zone })

const input = { width: '100%', padding: '12px 14px', background: '#222', border: '1.5px solid #333', borderRadius: 10, color: '#fff', fontSize: 14, boxSizing: 'border-box' }
const link = { background: 'none', border: 'none', padding: '6px 0', color: '#60a5fa', fontSize: 12.5, fontWeight: 700, cursor: 'pointer', textAlign: 'left' }

export function AreaField({ label, value, onChange, city }) {
  const zones = getZones(cityKeyFor(city))
  const isOther = value?.custom
  // If what they type IS a known area (ignoring case/spaces/punctuation), offer it so it gets a
  // zone and matches rides — people type "ghatkesar" rather than scroll 80 options.
  const typed = isOther ? (value?.label || '').trim() : ''
  const hit = typed.length >= 3 ? resolveArea(city, typed, { exactOnly: true }) : null
  const known = hit && hit.city === cityKeyFor(city) ? hit : null
  return (
    <div>
      <select
        aria-label={label}
        value={isOther ? '__other__' : (value?.label || '')}
        onChange={e => {
          const v = e.target.value
          if (v === '__other__') { onChange({ custom: true, label: '', area: '', zone: null }); return }
          if (!v) { onChange(null); return }
          const zone = Object.keys(zones).find(z => zones[z].includes(v)) || null
          onChange({ custom: false, label: v, area: slug(v), zone })
        }}
        style={input}
      >
        <option value="">Select area…</option>
        {Object.keys(zones).map(z => (
          <optgroup key={z} label={z}>
            {zones[z].map(a => <option key={a} value={a}>{a}</option>)}
          </optgroup>
        ))}
        <option value="__other__">✏️ Other — type my own</option>
      </select>
      {isOther && (
        <>
          <input
            aria-label={`${label} — type it`}
            placeholder="Type your area / locality"
            value={value?.label || ''}
            onChange={e => onChange({ custom: true, label: e.target.value, area: slug(e.target.value), zone: null })}
            style={{ ...input, marginTop: 8, border: `1.5px solid ${known ? '#4ade80' : '#facc15'}` }}
          />
          {known && (
            <button type="button" onClick={() => onChange(toArea(known))}
              style={{ marginTop: 6, background: 'rgba(74,222,128,0.12)', border: '1px solid #4ade80', color: '#4ade80', borderRadius: 8, padding: '6px 10px', fontSize: 12, fontWeight: 700, cursor: 'pointer' }}>
              ✓ Use "{known.name}" ({known.zone})
            </button>
          )}
        </>
      )}
    </div>
  )
}

export default function SpotField({
  icon, label, pickerTitle, city,
  area, onArea, pin, onPin, point, onPoint,
  otherPin, otherLabel,
  showName = false,      // owners: riders read this name on every ride, so let them add a landmark
  allowList = true,      // offer "choose from a list" to someone who can't use the map
}) {
  const [open, setOpen] = useState(false)
  const [editArea, setEditArea] = useState(false)
  const [unknown, setUnknown] = useState(false)   // the map could not tell us the area
  const pinned = pin?.lat != null && pin?.lng != null
  const far = pinned && outsideCity(pin, city)
  const clash = pinned && sameSpot(pin, otherPin)
  const hasArea = !!area?.label?.trim()

  function confirmed(c) {
    const found = areaFromPlaces(city, c.places)
    // First pin of someone who already chose their area: keep their choice when the pin is on the
    // same side of the city ("GAR Kokapet" must not become "Kokapet"). Otherwise the area follows the pin.
    const keep = !pinned && hasArea && (!found || area.zone === found.zone)
    if (!keep) {
      onArea(found ? toArea(found) : null)
      setEditArea(false)
    }
    setUnknown(!found && !keep)
    onPin({ lat: c.lat, lng: c.lng })
    // Moving a pin replaces the old name. A first pin keeps a landmark the person typed earlier.
    if (pinned || !point?.trim()) onPoint(c.label || '')
    setOpen(false)
  }

  return (
    <div style={{ marginBottom: 16 }}>
      <div style={{ fontSize: 13, fontWeight: 700, color: '#ddd', marginBottom: 6 }}>{icon} {label}</div>

      <button type="button" onClick={() => setOpen(true)} aria-label={`${label}: ${pinned ? 'change the spot' : 'set on the map'}`} style={{
        width: '100%', display: 'flex', alignItems: 'center', gap: 10, textAlign: 'left', cursor: 'pointer', boxSizing: 'border-box',
        padding: '13px 14px', borderRadius: 12, fontFamily: 'inherit',
        background: pinned ? '#0f2417' : '#222', border: `1.5px solid ${pinned ? '#22c55e' : '#facc15'}`,
      }}>
        <span style={{ fontSize: 20 }}>{pinned ? '✅' : '📍'}</span>
        <span style={{ flex: 1, minWidth: 0 }}>
          <span style={{ display: 'block', fontSize: 14, fontWeight: 700, color: '#fff', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {pinned ? (point?.trim() || 'Spot set on the map') : 'Set on the map'}
          </span>
          {!pinned && hasArea && <span style={{ display: 'block', fontSize: 12, color: '#999', marginTop: 2 }}>{area.label}: now mark the exact spot</span>}
        </span>
        <span style={{ fontSize: 12.5, fontWeight: 700, color: pinned ? '#4ade80' : '#facc15' }}>{pinned ? 'Change' : 'Open'}</span>
      </button>

      {pinned && hasArea && !editArea && !unknown && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, fontSize: 12.5, color: '#aaa', marginTop: 4, flexWrap: 'wrap' }}>
          <span>Area: <b style={{ color: '#fff' }}>{area.label}</b></span>
          <button type="button" onClick={() => setEditArea(true)} style={link}>Wrong area?</button>
          <a href={mapsUrl(pin)} target="_blank" rel="noopener noreferrer" style={{ ...link, textDecoration: 'none' }}>View</a>
        </div>
      )}
      {!pinned && allowList && !editArea && (
        <button type="button" onClick={() => setEditArea(true)} style={{ ...link, color: '#888', fontWeight: 600 }}>
          Can't find it on the map? Choose the area from a list
        </button>
      )}
      {(editArea || unknown) && (
        <div style={{ marginTop: 8 }}>
          {unknown && <div style={{ fontSize: 12.5, color: '#fde68a', marginBottom: 6, lineHeight: 1.5 }}>The spot is saved, but the map doesn't know its area. Choose the nearest one so we can match rides.</div>}
          <AreaField label={`${label} area`} value={area} onChange={onArea} city={city} />
        </div>
      )}

      {pinned && showName && (
        <div style={{ marginTop: 8 }}>
          <input aria-label={`${label}: name riders see`} style={input} maxLength={POINT_MAX} placeholder="Landmark, e.g. metro station, gate 2"
            value={point} onChange={e => onPoint(e.target.value)} />
          <div style={{ fontSize: 11.5, color: '#888', marginTop: 4 }}>Riders see this name. Add a landmark they can find.</div>
        </div>
      )}

      {far && <div style={{ fontSize: 12.5, color: '#f87171', fontWeight: 600, marginTop: 6 }}>⚠️ This spot is outside {city || 'Hyderabad'}. Move the pin, or change your city in Profile first.</div>}
      {clash && <div style={{ fontSize: 12.5, color: '#f87171', fontWeight: 600, marginTop: 6 }}>⚠️ This is the same place as your {otherLabel}. Set the right spot for each.</div>}

      {open && (
        <Suspense fallback={<div style={{ position: 'fixed', inset: 0, zIndex: 9000, background: '#fff', display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#64748b' }}>Loading map…</div>}>
          <MapPicker title={pickerTitle || label} initial={pinned ? pin : null} areaHint={hasArea ? area.label : ''} city={city || 'Hyderabad'}
            onClose={() => setOpen(false)} onConfirm={confirmed} />
        </Suspense>
      )}
    </div>
  )
}
