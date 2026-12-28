import { useEffect, useRef, useState } from 'react'
import { supabase } from '../lib/supabase'
import { useAuth } from '../lib/AuthContext'
import { sameSpot } from './PickupPoints'
import SpotField, { outsideCity } from './SpotField'

// One required page for people who set up their commute before pins existed: confirm the exact
// home and office spots. It opens on Home every time until it is done — there is no "Later".
//  - Car owners need both spots: their pins go on every ride they post.
//  - "Both" counts as an owner only while auto-post is on (many of them only book rides).
//  - Riders are asked while they have no pin at all.
// Never on top of the first-time tour, another popup, or a tap on the evening ride message.
// If saving fails (no connection, server down) a way out appears, so nobody is locked out of the app.
export default function PinPrompt({ commute, blocked, onSaved }) {
  const { user, profile } = useAuth()
  const [show, setShow] = useState(false)
  const [form, setForm] = useState(null)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [canLeave, setCanLeave] = useState(false)
  const done = useRef(false)
  const owner = profile?.role === 'driver' || (profile?.role === 'both' && commute?.auto_post === true)
  const city = profile?.city || 'Hyderabad'

  useEffect(() => {
    if (done.current || show || blocked || !user?.id || !profile || !commute) return
    if (commute.home_lat === undefined) return                    // database without pin columns
    const home = commute.home_lat != null, office = commute.office_lat != null
    if (owner ? (home && office) : (home || office)) return
    try {
      if (!localStorage.getItem(`ck_tour_${user.id}`)) return
      if (sessionStorage.getItem('ck_skip_prompts')) return
    } catch (_) { return }
    const t = setTimeout(() => {
      const place = (k) => ({
        area: commute[`${k}_label`] ? { custom: commute[`${k}_custom`], label: commute[`${k}_label`], area: commute[`${k}_area`], zone: commute[`${k}_zone`] } : null,
        pin: commute[`${k}_lat`] != null ? { lat: commute[`${k}_lat`], lng: commute[`${k}_lng`] } : null,
        point: commute[`${k}_point`] || '',
      })
      setForm({ home: place('home'), office: place('office') })
      setShow(true)
    }, 800)
    return () => clearTimeout(t)
  }, [blocked, show, user?.id, profile?.role, commute, owner])

  useEffect(() => {
    if (!show) return
    const prev = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => { document.body.style.overflow = prev }
  }, [show])

  if (!show || !form) return null

  const set = (k, f) => (v) => setForm(s => ({ ...s, [k]: { ...s[k], [f]: v } }))
  const { home, office } = form
  const ready = home.pin && office.pin && home.area?.label?.trim() && office.area?.label?.trim()

  async function save() {
    setError('')
    if (outsideCity(home.pin, city) || outsideCity(office.pin, city)) { setError(`One of the spots is outside ${city}. Move the pin.`); setCanLeave(true); return }
    if (sameSpot(home.pin, office.pin)) { setError('Home and office are at the same place. Set the right spot for each.'); return }
    if (home.area.area === office.area.area) { setError('Home and office are in the same area. Check both spots.'); setCanLeave(true); return }
    setSaving(true)
    const cols = (k, v) => ({
      [`${k}_area`]: v.area.area, [`${k}_label`]: v.area.label.trim(), [`${k}_zone`]: v.area.zone, [`${k}_custom`]: !!v.area.custom,
      [`${k}_point`]: v.point.trim() || null, [`${k}_lat`]: v.pin.lat, [`${k}_lng`]: v.pin.lng,
    })
    const row = { ...cols('home', home), ...cols('office', office), updated_at: new Date().toISOString() }
    // .select() so a save that changed nothing is noticed instead of looking like success.
    const { data, error: err } = await supabase.from('commute_schedules').update(row).eq('user_id', user.id).select('user_id')
    if (err || !data?.length) {
      setSaving(false); setCanLeave(true)
      setError('Could not save. Check your internet and try again.')
      return
    }
    try { await supabase.rpc('generate_my_commute_rides') } catch (_) {}   // same as saving the commute page
    setSaving(false)
    done.current = true
    setShow(false)
    onSaved?.(row)
  }

  return (
    <div role="dialog" aria-modal="true" aria-label="Confirm your exact spots" style={{ position: 'fixed', inset: 0, zIndex: 8900, background: '#111', overflowY: 'auto' }}>
      <div style={{ maxWidth: 480, margin: '0 auto', padding: 'calc(28px + env(safe-area-inset-top)) 20px calc(24px + env(safe-area-inset-bottom))', boxSizing: 'border-box' }}>
        <div style={{ fontWeight: 800, fontSize: 24, color: '#fff', lineHeight: 1.25 }}>
          {owner ? 'Show riders where to meet you' : 'See the rides closest to you'}
        </div>
        <div style={{ color: '#aaa', fontSize: 14, lineHeight: 1.6, margin: '8px 0 22px' }}>
          {owner
            ? 'Riders choose the car that stops nearest to them. Mark your two pickup spots once and we add them to every ride we post for you.'
            : 'Mark your home and office once. We show how far each pickup is from you and list the nearest rides first. Other users never see your spots.'}
        </div>

        <SpotField icon="🏠" label={owner ? 'Pickup spot near home' : 'Home'} city={city} allowList={false} showName={owner}
          area={home.area} onArea={set('home', 'area')} pin={home.pin} onPin={set('home', 'pin')} point={home.point} onPoint={set('home', 'point')}
          otherPin={office.pin} otherLabel="office" />
        <SpotField icon="🏢" label={owner ? 'Pickup spot near office' : 'Office'} city={city} allowList={false} showName={owner}
          area={office.area} onArea={set('office', 'area')} pin={office.pin} onPin={set('office', 'pin')} point={office.point} onPoint={set('office', 'point')}
          otherPin={home.pin} otherLabel="home" />

        {error && <div role="alert" style={{ color: '#f87171', fontSize: 13, fontWeight: 600, marginBottom: 12 }}>{error}</div>}
        <button onClick={save} disabled={!ready || saving} style={{ width: '100%', padding: 15, background: ready ? '#facc15' : '#3a3a3a', color: ready ? '#111' : '#999', border: 'none', borderRadius: 14, fontSize: 15, fontWeight: 800, cursor: ready ? 'pointer' : 'default' }}>
          {saving ? 'Saving…' : ready ? 'Save my spots' : 'Set both spots to continue'}
        </button>
        {canLeave && (
          <button onClick={() => { done.current = true; setShow(false) }} style={{ width: '100%', padding: 13, marginTop: 6, background: 'none', color: '#999', border: 'none', fontSize: 14, fontWeight: 700, cursor: 'pointer' }}>
            Continue for now
          </button>
        )}
      </div>
    </div>
  )
}
