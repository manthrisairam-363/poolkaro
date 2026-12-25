import { useEffect, useState } from 'react'
import { supabase } from '../lib/supabase'
import { useBackClose } from '../lib/useBackClose'
import { fmtIST, fmtHHMM } from './AdminUserPanel'

const dLabel = (ymd) => new Date(ymd + 'T00:00:00Z').toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' })
const Card = ({ children, border = '#222' }) => <div style={{ background: '#1a1a1a', borderRadius: 14, padding: 14, marginBottom: 12, border: `1px solid ${border}` }}>{children}</div>
const Title = ({ children }) => <div style={{ fontSize: 14, fontWeight: 800, color: '#facc15', marginBottom: 8 }}>{children}</div>
const btn = { padding: '10px 14px', borderRadius: 10, border: '1px solid #333', background: '#111', color: '#fff', fontSize: 12, fontWeight: 700, cursor: 'pointer' }

// Admin → Daily Ride Message: what goes out at 8 pm, whether emails were accepted, and what riders did next.
export default function AdminDailyMessage({ onOpenUser }) {
  const [d, setD] = useState(null)
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState('')
  const [showNext, setShowNext] = useState(false)
  const [day, setDay] = useState(null)        // { for_date, people|null }
  useBackClose(!!day, () => setDay(null))

  async function load() {
    const { data, error } = await supabase.rpc('admin_ride_digest')
    if (error) { setErr(error.message); return }
    setErr(''); setD(data)
  }
  useEffect(() => { load() }, [])

  async function openDay(for_date) {
    setDay({ for_date, people: null })
    const { data, error } = await supabase.rpc('admin_ride_digest_day', { p_date: for_date })
    setDay(cur => (cur?.for_date === for_date ? { for_date, people: data || [], error: error?.message } : cur))
  }
  async function pause() {
    const to = !d.paused
    if (!confirm(to ? 'Pause the daily message?\n\nNobody gets it until you turn it on again.' : 'Turn the daily message on again?')) return
    setBusy('pause')
    const { error } = await supabase.rpc('admin_pause_ride_digest', { p_paused: to })
    if (error) alert('Could not change it: ' + error.message)
    await load(); setBusy('')
  }
  async function test() {
    setBusy('test')
    const { data, error } = await supabase.rpc('admin_test_ride_digest_email')
    if (error) { setBusy(''); alert('Could not send the test: ' + error.message); return }
    // The email function writes its result back within a few seconds.
    for (let i = 0; i < 4; i++) {
      await new Promise(r => setTimeout(r, 2500))
      const { data: now } = await supabase.rpc('admin_ride_digest')
      if (now) { setD(now); if (now.runs?.[0]?.status !== 'waiting') break }
    }
    setBusy('')
    alert(`Test sent to ${data}. The result is under "Email delivery".`)
  }

  if (err) return <Card border="#92400e"><div style={{ color: '#fbbf24', fontSize: 13, lineHeight: 1.6 }}>Could not load this screen. Run <b>27_admin_messages_popups.sql</b> once in the Supabase SQL Editor, then reopen.<div style={{ color: '#a16207', fontSize: 11, marginTop: 6 }}>{err}</div></div></Card>
  if (!d) return <div style={{ color: '#888', padding: 40, textAlign: 'center' }}>Loading…</div>

  if (day) {
    const ppl = day.people
    return (
      <div>
        <button onClick={() => setDay(null)} style={{ ...btn, color: '#facc15', marginBottom: 12 }}>← Back</button>
        <Title>Message for {dLabel(day.for_date)}{ppl ? ` · ${ppl.length} people` : ''}</Title>
        {day.error && <div style={{ color: '#fca5a5', fontSize: 12 }}>{day.error}</div>}
        {!ppl ? <div style={{ color: '#888', padding: 20 }}>Loading…</div> : ppl.map(p => (
          <div key={p.user_id} onClick={() => onOpenUser(p.user_id)} style={{ background: '#1a1a1a', borderRadius: 10, padding: '10px 12px', marginBottom: 6, cursor: 'pointer' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
              <b style={{ fontSize: 13 }}>{p.full_name || 'No name'}</b>
              <span style={{ fontSize: 12, color: '#888', whiteSpace: 'nowrap' }}>{[p.pushed && '🔔 push', p.emailed && '✉️ email'].filter(Boolean).join(' + ') || '📥 in app only'}</span>
            </div>
            <div style={{ fontSize: 12, color: '#888', marginTop: 3 }}>{p.city || '—'} · sent {fmtIST(p.sent_at)}</div>
            <div style={{ fontSize: 12, marginTop: 3, color: p.requested_at ? '#4ade80' : p.opened_at ? '#60a5fa' : '#666' }}>
              {p.requested_at ? `✅ Asked for a seat ${fmtIST(p.requested_at)}` : p.opened_at ? `👁 Opened the app, last ${fmtIST(p.opened_at)}` : 'Has not opened the app since'}
            </div>
          </div>
        ))}
      </div>
    )
  }

  const send = (d.next || []).filter(p => !p.skip_reason), skip = (d.next || []).filter(p => p.skip_reason)
  const push = send.filter(p => p.has_push).length, mail = send.filter(p => p.send_email).length
  const on = d.scheduled && !d.paused
  const cities = Object.entries(send.reduce((m, p) => { const c = p.city || 'Hyderabad'; m[c] = (m[c] || 0) + 1; return m }, {})).sort((a, b) => b[1] - a[1])
  return (
    <div>
      <Card border={on ? '#166534' : '#92400e'}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
          <div>
            <div style={{ fontSize: 15, fontWeight: 800, color: on ? '#4ade80' : '#fbbf24' }}>{on ? '● On, every day at 8:00 PM' : d.paused ? '⏸ Paused' : 'Not scheduled'}</div>
            <div style={{ fontSize: 12, color: '#888', marginTop: 4, lineHeight: 1.5 }}>{d.scheduled ? 'Riders in every city with a matching ride and no booking for the next day. Car owners do not get it.' : 'Run the last part of 26_ride_digest.sql to schedule it.'}</div>
          </div>
          {d.scheduled && <button onClick={pause} disabled={!!busy} style={btn}>{d.paused ? 'Turn on' : 'Pause'}</button>}
        </div>
      </Card>

      <Card>
        <Title>Next message · {dLabel(d.next_send)}, 8 PM</Title>
        <div style={{ fontSize: 13, color: '#ddd', lineHeight: 1.7 }}>
          For rides on {dLabel(d.next_for)}: <b>{send.length}</b> {send.length === 1 ? 'person' : 'people'} · 🔔 {push} by push · ✉️ {mail} by email
          {cities.length > 0 && <div style={{ color: '#888', fontSize: 12 }}>{cities.map(([c, n]) => `${c} ${n}`).join(' · ')}</div>}
        </div>
        {(d.next || []).length > 0 && <button onClick={() => setShowNext(s => !s)} style={{ ...btn, marginTop: 10 }}>{showNext ? 'Hide list' : `See who gets it`}</button>}
        {showNext && [...send, ...skip].map(p => {
          const b = p.rides?.[0]
          return (
            <div key={p.user_id} onClick={() => onOpenUser(p.user_id)} style={{ borderTop: '1px solid #262626', padding: '9px 0', marginTop: 4, cursor: 'pointer', opacity: p.skip_reason ? 0.5 : 1 }}>
              <div style={{ fontSize: 13, fontWeight: 700 }}>{p.full_name || 'No name'} <span style={{ color: '#888', fontWeight: 400 }}>{p.has_push ? '🔔' : p.send_email ? '✉️' : '📥'} · {p.near_count} from own area, {p.ride_count} going that way</span></div>
              {b && <div style={{ fontSize: 12, color: '#aaa', marginTop: 2 }}>Best: {fmtHHMM(b.time)} {b.from} → {b.to}{b.owner ? ` (${b.owner})` : ''}</div>}
              {p.skip_reason && <div style={{ fontSize: 12, color: '#fbbf24', marginTop: 2 }}>Not sent: {p.skip_reason}</div>}
            </div>
          )
        })}
      </Card>

      <Card>
        <Title>Results</Title>
        {d.days.length === 0 ? <div style={{ fontSize: 13, color: '#888' }}>Nothing sent yet. After the first message you will see here how many people opened the app and asked for a seat.</div> : (<>
          <div style={{ display: 'grid', gridTemplateColumns: '1.5fr 1fr 1fr 1fr', gap: 4, fontSize: 11, color: '#888', paddingBottom: 6 }}><span>Rides on</span><span style={{ textAlign: 'right' }}>Sent</span><span style={{ textAlign: 'right' }}>Opened</span><span style={{ textAlign: 'right' }}>Asked</span></div>
          {d.days.map(x => (
            <div key={x.for_date} role="button" onClick={() => openDay(x.for_date)} style={{ display: 'grid', gridTemplateColumns: '1.5fr 1fr 1fr 1fr', gap: 4, fontSize: 13, padding: '9px 0', borderTop: '1px solid #262626', cursor: 'pointer' }}>
              <b>{dLabel(x.for_date)} ›</b><span style={{ textAlign: 'right' }}>{x.messaged}</span><span style={{ textAlign: 'right', color: '#60a5fa' }}>{x.opened}</span><span style={{ textAlign: 'right', color: x.requested ? '#4ade80' : '#888', fontWeight: 800 }}>{x.requested}</span>
            </div>
          ))}
          <div style={{ fontSize: 11, color: '#777', marginTop: 8, lineHeight: 1.5 }}>Tap a day for names. Opened = used the app any time after the message. Asked = requested a seat within 36 hours.</div>
        </>)}
      </Card>

      <Card>
        <Title>Email delivery</Title>
        {d.runs.length === 0 && <div style={{ fontSize: 13, color: '#888' }}>No emails sent yet. Send yourself a test before the first 8 PM message.</div>}
        {d.runs.map(r => (
          <div key={r.id} style={{ borderTop: '1px solid #262626', padding: '8px 0', fontSize: 12 }}>
            <span style={{ color: r.status === 'sent' ? '#4ade80' : r.status === 'failed' ? '#f87171' : '#fbbf24', fontWeight: 700 }}>{r.status === 'sent' ? '✅ Accepted' : r.status === 'failed' ? '❌ Failed' : '⏳ No answer yet'}</span>
            <span style={{ color: '#aaa' }}> · {r.kind === 'test' ? 'test' : `${r.emails} email${r.emails === 1 ? '' : 's'}`} · {fmtIST(r.created_at)}</span>
            {r.detail && <div style={{ color: r.status === 'failed' ? '#fca5a5' : '#777', marginTop: 2, overflowWrap: 'anywhere' }}>{r.detail}</div>}
            {r.status === 'waiting' && Date.now() - new Date(r.created_at) > 60000 && <div style={{ color: '#fcd34d', marginTop: 2 }}>The ride-digest-email function did not answer. Check that the latest version is deployed.</div>}
          </div>
        ))}
        <button onClick={test} disabled={!!busy} style={{ ...btn, marginTop: 10, background: '#facc15', color: '#111', border: 'none' }}>{busy === 'test' ? 'Sending…' : '✉️ Send me a test email'}</button>
        {d.email_off > 0 && <div style={{ fontSize: 12, color: '#888', marginTop: 8 }}>{d.email_off} {d.email_off === 1 ? 'person' : 'people'} stopped these emails.</div>}
      </Card>
    </div>
  )
}
