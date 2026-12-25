// Exact pickup / drop points of a ride (24_pickup_points.sql). A ride used to say only
// "Gachibowli → Uppal" — two huge areas — so riders could not tell where to stand.
//
//   <PickupPoints ride={ride} />            full: two rows, each with a "Map" link
//   <PickupPoints ride={ride} compact />    one small text line, no links (inside tappable cards)
//   pointsText(ride)                        lines for WhatsApp share messages

export const POINT_MAX = 80

// Google Maps search for the point, narrowed by the area and city. Opening a map link is free —
// no API key, nothing is sent to Google until the user taps it.
export function mapsUrl(point, area, city) {
  const q = [point, area, city].filter(Boolean).join(', ')
  return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(q)}`
}

export function pointsText(r) {
  if (!r) return ''
  return (r.pickup_point ? `📌 Pickup point: ${r.pickup_point}\n` : '') + (r.drop_point ? `📌 Drop point: ${r.drop_point}\n` : '')
}

// Strip the two point fields from an object (used when the database does not have them yet).
export function withoutPoints(obj) {
  const { pickup_point, drop_point, home_point, office_point, ...rest } = obj
  return rest
}
// True when Supabase refused a write because a point column does not exist yet.
export const isMissingPointColumn = (err) =>
  !!err && /pickup_point|drop_point|home_point|office_point/.test(`${err.message || ''} ${err.details || ''}`)

export default function PickupPoints({ ride, compact = false, dark = false, style }) {
  if (!ride || (!ride.pickup_point && !ride.drop_point)) return null
  const city = ride.city || 'Hyderabad'

  if (compact) {
    return (
      <div style={{ fontSize: 11, color: dark ? '#9ca3af' : '#64748b', marginTop: 4, lineHeight: 1.4, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', ...style }}>
        📌 {ride.pickup_point || '—'}{ride.drop_point ? ` → ${ride.drop_point}` : ''}
      </div>
    )
  }

  const rows = [
    ['Pickup point', ride.pickup_point, ride.from_location, '#3b82f6'],
    ['Drop point', ride.drop_point, ride.to_location, '#f59e0b'],
  ].filter(([, p]) => p)

  return (
    <div style={{ background: dark ? '#1a1a1a' : '#f8fafc', border: `1px solid ${dark ? '#2a2a2a' : '#e2e8f0'}`, borderRadius: 10, padding: '8px 12px', marginBottom: 10, ...style }}>
      {rows.map(([label, point, area, color], i) => (
        <div key={label} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '5px 0', borderTop: i ? `1px solid ${dark ? '#2a2a2a' : '#eef2f7'}` : 'none' }}>
          <span style={{ width: 8, height: 8, borderRadius: '50%', background: color, flexShrink: 0 }} />
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ fontSize: 10, fontWeight: 700, color: dark ? '#888' : '#94a3b8', textTransform: 'uppercase' }}>{label}</div>
            <div style={{ fontSize: 13, fontWeight: 600, color: dark ? '#eee' : '#0f172a', wordBreak: 'break-word' }}>{point}</div>
          </div>
          <a href={mapsUrl(point, area, city)} target="_blank" rel="noopener noreferrer" onClick={e => e.stopPropagation()}
            style={{ flexShrink: 0, fontSize: 11, fontWeight: 700, color: '#2563eb', textDecoration: 'none', background: dark ? '#0b1e3d' : '#eff6ff', borderRadius: 8, padding: '5px 9px' }}>
            🗺️ Map
          </a>
        </div>
      ))}
    </div>
  )
}
