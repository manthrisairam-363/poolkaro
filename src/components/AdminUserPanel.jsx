import { useState, useEffect } from 'react'
import { supabase } from '../lib/supabase'
import { platformText } from '../lib/platform'
import { eveningLooksAM, plus12 } from '../lib/commuteTime'
import { mapsUrl } from './PickupPoints'

// ── Shared by the admin screens ──
export const ROLE_META = {
  driver: { short: '🚗 Owner',      long: '🚗 Car owner',        color: '#facc15' },
  rider:  { short: '🙋 Rider',      long: '🙋 Co-rider',         color: '#60a5fa' },
  both:   { short: '🚗🙋 Both',     long: '🚗🙋 Owner & rider',  color: '#4ade80' },
}
export const fmtIST = (ts) => (ts ? new Date(ts).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' }) : '—')
export const fmtHHMM = (t) => { const [h, m] = String(t || '').split(':'); return h ? `${((+h % 12) || 12)}:${m} ${+h >= 12 ? 'PM' : 'AM'}` : '—' }
// wa.me needs the country code; phones are saved with or without it.
export const waLink = (phone, text = '') => {
  const d = String(phone || '').replace(/\D/g, '').replace(/^0+/, '')
  if (d.length < 10) return null
  return `https://wa.me/${d.length === 10 ? '91' + d : d}${text ? `?text=${encodeURIComponent(text)}` : ''}`
}

// Shifts "leave office" by 12 hours for one owner/rider, after asking. Returns true when it was changed.
export async function fixEveningTime(row, name) {
  if (!confirm(`Change ${name || 'this user'}'s "leave office" time from ${fmtHHMM(row.evening_time)} to ${fmtHHMM(plus12(row.evening_time))}?\n\nTheir upcoming auto-posted evening rides move too (never a ride somebody already booked), and they get a notification.`)) return false
  const { data, error } = await supabase.rpc('admin_fix_evening_time', { p_user_id: row.user_id })
  if (error || !data?.success) { alert(data?.message || 'Could not change it: ' + (error?.message || 'unknown error')); return false }
  supabase.rpc('log_admin_action', { p_action: 'fix_evening_time', p_target: row.user_id, p_details: data }).then(() => {}, () => {})
  alert(`✅ Changed to ${data.new}. ${data.rides_moved} upcoming ride${data.rides_moved === 1 ? '' : 's'} moved.${data.rides_with_bookings ? `\n\n${data.rides_with_bookings} ride(s) with bookings were left at ${data.old}. Call the owner about those.` : ''}`)
  return true
}

const QUICK_NOTES = ['🎁 New Year Bonus', '🎉 Festive Bonus', '🙏 Compensation for issue', '🚀 Early adopter reward', '🎯 Referral makeup bonus', '💝 Thank you gift']
const TXN_LABEL = {
  recharge: '➕ Wallet recharge', booking_fee: '➖ Booking fee (₹2)', posting_fee: '➖ Posting fee (₹2)',
  refund_cancel: '↩️ Cancellation refund', subscription: '⭐ Subscription', admin_credit: '🎁 Admin credit',
}

const Section = ({ title, children, border = '#222' }) => (
  <div style={{ background: '#1a1a1a', borderRadius: 14, padding: 14, marginBottom: 12, border: `1px solid ${border}` }}>
    <div style={{ fontSize: 11, fontWeight: 800, color: '#888', letterSpacing: 0.5, marginBottom: 10 }}>{title}</div>
    {children}
  </div>
)
const Line = ({ k, v, color = '#fff' }) => (
  <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, padding: '7px 0', borderTop: '1px solid #242424', fontSize: 13 }}>
    <span style={{ color: '#888', flexShrink: 0 }}>{k}</span>
    <span style={{ color, fontWeight: 600, textAlign: 'right', minWidth: 0, overflowWrap: 'anywhere' }}>{v}</span>
  </div>
)
const Stat = ({ n, label, color = '#fff' }) => (
  <div style={{ textAlign: 'center', background: '#111', borderRadius: 10, padding: '10px 4px' }}>
    <div style={{ fontSize: 19, fontWeight: 900, color }}>{n}</div>
    <div style={{ fontSize: 10, color: '#888', marginTop: 2 }}>{label}</div>
  </div>
)
const Badge = ({ bg, color = '#fff', children }) => <span style={{ background: bg, color, fontSize: 10, padding: '3px 8px', borderRadius: 10, fontWeight: 700 }}>{children}</span>

