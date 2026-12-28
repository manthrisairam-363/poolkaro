import { useEffect, useState } from 'react'
import { supabase } from '../lib/supabase'

// Opened from the "Stop these emails" link in the evening ride email. Works without login.
export default function StopEmails() {
  const [state, setState] = useState('working')
  useEffect(() => {
    const t = new URLSearchParams(window.location.search).get('t') || ''
    if (!/^[0-9a-f-]{36}$/i.test(t)) { setState('bad'); return }
    supabase.rpc('stop_ride_digest_email', { p_token: t })
      .then(({ data, error }) => setState(error ? 'error' : data ? 'done' : 'bad'))
  }, [])
  const text = {
    working: 'One moment…',
    done: "Done. We won't email you about rides on your route any more. You'll still see them in the app.",
    bad: 'This link is not valid. If you keep getting these emails, write to support@carpoolkaro.com and we will stop them.',
    error: "We couldn't update this right now. Please try the link again in a minute.",
  }[state]
  return (
    <div style={{ minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center', background: '#f5f6fa', padding: 24 }}>
      <div style={{ background: '#fff', borderRadius: 16, padding: 28, maxWidth: 380, textAlign: 'center', boxShadow: '0 2px 12px rgba(0,0,0,.06)' }}>
        <div style={{ fontSize: 40, marginBottom: 8 }}>{state === 'done' ? '✅' : '📧'}</div>
        <div style={{ fontWeight: 800, fontSize: 18, marginBottom: 8 }}>Ride emails</div>
        <div style={{ color: '#444', fontSize: 14, lineHeight: 1.5 }}>{text}</div>
        <a href="/" style={{ display: 'inline-block', marginTop: 18, color: '#111', fontWeight: 700 }}>Open CarpoolKaro</a>
      </div>
    </div>
  )
}
