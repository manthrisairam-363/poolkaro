import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useAuth } from '../lib/AuthContext'

// Asks people who have a commute but no exact spots on the map to add them.
//  - Car owners: every time the app is opened, until both spots are set ("Later" closes it).
//    Their pins go on every ride they post, so every rider benefits.
//  - "Both" counts as an owner only while auto-post is on. Many of them only book rides, and got the owner wording.
//  - Riders: once. It only improves their own list, and a forced step would lose new riders.
// Never on top of the first-time tour, another popup, or a tap on the evening ride message.
export default function PinPrompt({ commute, blocked }) {
  const { user, profile } = useAuth()
  const navigate = useNavigate()
  const [show, setShow] = useState(false)
  const owner = profile?.role === 'driver' || (profile?.role === 'both' && commute?.auto_post === true)

  useEffect(() => {
    if (blocked || !user?.id || !profile || !commute) return
    if (commute.home_lat === undefined) return                    // database without pin columns
    const home = commute.home_lat != null, office = commute.office_lat != null
    if (owner ? (home && office) : (home || office)) return
    try {
      if (!localStorage.getItem(`ck_tour_${user.id}`)) return
      if (sessionStorage.getItem('ck_skip_prompts')) return
      const key = `ck_pin_prompt_${user.id}`
      if ((owner ? sessionStorage : localStorage).getItem(key)) return
      const t = setTimeout(() => {
        try { (owner ? sessionStorage : localStorage).setItem(key, '1') } catch (_) {}
        setShow(true)
      }, 1200)
      return () => clearTimeout(t)
    } catch (_) {}
  }, [blocked, user?.id, profile?.role, commute])

  if (!show) return null
  return (
    <div onClick={() => setShow(false)} style={{ position: 'fixed', inset: 0, zIndex: 8900, background: 'rgba(0,0,0,0.6)', display: 'flex', alignItems: 'flex-end', justifyContent: 'center' }}>
      <div role="dialog" aria-label="Set your exact spots" onClick={e => e.stopPropagation()} style={{ background: '#fff', borderRadius: '22px 22px 0 0', padding: '24px 20px calc(20px + env(safe-area-inset-bottom))', width: '100%', maxWidth: 480, boxSizing: 'border-box' }}>
        <div style={{ fontSize: 38, textAlign: 'center' }}>📍</div>
        <div style={{ fontWeight: 900, fontSize: 19, textAlign: 'center', color: '#111', marginTop: 6 }}>
          {owner ? 'Where exactly do you pick up?' : 'See the rides closest to you'}
        </div>
        <div style={{ color: '#555', fontSize: 14, lineHeight: 1.5, textAlign: 'center', margin: '8px 0 18px' }}>
          {owner
            ? 'Set your pickup spot near home and near office on the map. Riders see how far it is from them, and it is added to every ride we post for you.'
            : 'Mark your home and office on the map. We show how far each pickup is from you and list the nearest rides first. Other users never see your spots.'}
        </div>
        <button onClick={() => { setShow(false); navigate('/commute?pins=1') }} style={{ width: '100%', padding: 15, background: '#facc15', color: '#111', border: 'none', borderRadius: 14, fontSize: 15, fontWeight: 900, cursor: 'pointer' }}>
          Set it on the map
        </button>
        <button onClick={() => setShow(false)} style={{ width: '100%', padding: 13, marginTop: 6, background: 'none', color: '#777', border: 'none', fontSize: 14, fontWeight: 700, cursor: 'pointer' }}>
          {owner ? 'Later' : 'Skip'}
        </button>
      </div>
    </div>
  )
}