function Spot({ label, area, point, lat, lng, city }) {
  const pinned = lat != null && lng != null
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '9px 0', borderTop: '1px solid #242424' }}>
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ fontSize: 11, color: pinned ? '#4ade80' : '#f87171', fontWeight: 700 }}>{label} · {pinned ? '✓ exact spot set' : 'exact spot not set'}</div>
        <div style={{ fontSize: 13, color: '#ddd', marginTop: 2, overflowWrap: 'anywhere' }}>{point || area || '—'}</div>
      </div>
      {pinned && <a href={mapsUrl({ point, lat, lng, city })} target="_blank" rel="noreferrer" style={{ background: '#0c2a4d', color: '#93c5fd', borderRadius: 8, padding: '7px 12px', fontSize: 12, fontWeight: 700, textDecoration: 'none' }}>🗺️ Map</a>}
    </div>
  )
}

// Full-screen user page: ← Back (or the phone's Back) returns to the list.
export default function AdminUserPanel({ u, users, extra, balance, flags, onClose, onPhoto, onVerify, onBan, onDelete, onCredited, logAdmin }) {
  const [amount, setAmount] = useState('')
  const [note, setNote] = useState('')
  const [adding, setAdding] = useState(false)
  const [txns, setTxns] = useState(null)
  const [commute, setCommute] = useState(undefined)   // undefined = loading, null = none
  const [view, setView] = useState('main')            // 'main' | 'recharge' | 'transactions'

  const loadCommute = () => supabase.from('commute_schedules').select('*').eq('user_id', u.id).maybeSingle().then(({ data }) => setCommute(data || null))
  const loadTxns = () => supabase.from('wallet_transactions').select('*').eq('user_id', u.id).order('created_at', { ascending: false }).limit(100).then(({ data }) => setTxns(data || []))
  useEffect(() => { setView('main'); setCommute(undefined); setTxns(null); loadCommute(); loadTxns() }, [u.id])

  async function addCredit() {
    const rs = parseFloat(amount), paise = Math.round(rs * 100)
    if (isNaN(paise) || paise <= 0) return alert('Enter a valid amount')
    if (rs > 10000) return alert('₹10,000 is the max for a single credit. Split it if that is really intended.')
    if (!confirm(`Add ₹${rs.toFixed(0)} to ${u.full_name || u.email}'s wallet?\n\nNote: ${note}${rs >= 1000 ? '\n\n⚠️ That is a large amount. Double-check before confirming.' : ''}`)) return
    setAdding(true)
    const { error } = await supabase.rpc('admin_credit_wallet', { p_user_id: u.id, p_amount: paise, p_description: note })
    if (error) { setAdding(false); alert('Could not credit the wallet: ' + error.message); return }
    logAdmin('wallet_credit', u.id, { amount_rupees: rs, note })
    await supabase.from('notifications').insert({ user_id: u.id, title: '💰 Wallet Credited!', message: `₹${rs.toFixed(0)} added to your wallet. Note: ${note}`, type: 'booking', is_read: false })
    onCredited(u.id, paise)
    setAmount(''); setNote(''); setAdding(false); loadTxns()
    alert(`✅ ₹${rs.toFixed(0)} added to ${u.full_name}'s wallet!`)
  }

  const owner = u.role === 'driver' || u.role === 'both'
  const isPro = u.subscription_expires_at && new Date(u.subscription_expires_at) > new Date()
  const wa = waLink(u.phone)
  const x = extra
  const day = (ts) => new Date(ts).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })
  const contact = { flex: 1, textAlign: 'center', padding: '11px 0', borderRadius: 10, fontSize: 13, fontWeight: 700, textDecoration: 'none', background: '#1a1a1a', border: '1px solid #333', color: '#fff' }
  const action = { flex: 1, padding: 12, borderRadius: 10, border: 'none', cursor: 'pointer', fontWeight: 700, fontSize: 13 }
  const input = { width: '100%', padding: '10px 12px', borderRadius: 8, border: '1px solid #333', background: '#111', color: '#fff', fontSize: 13, boxSizing: 'border-box', marginBottom: 10 }

  return (
    <div role="dialog" aria-label="User details" style={{ position: 'fixed', inset: 0, background: '#0a0a0a', zIndex: 200, overflowY: 'auto', color: '#fff' }}>
      <div style={{ position: 'sticky', top: 0, zIndex: 2, background: '#111', borderBottom: '1px solid #222', padding: 'calc(12px + env(safe-area-inset-top)) 14px 12px' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, maxWidth: 480, margin: '0 auto' }}>
          <button onClick={() => (view === 'main' ? onClose() : setView('main'))} style={{ background: '#222', border: 'none', color: '#facc15', borderRadius: 10, padding: '9px 14px', fontSize: 14, fontWeight: 800, cursor: 'pointer' }}>← Back</button>
          <div style={{ fontWeight: 800, fontSize: 15, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {view === 'recharge' ? 'Add wallet credit' : view === 'transactions' ? 'Transactions' : (u.full_name || 'No name')}
          </div>
        </div>
      </div>

      <div style={{ padding: '16px 14px calc(30px + env(safe-area-inset-bottom))', maxWidth: 480, margin: '0 auto', boxSizing: 'border-box' }}>
        {view === 'main' && (<>
          <div style={{ display: 'flex', gap: 14, alignItems: 'center', marginBottom: 14 }}>
            {u.avatar_url
              ? <img src={u.avatar_url} alt="" onClick={() => onPhoto(u.avatar_url)} style={{ width: 68, height: 68, borderRadius: '50%', objectFit: 'cover', cursor: 'pointer', flexShrink: 0 }} />
              : <div style={{ width: 68, height: 68, borderRadius: '50%', background: '#222', color: '#facc15', display: 'flex', alignItems: 'center', justifyContent: 'center', fontWeight: 800, fontSize: 26, flexShrink: 0 }}>{u.full_name?.[0]?.toUpperCase() || '?'}</div>}
            <div style={{ minWidth: 0 }}>
              <div style={{ fontWeight: 800, fontSize: 18 }}>{u.full_name || 'No name'}</div>
              <div style={{ color: '#888', fontSize: 12, marginTop: 2, overflowWrap: 'anywhere' }}>{ROLE_META[u.role]?.long || 'No role set'} · {u.city || 'Hyderabad'}</div>
              <div style={{ display: 'flex', gap: 5, marginTop: 7, flexWrap: 'wrap' }}>
                {u.is_verified && <Badge bg="#1d4ed8">✓ Verified</Badge>}
                {u.work_email_verified && <Badge bg="#7c3aed">🏢 Work</Badge>}
                {isPro && <Badge bg="#facc15" color="#111">⭐ Pro</Badge>}
                {u.is_admin && <Badge bg="#facc15" color="#111">👑 Admin</Badge>}
                {flags?.length > 0 && <Badge bg="#7f1d1d" color="#fca5a5">⚠️ Flagged</Badge>}
                {u.banned && <Badge bg="#450a0a" color="#fecaca">🚫 Banned</Badge>}
              </div>
            </div>
          </div>

          <div style={{ display: 'flex', gap: 8, marginBottom: 12 }}>
            {u.phone && <a href={`tel:${u.phone}`} style={contact}>📞 Call</a>}
            {wa && <a href={wa} target="_blank" rel="noreferrer" style={{ ...contact, background: '#052e16', borderColor: '#166534', color: '#4ade80' }}>💬 WhatsApp</a>}
            {u.email && <a href={`mailto:${u.email}`} style={contact}>✉️ Email</a>}
          </div>

          {flags?.length > 0 && (
            <Section title="⚠️ FRAUD FLAGS" border="#7f1d1d">{flags.map(f => <div key={f} style={{ fontSize: 13, color: '#fca5a5', marginBottom: 3 }}>• {f}</div>)}</Section>
          )}

          <Section title="📊 ACTIVITY">
            {x ? (
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 8, marginBottom: 8 }}>
                {owner && <><Stat n={x.posted} label="rides posted" /><Stat n={x.with_riders} label="had riders" color="#4ade80" /><Stat n={x.done} label="completed" /></>}
                <Stat n={x.taken} label="rides taken" /><Stat n={x.upcoming} label="seats booked" color="#60a5fa" /><Stat n={x.pending} label="waiting" color={x.pending ? '#fbbf24' : '#fff'} />
              </div>
            ) : <div style={{ fontSize: 12, color: '#fbbf24', marginBottom: 8 }}>Ride counts need 27_admin_messages_popups.sql.</div>}
            <Line k="Last opened" v={u.last_seen_at ? fmtIST(u.last_seen_at) : 'never'} />
            <Line k="Joined" v={day(u.created_at)} />
            <Line k="Rating" v={Number(u.avg_rating || 0) ? `⭐ ${Number(u.avg_rating).toFixed(1)}` : 'none yet'} />
            {(u.cancellation_count || 0) > 0 && <Line k="Cancellations" v={u.cancellation_count} color="#f87171" />}
          </Section>

          <Section title="🗺️ COMMUTE AND EXACT SPOTS" border={commute === null ? '#7f1d1d' : '#222'}>
            {commute === undefined ? <div style={{ fontSize: 12, color: '#666' }}>Loading…</div>
              : commute === null ? <div style={{ fontSize: 13, color: '#f87171' }}>Commute not filled yet</div>
              : (<>
                <div style={{ fontSize: 15, fontWeight: 700 }}>{commute.home_label}{commute.home_custom ? ' ✏️' : ''} → {commute.office_label}{commute.office_custom ? ' ✏️' : ''}</div>
                {commute.city && commute.city !== (u.city || 'Hyderabad') && <div style={{ fontSize: 12, color: '#f87171', marginTop: 4 }}>This commute is in {commute.city}, but the profile says {u.city || 'Hyderabad'}. Fix it in Commutes.</div>}
                <div style={{ fontSize: 12, color: '#aaa', margin: '4px 0 8px', lineHeight: 1.6 }}>
                  🌅 {fmtHHMM(commute.morning_time)} · 🌆 {fmtHHMM(commute.evening_time)} · {(commute.working_days || []).map(d => ['', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'][d]).join(' ')}
                  {owner && <><br />💺 {commute.seats_offered ?? '—'} seats · ₹{commute.usual_fare ?? '—'} · auto-post {commute.auto_post ? 'ON' : 'off'}</>}
                </div>
                {eveningLooksAM(commute.morning_time, commute.evening_time) && (
                  <div style={{ background: '#2a1a05', border: '1px solid #92400e', borderRadius: 10, padding: 10, marginBottom: 8, fontSize: 12, color: '#fcd34d' }}>
                    Leaves office at {fmtHHMM(commute.evening_time)}? Probably {fmtHHMM(plus12(commute.evening_time))}.
                    <button onClick={async () => { if (await fixEveningTime(commute, u.full_name)) loadCommute() }} style={{ display: 'block', marginTop: 8, padding: '8px 12px', background: '#facc15', color: '#111', border: 'none', borderRadius: 8, fontSize: 12, fontWeight: 800, cursor: 'pointer' }}>Change to {fmtHHMM(plus12(commute.evening_time))}</button>
                  </div>
                )}
                <Spot label="🏠 Home" area={commute.home_label} point={commute.home_point} lat={commute.home_lat} lng={commute.home_lng} city={u.city} />
                <Spot label="🏢 Office" area={commute.office_label} point={commute.office_point} lat={commute.office_lat} lng={commute.office_lng} city={u.city} />
              </>)}
          </Section>

          <Section title="👤 ACCOUNT">
            <Line k="Phone" v={u.phone || '—'} />
            <Line k="Email" v={u.email || '—'} />
            {u.work_email && <Line k="Work email" v={u.work_email} color="#4ade80" />}
            <Line k="Notifications" v={!x ? '—' : x.push ? '🔔 On (gets push)' : '🔕 Off (gets email)'} color={x?.push ? '#4ade80' : '#fbbf24'} />
            <Line k="Device" v={platformText(u)} />
            {owner && <Line k="Vehicle" v={`${u.vehicle_model || '—'}${u.vehicle_number ? ' · ' + u.vehicle_number : ''}`} />}
            {owner && <Line k="UPI" v={u.upi_id || '—'} />}
            <Line k="Plan" v={isPro ? `⭐ Pro until ${day(u.subscription_expires_at)}` : 'Free'} />
            <Line k="Referral code" v={u.referral_code || '—'} />
            {u.referred_by && <Line k="Referred by" v={`${users.find(p => p.referral_code === u.referred_by)?.full_name || 'Unknown'} (${u.referred_by})`} color="#facc15" />}
            {u.emergency_contact_phone && <Line k="Emergency contact" v={`${u.emergency_contact_name || ''} · ${u.emergency_contact_phone}`} color="#fca5a5" />}
          </Section>

          <Section title="💰 WALLET">
            <div style={{ fontSize: 26, fontWeight: 900, color: '#4ade80', marginBottom: 10 }}>₹{Math.round((balance || 0) / 100)}</div>
            <div style={{ display: 'flex', gap: 8 }}>
              <button onClick={() => setView('recharge')} style={{ ...action, background: '#052e16', color: '#4ade80', border: '1px solid #166534' }}>Add credit</button>
              <button onClick={() => setView('transactions')} style={{ ...action, background: '#111', color: '#facc15', border: '1px solid #333' }}>Transactions{txns ? ` (${txns.length})` : ''}</button>
            </div>
          </Section>

          <div style={{ display: 'flex', gap: 8, marginBottom: 8 }}>
            <button onClick={() => onVerify(u.id, u.is_verified)} style={{ ...action, background: u.is_verified ? '#333' : '#1d4ed8', color: '#fff' }}>{u.is_verified ? '✕ Unverify' : '✓ Verify'}</button>
            {!u.is_admin && <button onClick={() => onBan(u, !u.banned)} style={{ ...action, background: u.banned ? '#166534' : '#78350f', color: u.banned ? '#bbf7d0' : '#fed7aa' }}>{u.banned ? '✓ Unban' : '🚫 Ban'}</button>}
          </div>
          {!u.is_admin && <button onClick={() => onDelete(u)} style={{ ...action, width: '100%', background: 'transparent', color: '#ef4444', border: '1px solid #7f1d1d', fontSize: 12 }}>🗑️ Delete permanently (irreversible)</button>}
        </>)}

        {view === 'recharge' && (
          <Section title={`BALANCE NOW ₹${Math.round((balance || 0) / 100)}`} border="#166534">
            <div style={{ display: 'flex', gap: 8, marginBottom: 10 }}>
              {[10, 20, 50, 100].map(a => <button key={a} onClick={() => setAmount(String(a))} style={{ flex: 1, padding: '9px 0', borderRadius: 8, border: amount === String(a) ? '2px solid #4ade80' : '1px solid #333', background: amount === String(a) ? '#052e16' : '#111', color: '#fff', fontSize: 13, cursor: 'pointer' }}>₹{a}</button>)}
            </div>
            <input value={amount} onChange={e => setAmount(e.target.value)} inputMode="decimal" placeholder="Or another amount in ₹" style={input} />
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 10 }}>
              {QUICK_NOTES.map(n => <button key={n} onClick={() => setNote(n)} style={{ padding: '6px 10px', borderRadius: 8, border: note === n ? '2px solid #4ade80' : '1px solid #333', background: note === n ? '#052e16' : '#111', color: '#aaa', fontSize: 11, cursor: 'pointer' }}>{n}</button>)}
            </div>
            <input value={note} onChange={e => setNote(e.target.value)} placeholder="Note the user will see" style={input} />
            <button onClick={addCredit} disabled={adding || !amount || !note} style={{ ...action, width: '100%', background: !amount || !note ? '#333' : '#16a34a', color: '#fff' }}>{adding ? 'Adding…' : `Add ₹${amount || '0'} to wallet`}</button>
          </Section>
        )}

        {view === 'transactions' && (txns === null ? <div style={{ color: '#666', fontSize: 13, padding: 20 }}>Loading…</div>
          : txns.length === 0 ? <div style={{ color: '#666', fontSize: 13, padding: 20, textAlign: 'center' }}>No transactions yet</div>
          : txns.map(t => (
            <div key={t.id} style={{ background: '#1a1a1a', border: '1px solid #222', borderRadius: 10, padding: '10px 12px', marginBottom: 6, display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
              <div style={{ minWidth: 0 }}>
                <div style={{ fontSize: 13, fontWeight: 600, color: '#ddd' }}>{TXN_LABEL[t.type] || t.type}</div>
                {t.description && <div style={{ fontSize: 11, color: '#888', overflowWrap: 'anywhere' }}>{t.description}</div>}
                <div style={{ fontSize: 11, color: '#666', marginTop: 1 }}>{fmtIST(t.created_at)}</div>
              </div>
              <div style={{ fontSize: 15, fontWeight: 800, color: t.amount > 0 ? '#4ade80' : '#f87171', flexShrink: 0 }}>{t.amount > 0 ? '+' : t.amount < 0 ? '−' : ''}₹{Math.abs(t.amount / 100).toFixed(0)}</div>
            </div>
          )))}
      </div>
    </div>
  )
}
