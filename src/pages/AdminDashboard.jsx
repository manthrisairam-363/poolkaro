import { useState, useEffect } from 'react'
import { useNavigate } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import { platformText } from '../lib/platform'
import { useAuth } from '../lib/AuthContext'
import { CITY_NAMES } from '../lib/cities'
import { formatTime, formatDate } from '../lib/utils'
import PickupPoints, { pointsText } from '../components/PickupPoints'

// How a profile's role is shown across the dashboard
const ROLE_META = {
  driver: { short: '🚗 Owner',      long: '🚗 Car owner',        color: '#facc15' },
  rider:  { short: '🙋 Rider',      long: '🙋 Co-rider',         color: '#60a5fa' },
  both:   { short: '🚗🙋 Both',     long: '🚗🙋 Owner & rider',  color: '#4ade80' },
}
const fmtIST = (ts) => (ts ? new Date(ts).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' }) : '—')
const fmtHHMM = (t) => { const [h, m] = String(t || '').split(':'); return h ? `${((+h % 12) || 12)}:${m} ${+h >= 12 ? 'PM' : 'AM'}` : '—' }

// ── India time + money helpers (the whole dashboard speaks IST and paise) ──
const IST_MS = 5.5 * 3600000
// Today's date in IST, and the clock as HH:MM in IST.
const istToday = () => new Date(Date.now() + IST_MS).toISOString().slice(0, 10)
const istClock = () => new Date(Date.now() + IST_MS).toISOString().slice(11, 16)
// The IST calendar day of a database timestamp. Timestamps come back in UTC, so a booking made at
// 00:30 IST has the PREVIOUS date in UTC — comparing it to today's IST date made "today" counters
// read 0 between midnight and 5:30 am.
const istDay = (ts) => (ts ? new Date(new Date(ts).getTime() + IST_MS).toISOString().slice(0, 10) : '')
// A ride that has not left yet. One definition for the Overview tile, the city card and the Rides tab.
const isUpcomingRide = (r, todayIST, nowTime) =>
  ['active', 'full'].includes(r.status) && !r.from_location?.startsWith('TEST_') &&
  (r.ride_date > todayIST || (r.ride_date === todayIST && (r.ride_time || '') >= nowTime))
const rupees = (paise) => (Number(paise) || 0) / 100
const money = (n) => (Math.round((Number(n) || 0) * 100) / 100).toLocaleString('en-IN')
const dayLabel = (ymd) => new Date(ymd + 'T00:00:00Z').toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: 'UTC' })
// Booking status pill: only 'confirmed' used to be green and EVERYTHING else red, so completed
// rides (once they auto-complete) and pending requests looked like failures.
const BOOKING_BADGE = {
  confirmed: { bg: '#052e16', color: '#22c55e' },
  completed: { bg: '#0c2a4d', color: '#60a5fa' },
  pending:   { bg: '#3b2a05', color: '#fbbf24' },
  expired:   { bg: '#262626', color: '#9ca3af' },
  declined:  { bg: '#3b1212', color: '#f87171' },
  cancelled: { bg: '#3b1212', color: '#f87171' },
}
const bookingBadge = (s) => BOOKING_BADGE[s] || { bg: '#262626', color: '#9ca3af' }

// Real-revenue bars (wallet recharges in yellow, Pro in purple). `days` = [{date,label,recharge,pro}] in rupees.
// One-line summary of the health check for the Overview card and the Apps tile.
function healthSummary(health) {
  const grey = { color: '#9ca3af', bg: '#1a1a1a', border: '#222', problems: [] }
  if (!health) return { ...grey, short: 'Checking…', line: 'Checking…' }
  if (health.error) return { ...grey, color: '#fbbf24', bg: '#2a1a05', border: '#92400e', short: 'Not installed',
    line: 'Health check could not run. Run 20_health_and_errors.sql once in the Supabase SQL Editor.' }
  const checks = health.checks || []
  const bad = checks.filter(c => c.level === 'bad'), warn = checks.filter(c => c.level === 'warn'), unknown = checks.filter(c => c.level === 'unknown')
  const problems = [...bad, ...warn]
  if (bad.length) return { color: '#f87171', bg: '#2a0a0a', border: '#7f1d1d', problems, short: `${bad.length} problem${bad.length === 1 ? '' : 's'}`,
    line: `${bad.length} problem${bad.length === 1 ? '' : 's'} need${bad.length === 1 ? 's' : ''} attention${warn.length ? `, ${warn.length} to look at` : ''}.` }
  if (warn.length) return { color: '#fbbf24', bg: '#2a1a05', border: '#92400e', problems, short: `${warn.length} to look at`,
    line: `Nothing broken. ${warn.length} thing${warn.length === 1 ? '' : 's'} to look at.` }
  if (unknown.length) return { ...grey, short: `${unknown.length} could not run`, line: `${checks.length - unknown.length} checks passed, ${unknown.length} could not run.` }
  return { color: '#4ade80', bg: '#0d1f0d', border: '#166534', problems, short: 'All good', line: `All ${checks.length} checks passed.` }
}

function RevenueBars({ days, height = 70 }) {
  const total = (d) => d.recharge + d.pro
  const max = Math.max(...days.map(total), 1)
  // All 30 days fit the card width. (They used to have a fixed minimum width and scroll sideways, starting
  // at the OLDEST day — so on a phone the recent days, the ones with money in them, were off-screen.)
  // Amounts are printed on the bars only while there are few enough not to collide; hover/long-press shows each day.
  const labelled = days.filter(d => total(d) > 0).length <= 8
  return (
    <div style={{ display: 'flex', alignItems: 'flex-end', gap: 2, height: height + 16 }}>
      {days.map(d => {
        const t = total(d)
        const h = t > 0 ? Math.max(4, (t / max) * height) : 4
        const proH = t > 0 ? (d.pro / t) * h : 0
        return (
          <div key={d.date} style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'flex-end', flex: '1 1 0', minWidth: 0, gap: 2 }}
            title={`${d.label}: ₹${money(t)}${d.pro ? ` (recharge ₹${money(d.recharge)} + Pro ₹${money(d.pro)})` : ''}`}>
            {t > 0 && labelled && <div style={{ fontSize: 8, color: '#facc15', fontWeight: 700, whiteSpace: 'nowrap' }}>₹{money(t)}</div>}
            <div style={{ width: '100%', height: h, borderRadius: '3px 3px 0 0', overflow: 'hidden', display: 'flex', flexDirection: 'column', background: t > 0 ? '#facc15' : '#2a2a2a' }}>
              {proH > 0 && <div style={{ height: proH, background: '#a855f7' }} />}
            </div>
          </div>
        )
      })}
    </div>
  )
}

export default function AdminDashboard() {
  const { user, profile } = useAuth()
  const navigate = useNavigate()
  const [stats, setStats] = useState(null)
  const [users, setUsers] = useState([])
  const [rides, setRides] = useState([])
  const [bookings, setBookings] = useState([])
  const [wallets, setWallets] = useState({})
  const [loading, setLoading] = useState(true)
  const [tab, setTab] = useState('overview')
  function switchTab(v) {
    setTab(v)
    // Refresh data when opening rides, bookings or overview
    if (['rides','bookings','overview','users'].includes(v)) fetchAll()
  }
  const [selectedUser, setSelectedUser] = useState(null)
  const [selectedRide, setSelectedRide] = useState(null)
  const [rideFilter, setRideFilter] = useState('all')
  const [rideCity, setRideCity] = useState('all')
  const [safetyView, setSafetyView] = useState('fraud')
  const [viewAdminPhoto, setViewAdminPhoto] = useState(null)
  const [search, setSearch] = useState('')
  const [broadcastTitle, setBroadcastTitle] = useState('')
  const [broadcastMsg, setBroadcastMsg] = useState('')
  const [broadcastLoading, setBroadcastLoading] = useState(false)
  const [broadcastSent, setBroadcastSent] = useState(null)
  const [revenueData, setRevenueData] = useState([])
  const [revenueError, setRevenueError] = useState(null)   // why the revenue numbers could not load
  const [health, setHealth] = useState(null)               // { checks, checked_at } or { error } — 20_health_and_errors.sql
  const [popularRoutes, setPopularRoutes] = useState([])
  const [reports, setReports] = useState([])
  const [userFilter, setUserFilter] = useState('all')
  const [userCity, setUserCity] = useState('all')
  const [userSort, setUserSort] = useState('joined_desc')
  const [feedbackList, setFeedbackList] = useState([])
  const [replyText, setReplyText] = useState({})
  const [replyingTo, setReplyingTo] = useState(null)

  const isAdmin = profile?.is_admin === true

  useEffect(() => {
    if (profile === undefined) return
    if (!profile?.is_admin) { navigate('/'); return }
    // Opened from an admin alert: /admin?tab=pending, /admin?tab=rides&view=bookings ...
    try {
      const q = new URLSearchParams(window.location.search)
      const wanted = q.get('tab')
      if (wanted && /^[a-z]+$/.test(wanted)) setTab(wanted)
      if (q.get('view') === 'bookings') setRideFilter('bookings')
      if (wanted) window.history.replaceState(null, '', '/admin')   // apply once; later refreshes must not yank the tab back
    } catch (_) {}
    fetchAll()
  }, [profile])

  async function fetchAll() {
    setLoading(true)
    try {
      const [usersRes, ridesRes, bookingsRes, ovRes] = await Promise.all([
        supabase.from('profiles').select('*').order('created_at', { ascending: false }),
        supabase.from('rides').select('*, profiles(full_name, phone, vehicle_model, vehicle_number)').order('created_at', { ascending: false }).limit(1000),
        supabase.from('bookings').select('*, profiles(full_name)').order('created_at', { ascending: false }).limit(1000),
        // Money and headline totals are added up IN the database (19_admin_revenue.sql). The old code
        // downloaded every wallet_transactions row, which the API cuts off at 1,000 — and it could never
        // see Pro money anyway: Pro purchases are stored as a ₹0 marker row, the price is in the Razorpay ledger.
        supabase.rpc('admin_overview_stats'),
      ])

      const usersData = usersRes.data || []
      const ridesData = ridesRes.data || []
      const bookingsData = bookingsRes.data || []

      // Exact server-side numbers; null until 19_admin_revenue.sql has been run.
      const ov = ovRes.error ? null : ovRes.data
      setRevenueError(ovRes.error ? (ovRes.error.message || 'unknown error') : null)

      // Health check runs beside everything else; the Overview must not wait for it.
      supabase.rpc('admin_health_check').then(({ data, error }) => setHealth(error || !data ? { error: error?.message || 'No data returned' } : data))

      const okBookings = bookingsData.filter(b => ['confirmed', 'completed'].includes(b.status))
      const cancelledBookings = bookingsData.filter(b => b.status === 'cancelled')

      // REAL revenue = money Razorpay actually captured: wallet recharges + Pro. Platform fees are NOT
      // counted (mostly paid from bonus money we gifted), and neither is admin-granted credit.
      const totalRevenue = ov ? rupees(ov.rev.recharge_all + ov.rev.pro_all) : null
      const todayRevenue = ov ? rupees(ov.rev.recharge_today + ov.rev.pro_today) : null

      const todayIST = istToday()
      const nowTime = istClock()

      const { data: walletsData } = await supabase.from('wallets').select('user_id, balance')
      const walletMap = {}
      ;(walletsData || []).forEach(w => { walletMap[w.user_id] = w.balance })
      setWallets(walletMap)

      const totalWalletBalance = (walletsData || []).reduce((s, w) => s + (w.balance || 0), 0)

      // Revenue chart — last 30 IST days, wallet recharges and Pro kept apart
      setRevenueData((ov?.daily || []).map(x => ({
        date: x.d, label: dayLabel(x.d), recharge: rupees(x.recharge), pro: rupees(x.pro),
      })))

      // Popular routes
      const routeMap = {}
      ridesData.forEach(r => {
        if (!r.from_location?.startsWith('TEST_')) {
          const key = `${r.from_location} → ${r.to_location}`
          routeMap[key] = (routeMap[key] || 0) + 1
        }
      })
      const routes = Object.entries(routeMap).sort((a, b) => b[1] - a[1]).slice(0, 8)
      setPopularRoutes(routes)

      // "Upcoming" = not yet departed (IST date + time) — the same rule as the city card and the Rides tab.
      // Rides nobody closed used to sit as 'active' forever and inflate this tile.
      const upcomingRides = ridesData.filter(r => isUpcomingRide(r, todayIST, nowTime))
      setStats({
        // Exact totals from the server when available (the lists below stop at 1,000 rows).
        totalUsers: ov?.users ?? usersData.length,
        totalRides: ridesData.length,
        activeRides: upcomingRides.length,
        // confirmed + completed: once 18_auto_complete.sql runs, finished rides move to 'completed' and
        // would otherwise vanish from this count.
        totalBookings: ov?.bookings ?? okBookings.length,
        cancelledBookings: cancelledBookings.length,
        totalRevenue,
        totalWalletBalance: Math.round((ov ? ov.wallet_pool : totalWalletBalance) / 100),
        // Rides leaving today (not cancelled) — it was labelled "posted today" but never counted by posting date.
        todayRides: ridesData.filter(r => r.ride_date === todayIST && r.status !== 'cancelled' && !r.from_location?.startsWith('TEST_')).length,
        // Booking requests made today, by IST day (UTC timestamps made this read 0 until 5:30 am).
        todayBookings: bookingsData.filter(b => istDay(b.created_at) === todayIST).length,
        activeDrivers: new Set(upcomingRides.map(r => r.driver_id)).size,
        pendingRequests: bookingsData.filter(b => b.status === 'pending').length,
        todayRevenue,
        verifiedUsers: ov?.verified ?? usersData.filter(u => u.is_verified).length,
        workVerifiedUsers: ov?.work_verified ?? usersData.filter(u => u.work_email_verified).length,
        totalReferrals: ov?.referrals ?? usersData.filter(u => u.referred_by).length,
      })
      setUsers(usersData)
      setRides(ridesData)
      setBookings(bookingsData)

      // Fetch reports
      const { data: reportsData } = await supabase
        .from('reported_messages')
        .select('*')
        .eq('resolved', false)
        .order('created_at', { ascending: false })
      // The reporter's name used to be joined in the query through a database link that does not exist,
      // so the whole request failed and reported messages NEVER appeared here. Names now come from the user list.
      const nameOf = Object.fromEntries(usersData.map(u => [u.id, u.full_name]))
      setReports((reportsData || []).map(r => ({ ...r, reporter: { full_name: nameOf[r.reported_by] } })))

      // Fetch feedback
      const { data: fbData } = await supabase
        .from('feedback')
        .select('*')
        .order('created_at', { ascending: false })

      if (fbData?.length) {
        // Get profile info for each feedback user
        const userIds = [...new Set(fbData.map(f => f.user_id))]
        const { data: fbProfiles } = await supabase
          .from('profiles')
          .select('id, full_name, email, avatar_url')
          .in('id', userIds)
        const profileMap = {}
        ;(fbProfiles || []).forEach(p => { profileMap[p.id] = p })
        setFeedbackList(fbData.map(f => ({ ...f, profiles: profileMap[f.user_id] || null })))
      } else {
        setFeedbackList([])
      }
    } catch (err) {
      console.error('Admin fetch error:', err.message)
    } finally {
      setLoading(false)
    }
  }

  async function toggleVerified(userId, current) {
    await supabase.rpc('admin_toggle_verified', { p_user_id: userId, p_verified: !current })
    setSelectedUser(prev => prev?.id === userId ? { ...prev, is_verified: !current } : prev)
    setUsers(prev => prev.map(u => u.id === userId ? { ...u, is_verified: !current } : u))
  }

  async function deleteUser(u) {
    if (!confirm(`⚠️ DELETE ${u.full_name || u.email}?\n\nThis permanently removes their account and ALL related data. Cannot be undone.`)) return
    // The delete-user edge function verifies admin from the JWT and deletes the
    // auth user; profiles/wallets/bookings/etc. cascade from there. One secure
    // call — no manual client-side deletes (those were blocked by RLS anyway).
    const { data, error } = await supabase.functions.invoke('delete-user', { body: { user_id: u.id } })
    if (error) {
      let msg = 'Could not delete. If the user has upcoming rides or bookings, cancel those first, then retry.'
      try { const b = await error.context?.json?.(); if (b?.error) msg = b.error } catch (_) {}
      alert(msg); return
    }
    if (data && data.success === false) { alert(data.error || 'Could not delete the user.'); return }
    logAdmin('delete_user', u.id, { name: u.full_name, email: u.email })
    setSelectedUser(null)
    fetchAll()
    alert(`✅ ${u.full_name || u.email} deleted successfully.`)
  }

  async function cleanGhostUsers() {
    if (!confirm('Delete all ghost users (signed up but never completed onboarding)?')) return
    const ghostIds = [
      'ea5f8ef9-2664-4d30-a988-c40bd81d7ce5',
      'fca62624-773a-409d-a9a5-dd1cc53ebe84',
      '24d1cf7d-8ff6-4177-9594-afd640481bee',
      'c06a9023-d6d2-42b4-a19a-752caeafe5bf',
      '50be6e8c-a540-4d92-8a39-26b1c8f1a75d',
      '0f167530-36f5-44fd-a5cd-4aec94875e88',
      '4260ac85-c36f-4afe-aff5-7ef199371d6b',
      '90146f23-8833-4777-aa07-5d7674c8cb21',
      'd3ecd24f-6039-4512-8174-6427cef7abd9',
      'a2a38884-76a0-4de1-8973-9ea1d59d47f4',
    ]
    let deleted = 0
    for (const id of ghostIds) {
      const { error } = await supabase.functions.invoke('delete-user', { body: { user_id: id } })
      if (!error) deleted++
    }
    alert(`✅ Cleaned ${deleted}/${ghostIds.length} ghost accounts`)
    fetchAll()
  }

  async function cancelRideAdmin(rideId) {
    if (!confirm('Cancel this ride?\n\nEvery rider is refunded their ₹2 platform fee and notified.')) return
    const { data, error } = await supabase.rpc('admin_cancel_ride', { p_ride_id: rideId })
    if (error || !data?.success) {
      alert(data?.message || error?.message || 'Could not cancel the ride.')
      return
    }
    logAdmin('cancel_ride', null, { ride_id: rideId })
    alert('✅ Ride cancelled — riders refunded and notified.')
    fetchAll()
  }

  // Fire-and-forget audit trail — never block or fail an admin action on logging.
  const logAdmin = (action, target = null, details = {}) => {
    supabase.rpc('log_admin_action', { p_action: action, p_target: target, p_details: details })
      .then(() => {}, () => {})
  }

  // Soft ban / unban — reversible, keeps the user's data. Blocks app access.
  async function banUser(u, banned) {
    let reason = ''
    if (banned) {
      reason = prompt(`Reason for banning ${u.full_name || u.email}? (saved to the audit log)`)
      if (reason === null) return
    }
    if (!confirm(`${banned ? 'BAN' : 'Unban'} ${u.full_name || u.email}?\n\n${banned
      ? 'They will be signed out and blocked from using the app. Data is kept — this is reversible.'
      : 'They will regain access to the app.'}`)) return
    const { data, error } = await supabase.rpc('admin_set_ban', { p_user_id: u.id, p_banned: banned, p_reason: reason })
    if (error || !data?.success) { alert(data?.message || error?.message || 'Could not update ban status.'); return }
    setUsers(prev => prev.map(x => x.id === u.id ? { ...x, banned } : x))
    setSelectedUser(prev => prev?.id === u.id ? { ...prev, banned } : prev)
    alert(banned ? `🚫 ${u.full_name || u.email} banned.` : `✅ ${u.full_name || u.email} unbanned.`)
  }

  function shareRideAdmin(r) {
    const dateStr = new Date(r.ride_date).toLocaleDateString('en-IN', { day: 'numeric', month: 'long', year: 'numeric' })
    const t = r.ride_time?.slice(0, 5) || ''
    const [h, m] = t.split(':')
    const timeStr = h ? `${((+h % 12) || 12)}:${m} ${+h >= 12 ? 'PM' : 'AM'}` : ''
    // Vehicle may live on the ride row or the driver's profile — use whichever has it.
    const vModel = r.vehicle_model || r.profiles?.vehicle_model || ''
    const vNumber = r.vehicle_number || r.profiles?.vehicle_number || ''
    const vehicleLine = vModel || vNumber ? `\n🚘 Vehicle: ${vModel}${vNumber ? ` (${vNumber})` : ''}` : ''
    const bookLink = r.ride_code ? `https://app.carpoolkaro.com/r/${r.ride_code}` : 'https://app.carpoolkaro.com'
    const msg = `🚗 Carpool Available — ${dateStr}\n\n🕘 Ride Time: ${timeStr}\n👤 Name: ${r.profiles?.full_name || ''}${vehicleLine}\n\n📍 From: ${r.from_location}\n📍 To: ${r.to_location}\n${r.route_description ? `🛣️ Route: ${r.route_description}\n` : ''}${pointsText(r)}💰 Fare: ₹${r.fare} per seat\n💺 Seats Available: ${r.seats_available}\n\n🔗 Book this ride: ${bookLink}`
    window.open(`https://wa.me/?text=${encodeURIComponent(msg)}`, '_blank')
  }

  async function handleBroadcast() {
    if (!broadcastTitle || !broadcastMsg) return alert('Fill title and message')
    if (!confirm(`Send to ALL users?\n\nTitle: ${broadcastTitle}\nMessage: ${broadcastMsg}`)) return
    setBroadcastLoading(true)
    const { data } = await supabase.rpc('admin_broadcast_notification', {
      p_title: broadcastTitle, p_message: broadcastMsg
    })
    setBroadcastSent(data)
    setBroadcastLoading(false)
    setBroadcastTitle(''); setBroadcastMsg('')
  }

  function exportCSV() {
    const rows = [['Name', 'Email', 'Phone', 'Role', 'Verified', 'Wallet (₹)', 'Rides Given', 'Rides Taken', 'Rating', 'Referral Code', 'Referred By', 'Joined']]
    users.forEach(u => rows.push([
      u.full_name || '', u.email || '', u.phone || '',
      u.role || '', u.is_verified ? 'Yes' : 'No',
      Math.round((wallets[u.id] || 0) / 100),
      u.total_rides_given || 0, u.total_rides_taken || 0,
      Number(u.avg_rating || 0).toFixed(1),
      u.referral_code || '', u.referred_by || '',
      new Date(u.created_at).toLocaleDateString('en-IN'),
    ]))
    const csv = rows.map(r => r.map(c => `"${c}"`).join(',')).join('\n')
    const blob = new Blob([csv], { type: 'text/csv' })
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob)
    a.download = `carpoolkaro_users_${new Date().toISOString().split('T')[0]}.csv`
    a.click()
  }

  async function exportBookingsCSV() {
    const { data } = await supabase.from('bookings')
      .select('*, rides(from_location,to_location,ride_date,fare), profiles(full_name,phone,email)')
      .order('created_at', { ascending: false })
    const rows = [['Rider Name','Rider Phone','From','To','Date','Fare','Seats','Status','Booked On']]
    ;(data || []).forEach(b => rows.push([
      b.profiles?.full_name || '',
      b.profiles?.phone || '',
      b.rides?.from_location || '',
      b.rides?.to_location || '',
      b.rides?.ride_date || '',
      b.rides?.fare || '',
      b.seats_booked || 1,
      b.status || '',
      new Date(b.created_at).toLocaleDateString('en-IN'),
    ]))
    const csv = rows.map(r => r.map(c => `"${c}"`).join(',')).join('\n')
    const blob = new Blob([csv], { type: 'text/csv' })
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob)
    a.download = `carpoolkaro_bookings_${new Date().toISOString().split('T')[0]}.csv`
    a.click()
  }

  // Suspicious users detection
  const phoneGroups = {}
  users.forEach(u => { if (u.phone) phoneGroups[u.phone] = [...(phoneGroups[u.phone] || []), u.id] })
  const duplicatePhones = new Set(Object.values(phoneGroups).filter(ids => ids.length > 1).flat())

  const suspiciousUsers = users.filter(u =>
    (u.cancellation_count || 0) >= 4 ||
    duplicatePhones.has(u.id) ||
    ((wallets[u.id] || 0) > 50000 && (u.total_rides_given || 0) === 0 && (u.total_rides_taken || 0) === 0)
  ).map(u => ({
    ...u,
    flags: [
      (u.cancellation_count || 0) >= 4 ? `🚫 ${u.cancellation_count} cancellations` : null,
      duplicatePhones.has(u.id) ? '📱 Duplicate phone' : null,
      ((wallets[u.id] || 0) > 50000 && !u.total_rides_given && !u.total_rides_taken) ? '💰 High wallet, no rides' : null,
    ].filter(Boolean)
  }))

  function getFilteredSortedUsers() {
    const now = new Date()
    const dayAgo = new Date(now - 86400000)
    const weekAgo = new Date(now - 7 * 86400000)
    const monthAgo = new Date(now - 30 * 86400000)
    let list = users.filter(u => {
      const q = search.toLowerCase()
      const matchSearch = !q || u.full_name?.toLowerCase().includes(q) || u.email?.toLowerCase().includes(q) || u.phone?.includes(q)
      if (!matchSearch) return false
      // City filter (independent of the category filter)
      if (userCity !== 'all' && (u.city || 'Hyderabad') !== userCity) return false
      if (userFilter === 'owners') return u.role === 'driver' || u.role === 'both'
      if (userFilter === 'riders') return u.role === 'rider' || u.role === 'both'
      if (userFilter === 'no_role') return !u.role
      if (userFilter === 'banned') return u.banned === true
      if (userFilter === 'pro') return u.subscription_expires_at && new Date(u.subscription_expires_at) > now
      if (userFilter === 'free') return !u.subscription_expires_at || new Date(u.subscription_expires_at) <= now
      if (userFilter === 'verified') return u.is_verified
      if (userFilter === 'active_today') return u.last_seen_at && new Date(u.last_seen_at) > dayAgo
      if (userFilter === 'active_week') return u.last_seen_at && new Date(u.last_seen_at) > weekAgo
      if (userFilter === 'active_month') return u.last_seen_at && new Date(u.last_seen_at) > monthAgo
      if (userFilter === 'dormant') return !u.last_seen_at || new Date(u.last_seen_at) <= monthAgo
      if (userFilter === 'low_balance') return (wallets[u.id] || 0) < 500
      if (userFilter === 'no_rides') return (u.total_rides_given || 0) === 0 && (u.total_rides_taken || 0) === 0
      if (userFilter === 'referred') return !!u.referred_by
      if (userFilter === 'ios') return u.platform === 'ios'
      if (userFilter === 'android') return u.platform === 'android'
      if (userFilter === 'desktop') return u.platform === 'desktop'
      if (userFilter === 'installed') return u.is_pwa === true
      if (userFilter === 'browser') return !!u.platform && u.is_pwa !== true
      if (userFilter === 'unknown_platform') return !u.platform
      return true
    })
    list = [...list].sort((a, b) => {
      if (userSort === 'joined_desc') return new Date(b.created_at) - new Date(a.created_at)
      if (userSort === 'joined_asc') return new Date(a.created_at) - new Date(b.created_at)
      if (userSort === 'last_seen') return new Date(b.last_seen_at || 0) - new Date(a.last_seen_at || 0)
      if (userSort === 'balance_desc') return (wallets[b.id] || 0) - (wallets[a.id] || 0)
      if (userSort === 'balance_asc') return (wallets[a.id] || 0) - (wallets[b.id] || 0)
      if (userSort === 'rides_desc') return (b.total_rides_given || 0) - (a.total_rides_given || 0)
      if (userSort === 'cancellations_desc') return (b.cancellation_count || 0) - (a.cancellation_count || 0)
      if (userSort === 'referrals_desc') return (b.referral_count || 0) - (a.referral_count || 0)
      return 0
    })
    return list
  }

  if (!isAdmin) return null

  const tabStyle = (v) => ({
    padding: '8px 14px', borderRadius: 20, border: 'none', cursor: 'pointer', whiteSpace: 'nowrap',
    background: tab === v ? '#facc15' : '#222', color: tab === v ? '#111' : '#888',
    fontWeight: tab === v ? 700 : 400, fontSize: 12,
  })

  const QUICK_NOTES = [
    '🎁 New Year Bonus',
    '🎉 Festive Bonus',
    '🙏 Compensation for issue',
    '🚀 Early adopter reward',
    '🎯 Referral makeup bonus',
    '💝 Thank you gift',
  ]

  const BROADCAST_TEMPLATES = [
    { title: '🚗 New Routes Available!', msg: 'New carpool routes are available in your area. Check the app for rides near you!' },
    { title: '🎉 Weekend Offer!', msg: 'Post or book a ride this weekend and earn bonus wallet credits. Happy carpooling!' },
    { title: '💰 Payday Special!', msg: "It's payday! Share rides this month and save ₹3,000+. Invite colleagues and earn ₹10 each!" },
    { title: '🌿 Go Green This Week', msg: 'Every carpool saves 2kg of CO₂. Join the movement — post or book a ride today!' },
    { title: '⭐ Rate Your Rides', msg: 'Have you rated your recent co-riders? Good ratings build trust in our community!' },
  ]

  function UserDetailPanel({ u }) {
    // Local state — keeps input focused (was remounting when state lived in parent)
    const [topupAmount, setTopupAmount] = useState('')
    const [topupNote, setTopupNote] = useState('')
    const [topupLoading, setTopupLoading] = useState(false)
    const [proDate, setProDate] = useState('2026-12-31')
    const [proLoading, setProLoading] = useState(false)
    const [txns, setTxns] = useState(null)   // wallet transaction history
    const [commute, setCommute] = useState(undefined)   // undefined = loading, null = none
    const [panelView, setPanelView] = useState('main')  // 'main' | 'recharge' | 'transactions'

    // Load this user's full wallet transaction history + saved commute when the panel opens.
    useEffect(() => {
      if (!u?.id) return
      setPanelView('main')
      setCommute(undefined)
      supabase.from('commute_schedules').select('*').eq('user_id', u.id).maybeSingle()
        .then(({ data }) => setCommute(data || null))
      supabase.from('wallet_transactions')
        .select('*')
        .eq('user_id', u.id)
        .order('created_at', { ascending: false })
        .limit(100)
        .then(({ data }) => setTxns(data || []))
    }, [u?.id])

    // Grant this user Pro until a chosen date, right from their panel.
    async function grantProToUser(dateStr) {
      if (!u || !dateStr) return
      if (!confirm(`Grant Pro to ${u.full_name || u.email} until ${new Date(dateStr).toLocaleDateString('en-IN',{day:'numeric',month:'short',year:'numeric'})}?`)) return
      setProLoading(true)
      const expires = new Date(dateStr + 'T23:59:59').toISOString()
      const { error } = await supabase.rpc('admin_set_subscription', { p_user_id: u.id, p_expires_at: expires })
      const data = error ? null : [{ id: u.id }]
      setProLoading(false)
      if (error || !data?.length) { alert('Could not grant Pro. Check the admin profile-update policy.'); return }
      await supabase.from('notifications').insert({
        user_id: u.id, title: '⭐ You got Pro!',
        message: `You've been given free CarpoolKaro Pro until ${new Date(dateStr).toLocaleDateString('en-IN',{day:'numeric',month:'short',year:'numeric'})}. Enjoy zero platform fees!`,
        type: 'booking', is_read: false,
      })
      u.subscription_expires_at = expires
      logAdmin('grant_pro', u.id, { until: expires })
      alert(`✅ ${u.full_name} now has Pro until ${new Date(dateStr).toLocaleDateString('en-IN',{day:'numeric',month:'short'})}`)
    }
    async function revokeProFromUser() {
      if (!u || !confirm(`Revoke Pro from ${u.full_name}?`)) return
      const yesterday = new Date(Date.now() - 86400000).toISOString()
      const { error } = await supabase.rpc('admin_set_subscription', { p_user_id: u.id, p_expires_at: yesterday })
      const data = error ? null : [{ id: u.id }]
      if (error || !data?.length) { alert('Could not revoke.'); return }
      u.subscription_expires_at = yesterday
      logAdmin('revoke_pro', u.id, {})
      alert('Pro revoked')
    }

    async function handleTopup() {
      if (!u || !topupAmount || !topupNote) return
      const rupees = parseFloat(topupAmount)
      const amt = Math.round(rupees * 100)
      if (isNaN(amt) || amt <= 0) return alert('Enter a valid amount')
      if (rupees > 10000) return alert('₹10,000 is the max for a single credit. Split it if that is really intended.')
      if (!confirm(`Add ₹${rupees.toFixed(0)} to ${u.full_name || u.email}'s wallet?\n\nNote: ${topupNote}${rupees >= 1000 ? '\n\n⚠️ That is a large amount — double-check before confirming.' : ''}`)) return
      setTopupLoading(true)
      const { error: creditErr } = await supabase.rpc('admin_credit_wallet', {
        p_user_id: u.id,
        p_amount: amt,
        p_description: topupNote,
      })
      if (creditErr) { setTopupLoading(false); alert('Could not credit the wallet: ' + creditErr.message); return }
      logAdmin('wallet_credit', u.id, { amount_rupees: rupees, note: topupNote })
      await supabase.from('notifications').insert({
        user_id: u.id,
        title: '💰 Wallet Credited!',
        message: `₹${parseFloat(topupAmount).toFixed(0)} added to your wallet. Note: ${topupNote}`,
        type: 'booking', is_read: false,
      })
      setWallets(prev => ({ ...prev, [u.id]: (prev[u.id] || 0) + amt }))
      const addedAmt = parseFloat(topupAmount).toFixed(0)
      setTopupAmount(''); setTopupNote('')
      setTopupLoading(false)
      alert(`✅ ₹${addedAmt} added to ${u.full_name}'s wallet!`)
    }

    return (
      <div onClick={() => setSelectedUser(null)} style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.85)', zIndex: 200, display: 'flex', alignItems: 'flex-end' }}>
        <div onClick={e => e.stopPropagation()} style={{ background: '#111', borderRadius: '20px 20px 0 0', padding: 20, width: '100%', maxWidth: 480, margin: '0 auto', maxHeight: '90vh', overflowY: 'auto' }}>
          <div style={{ width: 40, height: 4, background: '#333', borderRadius: 2, margin: '0 auto 20px' }} />

          <div style={{ textAlign: 'center', marginBottom: 16 }}>
            {u.avatar_url ? (
              <img src={u.avatar_url} onClick={() => setViewAdminPhoto(u.avatar_url)} style={{ width: 80, height: 80, borderRadius: '50%', objectFit: 'cover', cursor: 'pointer', marginBottom: 10 }} />
            ) : (
              <div style={{ width: 80, height: 80, borderRadius: '50%', background: '#222', color: '#facc15', display: 'flex', alignItems: 'center', justifyContent: 'center', fontWeight: 800, fontSize: 28, margin: '0 auto 10px' }}>
                {u.full_name?.[0]?.toUpperCase() || '?'}
              </div>
            )}
            <div style={{ fontWeight: 800, fontSize: 18 }}>{u.full_name || 'No name'}</div>
            <div style={{ color: '#666', fontSize: 12, marginTop: 2 }}>{u.email}</div>
            <div style={{ display: 'flex', gap: 6, justifyContent: 'center', marginTop: 8, flexWrap: 'wrap' }}>
              {u.is_verified && <span style={{ background: '#1d4ed8', color: '#fff', fontSize: 10, padding: '3px 8px', borderRadius: 10, fontWeight: 700 }}>✓ Verified</span>}
              {u.work_email_verified && <span style={{ background: '#7c3aed', color: '#fff', fontSize: 10, padding: '3px 8px', borderRadius: 10, fontWeight: 700 }}>🏢 Work</span>}
              {u.is_admin && <span style={{ background: '#facc15', color: '#111', fontSize: 10, padding: '3px 8px', borderRadius: 10, fontWeight: 700 }}>👑 Admin</span>}
              {suspiciousUsers.find(s => s.id === u.id) && <span style={{ background: '#7f1d1d', color: '#fca5a5', fontSize: 10, padding: '3px 8px', borderRadius: 10, fontWeight: 700 }}>⚠️ Flagged</span>}
              {u.banned && <span style={{ background: '#450a0a', color: '#fecaca', fontSize: 10, padding: '3px 8px', borderRadius: 10, fontWeight: 700, border: '1px solid #7f1d1d' }}>🚫 Banned</span>}
            </div>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8, marginBottom: 14 }}>
            {[
              ['🧑‍💼 Role', ROLE_META[u.role]?.long || '— not set'],
              ['📱 Phone', u.phone || '—'],
              ['💰 Wallet', `₹${Math.round((wallets[u.id] || 0) / 100)}`],
              // Counted live from the loaded rides/bookings. profiles.total_rides_* were
              // never incremented by the app (nothing marked rides completed), so they read 0.
              ['🚗 Rides given', (() => {
                const mine = rides.filter(r => r.driver_id === u.id && r.status !== 'cancelled')
                const done = mine.filter(r => r.status === 'completed').length
                const withPax = new Set(bookings.filter(b => ['confirmed', 'completed'].includes(b.status) && mine.some(r => r.id === b.ride_id)).map(b => b.ride_id)).size
                return `${done} done · ${withPax} with riders · ${mine.length} posted`
              })()],
              ['🙋 Rides taken', (() => {
                const mine = bookings.filter(b => b.rider_id === u.id)
                const done = mine.filter(b => b.status === 'completed').length
                const conf = mine.filter(b => b.status === 'confirmed').length
                const pend = mine.filter(b => b.status === 'pending').length
                return `${done} done · ${conf} upcoming${pend ? ` · ${pend} pending` : ''}`
              })()],
              ['⭐ Rating', Number(u.avg_rating || 0).toFixed(1)],
              ['🎁 Referral code', u.referral_code || '—'],
              ['🚘 Vehicle', `${u.vehicle_model || '—'}${u.vehicle_number ? ' · ' + u.vehicle_number : ''}`],
              ['📲 Device', platformText(u)],
              ['💳 UPI', u.upi_id || '—'],
              ['🏙️ City', u.city || 'Hyderabad'],
            ].map(([k, v]) => (
              <div key={k} style={{ background: '#1a1a1a', borderRadius: 8, padding: '8px 10px' }}>
                <div style={{ fontSize: 10, color: '#666' }}>{k}</div>
                <div style={{ fontSize: 13, fontWeight: 600, color: '#fff', marginTop: 2 }}>{v}</div>
              </div>
            ))}
          </div> 

          {/* Saved daily commute */}
          <div style={{ background: '#1a1a1a', borderRadius: 8, padding: '8px 12px', marginBottom: 10, border: `1px solid ${commute ? '#333' : '#3f1d1d'}` }}>
            <div style={{ fontSize: 10, color: '#888' }}>🗺️ DAILY COMMUTE</div>
            {commute === undefined ? (
              <div style={{ fontSize: 12, color: '#555', marginTop: 2 }}>Loading…</div>
            ) : commute ? (
              <>
                <div style={{ fontSize: 13, color: '#fff', fontWeight: 600, marginTop: 2 }}>
                  {commute.home_label}{commute.home_custom ? ' ✏️' : ''} → {commute.office_label}{commute.office_custom ? ' ✏️' : ''}
                </div>
                <div style={{ fontSize: 11, color: '#888', marginTop: 2 }}>
                  🌅 {fmtHHMM(commute.morning_time)} · 🌆 {fmtHHMM(commute.evening_time)} · days {(commute.working_days || []).map(d => ['','M','T','W','T','F','S','S'][d]).join('')}
                  {(u.role === 'driver' || u.role === 'both') ? ` · 💺 ${commute.seats_offered ?? '—'} · ₹${commute.usual_fare ?? '—'} · auto-post ${commute.auto_post ? 'ON' : 'off'}` : ''}
                </div>
              </>
            ) : (
              <div style={{ fontSize: 12, color: '#f87171', marginTop: 2 }}>Not filled yet</div>
            )}
          </div>

          {u.work_email && (
            <div style={{ background: '#0a2e1a', borderRadius: 8, padding: '8px 12px', marginBottom: 10, border: '1px solid #166534' }}>
              <div style={{ fontSize: 10, color: '#16a34a' }}>🏢 VERIFIED WORK EMAIL</div>
              <div style={{ fontSize: 13, color: '#4ade80', fontWeight: 600, marginTop: 2 }}>{u.work_email}</div>
            </div>
          )}

          {u.emergency_contact_phone && (
            <div style={{ background: '#2a0a0a', borderRadius: 8, padding: '8px 12px', marginBottom: 10, border: '1px solid #7f1d1d' }}>
              <div style={{ fontSize: 10, color: '#f87171' }}>🆘 EMERGENCY CONTACT</div>
              <div style={{ fontSize: 13, color: '#fca5a5', fontWeight: 600, marginTop: 2 }}>{u.emergency_contact_name} · {u.emergency_contact_phone}</div>
            </div>
          )}

          {u.referred_by && (
            <div style={{ background: '#1a1a1a', borderRadius: 8, padding: '8px 12px', marginBottom: 10 }}>
              <div style={{ fontSize: 10, color: '#888' }}>🎁 REFERRED BY CODE</div>
              <div style={{ fontSize: 13, color: '#facc15', fontWeight: 700, marginTop: 2 }}>{u.referred_by} → {users.find(x => x.referral_code === u.referred_by)?.full_name || 'Unknown'}</div>
            </div>
          )}

          {/* Suspicious flags */}
          {suspiciousUsers.find(s => s.id === u.id) && (
            <div style={{ background: '#2a0a0a', borderRadius: 8, padding: '10px 12px', marginBottom: 10, border: '1px solid #7f1d1d' }}>
              <div style={{ fontSize: 10, color: '#f87171', fontWeight: 700, marginBottom: 6 }}>⚠️ FRAUD FLAGS</div>
              {suspiciousUsers.find(s => s.id === u.id)?.flags.map(f => (
                <div key={f} style={{ fontSize: 12, color: '#fca5a5', marginBottom: 3 }}>• {f}</div>
              ))}
            </div>
          )}

          <div style={{ color: '#444', fontSize: 11, textAlign: 'center', marginBottom: 16 }}>
            Member since {new Date(u.created_at).toLocaleDateString('en-IN', { day: 'numeric', month: 'long', year: 'numeric' })}
          </div>

          {/* Wallet Top-up — full focused view */}
          {panelView === 'recharge' && (
          <>
          <button onClick={() => setPanelView('main')} style={{ background: 'none', border: 'none', color: '#facc15', fontSize: 13, fontWeight: 700, cursor: 'pointer', marginBottom: 12, padding: 0 }}>‹ Back to user</button>
          <div style={{ background: '#0a1a0a', borderRadius: 12, padding: 14, marginBottom: 12, border: '1px solid #166534' }}>
            <div style={{ fontWeight: 700, fontSize: 13, color: '#4ade80', marginBottom: 10 }}>💰 Add Wallet Credit</div>
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 10 }}>
              {[10, 20, 50, 100].map(amt => (
                <button key={amt} onClick={() => setTopupAmount(String(amt))} style={{
                  padding: '5px 12px', borderRadius: 8, border: topupAmount === String(amt) ? '2px solid #4ade80' : '1px solid #333',
                  background: topupAmount === String(amt) ? '#052e16' : '#111', color: '#fff', fontSize: 12, cursor: 'pointer'
                }}>₹{amt}</button>
              ))}
              <input value={topupAmount} onChange={e => setTopupAmount(e.target.value)} placeholder="Custom ₹"
                style={{ width: 80, padding: '5px 8px', borderRadius: 8, border: '1px solid #333', background: '#111', color: '#fff', fontSize: 12 }} />
            </div>
            <div style={{ fontSize: 11, color: '#666', marginBottom: 6 }}>Quick notes:</div>
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 8 }}>
              {QUICK_NOTES.map(n => (
                <button key={n} onClick={() => setTopupNote(n)} style={{
                  padding: '4px 8px', borderRadius: 8, border: topupNote === n ? '2px solid #4ade80' : '1px solid #333',
                  background: topupNote === n ? '#052e16' : '#111', color: '#aaa', fontSize: 10, cursor: 'pointer'
                }}>{n}</button>
              ))}
            </div>
            <input value={topupNote} onChange={e => setTopupNote(e.target.value)} placeholder="Or type a custom note..."
              style={{ width: '100%', padding: '8px 10px', borderRadius: 8, border: '1px solid #333', background: '#111', color: '#fff', fontSize: 12, marginBottom: 10, boxSizing: 'border-box' }} />
            <button onClick={handleTopup} disabled={topupLoading || !topupAmount || !topupNote} style={{
              width: '100%', padding: 10, borderRadius: 10, border: 'none', cursor: 'pointer', fontWeight: 700, fontSize: 13,
              background: (!topupAmount || !topupNote) ? '#333' : '#16a34a', color: '#fff',
            }}>
              {topupLoading ? 'Adding...' : `✓ Add ₹${topupAmount || '0'} to Wallet`}
            </button>
          </div>
          </>
          )}

          {/* Main view: two focused entry buttons + actions + Pro */}
          {panelView === 'main' && (<>
          <div style={{ display: 'flex', gap: 8, marginBottom: 12 }}>
            <button onClick={() => setPanelView('recharge')} style={{ flex: 1, padding: 14, borderRadius: 12, border: '1px solid #166534', background: '#0a1a0a', color: '#4ade80', fontSize: 13, fontWeight: 800, cursor: 'pointer' }}>
              💰 Recharge
            </button>
            <button onClick={() => setPanelView('transactions')} style={{ flex: 1, padding: 14, borderRadius: 12, border: '1px solid #333', background: '#111', color: '#facc15', fontSize: 13, fontWeight: 800, cursor: 'pointer' }}>
              💳 Transactions {txns ? `(${txns.length})` : ''}
            </button>
          </div>

          {/* Action buttons */}
          <div style={{ display: 'flex', gap: 8, marginBottom: 8 }}>
            <button onClick={() => toggleVerified(u.id, u.is_verified)} style={{
              flex: 1, padding: 12, borderRadius: 10, border: 'none', cursor: 'pointer', fontWeight: 700, fontSize: 13,
              background: u.is_verified ? '#333' : '#1d4ed8', color: '#fff',
            }}>
              {u.is_verified ? '✕ Unverify' : '✓ Verify'}
            </button>
            {!u.is_admin && (
              <button onClick={() => banUser(u, !u.banned)} style={{
                flex: 1, padding: 12, borderRadius: 10, border: 'none', cursor: 'pointer', fontWeight: 700, fontSize: 13,
                background: u.banned ? '#166534' : '#78350f', color: u.banned ? '#bbf7d0' : '#fed7aa',
              }}>
                {u.banned ? '✓ Unban' : '🚫 Ban'}
              </button>
            )}
          </div>
          {!u.is_admin && (
            <div style={{ display: 'flex', gap: 8, marginBottom: 8 }}>
              <button onClick={() => deleteUser(u)} style={{
                flex: 1, padding: 10, borderRadius: 10, border: '1px solid #7f1d1d', cursor: 'pointer', fontWeight: 700, fontSize: 12,
                background: 'transparent', color: '#b91c1c',
              }}>
                🗑️ Delete permanently (irreversible)
              </button>
            </div>
          )}
          {/* ── Pro subscription control ── */}
          <div style={{ marginTop: 18, background: '#1e1b4b', borderRadius: 12, padding: 14, border: '1px solid #4f46e5' }}>
            {(() => {
              const isPro = u.subscription_expires_at && new Date(u.subscription_expires_at) > new Date()
              return (
                <>
                  <div style={{ fontSize: 13, fontWeight: 800, color: '#c7d2fe', marginBottom: 6 }}>
                    ⭐ Pro Subscription {isPro && <span style={{ color: '#4ade80', fontSize: 11 }}>· Active</span>}
                  </div>
                  {isPro && (
                    <div style={{ fontSize: 11, color: '#a5b4fc', marginBottom: 8 }}>
                      Expires {new Date(u.subscription_expires_at).toLocaleDateString('en-IN', { day:'numeric', month:'short', year:'numeric' })}
                    </div>
                  )}
                  <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 8 }}>
                    <input type="date" value={proDate} onChange={e => setProDate(e.target.value)}
                      style={{ flex: 1, padding: '8px 10px', borderRadius: 8, border: '1px solid #4f46e5', background: '#111', color: '#fff', fontSize: 12 }} />
                    <button onClick={() => grantProToUser(proDate)} disabled={proLoading}
                      style={{ padding: '9px 14px', background: '#facc15', color: '#111', border: 'none', borderRadius: 8, fontSize: 12, fontWeight: 800, cursor: 'pointer', whiteSpace: 'nowrap' }}>
                      {proLoading ? '…' : 'Grant Pro'}
                    </button>
                  </div>
                  <div style={{ display: 'flex', gap: 6 }}>
                    <button onClick={() => grantProToUser(new Date(Date.now() + 30*86400000).toISOString().split('T')[0])}
                      style={{ flex: 1, padding: '7px', background: '#111', color: '#facc15', border: '1px solid #4f46e5', borderRadius: 8, fontSize: 11, fontWeight: 700, cursor: 'pointer' }}>
                      +30 days
                    </button>
                    {isPro && (
                      <button onClick={revokeProFromUser}
                        style={{ flex: 1, padding: '7px', background: '#7f1d1d', color: '#fca5a5', border: 'none', borderRadius: 8, fontSize: 11, fontWeight: 700, cursor: 'pointer' }}>
                        Revoke
                      </button>
                    )}
                  </div>
                </>
              )
            })()}
          </div>
          </>)}

          {/* ── Wallet transaction history — full focused view ── */}
          {panelView === 'transactions' && (
          <div style={{ marginTop: 4, marginBottom: 14 }}>
            <button onClick={() => setPanelView('main')} style={{ background: 'none', border: 'none', color: '#facc15', fontSize: 13, fontWeight: 700, cursor: 'pointer', marginBottom: 12, padding: 0 }}>‹ Back to user</button>
            <div style={{ fontSize: 13, fontWeight: 800, color: '#facc15', marginBottom: 8 }}>
              💳 Transaction History {txns ? `(${txns.length})` : ''}
            </div>
            {txns === null ? (
              <div style={{ color: '#666', fontSize: 12, padding: 10 }}>Loading…</div>
            ) : txns.length === 0 ? (
              <div style={{ color: '#666', fontSize: 12, padding: 10, textAlign: 'center' }}>No transactions yet</div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                {txns.map(t => {
                  const credit = t.amount > 0
                  const label = {
                    recharge: '➕ Wallet recharge',
                    booking_fee: '➖ Booking fee (₹2)',
                    posting_fee: '➖ Posting fee (₹2)',
                    refund_cancel: '↩️ Cancellation refund',
                    subscription: '⭐ Subscription',
                    admin_credit: '🎁 Admin credit',
                  }[t.type] || t.type
                  return (
                    <div key={t.id} style={{ background: '#1a1a1a', border: '1px solid #222', borderRadius: 8, padding: '8px 10px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                      <div style={{ minWidth: 0 }}>
                        <div style={{ fontSize: 12, fontWeight: 600, color: '#ddd' }}>{label}</div>
                        {t.description && <div style={{ fontSize: 10, color: '#666', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{t.description}</div>}
                        <div style={{ fontSize: 10, color: '#555', marginTop: 1 }}>{new Date(t.created_at).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}</div>
                      </div>
                      <div style={{ fontSize: 14, fontWeight: 800, color: credit ? '#4ade80' : '#f87171', flexShrink: 0 }}>
                        {credit ? '+' : ''}₹{Math.abs(t.amount / 100).toFixed(0)}
                      </div>
                    </div>
                  )
                })}
              </div>
            )}
          </div>
          )}

          <button onClick={() => setSelectedUser(null)} style={{ width: '100%', padding: 10, background: 'none', border: '1px solid #333', borderRadius: 10, color: '#666', fontSize: 13, cursor: 'pointer' }}>
            Close
          </button>
        </div>
      </div>
    )
  }

  return (
    <>
    <div style={{ minHeight: '100vh', background: '#0a0a0a', color: '#fff', paddingBottom: 40 }}>
      {/* Header */}
      <div style={{ background: '#111', padding: '20px 16px 16px', borderBottom: '1px solid #222', position: 'sticky', top: 0, zIndex: 50 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 16 }}>
          <button onClick={() => navigate('/')} style={{ background: 'none', border: 'none', color: '#fff', fontSize: 20, cursor: 'pointer' }}>←</button>
          <div>
            <div style={{ fontWeight: 800, fontSize: 20 }}>⚙️ Admin Dashboard</div>
            <div style={{ color: '#666', fontSize: 11 }}>CarpoolKaro Control Panel</div>
          </div>
          <div style={{ marginLeft: 'auto', display: 'flex', gap: 8 }}>
            <button onClick={exportCSV} style={{ background: '#222', border: 'none', color: '#4ade80', padding: '8px 10px', borderRadius: 8, cursor: 'pointer', fontSize: 11, fontWeight: 700 }}>
              📥 Users CSV
            </button>
            <button onClick={exportBookingsCSV} style={{ background: '#222', border: 'none', color: '#60a5fa', padding: '8px 10px', borderRadius: 8, cursor: 'pointer', fontSize: 11, fontWeight: 700 }}>
              📥 Bookings CSV
            </button>
            <button onClick={fetchAll} style={{ background: '#222', border: 'none', color: '#facc15', padding: '8px 12px', borderRadius: 8, cursor: 'pointer' }}>
              ↺
            </button>
          </div>
        </div>
        <div style={{ display: 'flex', gap: 8, paddingBottom: 4 }}>
          <button onClick={() => setTab('overview')} style={{
            padding: '7px 20px', borderRadius: 20, border: 'none', cursor: 'pointer', fontSize: 12, fontWeight: 700,
            background: tab === 'overview' ? '#facc15' : '#222', color: tab === 'overview' ? '#111' : '#888',
          }}>📊 Overview</button>
          <button onClick={() => setTab('apps')} style={{
            padding: '7px 20px', borderRadius: 20, border: 'none', cursor: 'pointer', fontSize: 12, fontWeight: 700,
            background: tab === 'apps' || !['overview','apps'].includes(tab) ? '#facc15' : '#222',
            color: tab === 'apps' || !['overview','apps'].includes(tab) ? '#111' : '#888',
          }}>⚙️ Apps</button>
          {!['overview','apps'].includes(tab) && (
            <span style={{ padding: '7px 14px', borderRadius: 20, background: '#1a1a1a', color: '#facc15', fontSize: 11, fontWeight: 700, border: '1px solid #facc1544' }}>
              {{'users':'👥 Users','suspicious':'🛡️ Safety','rides':'🚗 Rides & Bookings','bookings':'🎫 Bookings','broadcast':'📢 Broadcast','reports':'🚨 Reports','feedback':'💡 Feedback','revenue':'💰 Revenue','recharges':'💳 Recharges','cities':'🏙️ Cities','ratings':'⭐ Ratings','health':'🩺 Health','referrals':'🎁 Referrals','notify':'📢 Send Notification','subs':'⭐ Subscriptions','live':'🔴 Live Rides','payouts':'💸 Payouts','pending':'⏳ Pending Requests','popup':'🖼️ Home Popup','commutes':'🗺️ Commutes','unpaid':'🧾 Unpaid Fares','audit':'📜 Audit Log','version':'⚙️ App Version'}[tab]}
            </span>
          )}
        </div>
      </div>

      <div style={{ padding: 16 }}>
        {loading ? (
          <div style={{ textAlign: 'center', padding: 40, color: '#666' }}>Loading...</div>
        ) : (
          <>
            {/* OVERVIEW */}
            {tab === 'overview' && stats && (
              <>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10, marginBottom: 16 }}>
                  {[
                    ['👥', 'Total Users', stats.totalUsers, '#2563eb', () => { setUserFilter('all'); switchTab('users') }],
                    ['✅', 'Verified', stats.verifiedUsers, '#16a34a', () => { setUserFilter('verified'); switchTab('users') }],
                    ['🏢', 'Work Verified', stats.workVerifiedUsers, '#7c3aed', () => { setUserFilter('all'); switchTab('users') }],
                    ['🚗', 'Active Rides', stats.activeRides, '#d97706', () => { setRideCity('all'); setRideFilter('upcoming'); switchTab('rides') }],
                    ['🎫', 'Bookings', stats.totalBookings, '#0891b2', () => { setRideCity('all'); setRideFilter('bookings'); switchTab('rides') }],
                    ['💰', 'Revenue (₹)', stats.totalRevenue == null ? '—' : money(stats.totalRevenue), '#16a34a', () => switchTab('revenue')],
                    ['🏦', 'Wallet Pool (₹)', stats.totalWalletBalance, '#f59e0b', () => switchTab('recharges')],
                    ['🎁', 'Referrals', stats.totalReferrals, '#7c3aed', () => switchTab('referrals')],
                  ].map(([icon, label, value, color, go]) => (
                    // Every tile opens the screen its number comes from.
                    <div key={label} onClick={go} role="button" style={{ background: '#1a1a1a', borderRadius: 14, padding: 16, border: '1px solid #222', cursor: 'pointer', position: 'relative' }}>
                      <span style={{ position: 'absolute', top: 12, right: 14, color: '#444', fontSize: 16 }}>›</span>
                      <div style={{ fontSize: 24 }}>{icon}</div>
                      <div style={{ fontSize: 24, fontWeight: 800, color, marginTop: 8 }}>{typeof value === 'number' ? money(value) : value}</div>
                      <div style={{ fontSize: 11, color: '#666', marginTop: 4 }}>{label}</div>
                    </div>
                  ))}
                </div>

                {/* System health — is anything broken right now? Tap for details. */}
                {(() => {
                  const h = healthSummary(health)
                  return (
                    <div onClick={() => switchTab('health')} role="button" style={{ background: h.bg, border: `1px solid ${h.border}`, borderRadius: 16, padding: 16, marginBottom: 20, cursor: 'pointer' }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                        <div style={{ fontWeight: 700, color: h.color }}>🩺 System health</div>
                        <span style={{ color: '#666' }}>›</span>
                      </div>
                      <div style={{ fontSize: 13, color: '#ddd', marginTop: 6 }}>{h.line}</div>
                      {h.problems.slice(0, 4).map(c => (
                        <div key={c.key} style={{ fontSize: 12, color: c.level === 'bad' ? '#fca5a5' : '#fcd34d', marginTop: 4 }}>
                          {c.level === 'bad' ? '🔴' : '🟡'} {c.title} <b>× {c.count}</b>
                        </div>
                      ))}
                      {h.problems.length > 4 && <div style={{ fontSize: 11, color: '#888', marginTop: 4 }}>+ {h.problems.length - 4} more</div>}
                    </div>
                  )
                })()}

                {/* Active rides by city — live supply at a glance */}
                {(() => {
                  const todayIST = istToday(), nowTime = istClock()
                  const live = rides.filter(r => isUpcomingRide(r, todayIST, nowTime))
                  const byCity = {}
                  live.forEach(r => {
                    const c = r.city || 'Hyderabad'
                    byCity[c] = byCity[c] || { rides: 0, seats: 0, full: 0, today: 0, owners: new Set() }
                    byCity[c].rides++; byCity[c].seats += r.seats_available || 0
                    if (r.status === 'full') byCity[c].full++
                    if (r.ride_date === todayIST) byCity[c].today++
                    byCity[c].owners.add(r.driver_id)
                  })
                  const order = CITY_NAMES   // the app's own city names (it stores 'Bangalore', not 'Bengaluru')
                  const cities = [...new Set([...order, ...Object.keys(byCity)])].filter(c => byCity[c] || order.includes(c))
                  const max = Math.max(1, ...cities.map(c => byCity[c]?.rides || 0))
                  return (
                    <div style={{ background: '#1a1a1a', borderRadius: 14, padding: 16, border: '1px solid #222', marginBottom: 16 }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', marginBottom: 12 }}>
                        <div style={{ fontWeight: 700, color: '#facc15' }}>🏙️ Active rides by city</div>
                        <div style={{ fontSize: 11, color: '#666' }}>{live.length} upcoming · {Object.values(byCity).reduce((t, c) => t + c.seats, 0)} open seats</div>
                      </div>
                      {cities.map(c => {
                        const d = byCity[c] || { rides: 0, seats: 0, full: 0, today: 0, owners: new Set() }
                        return (
                          <div key={c} onClick={() => { setRideCity(c); setTab('rides') }} style={{ display: 'grid', gridTemplateColumns: '92px 1fr auto', gap: 10, alignItems: 'center', padding: '7px 0', borderBottom: '1px solid #222', cursor: 'pointer' }}>
                            <div style={{ fontSize: 13, fontWeight: 700, color: d.rides ? '#fff' : '#555' }}>{c}</div>
                            <div style={{ height: 8, background: '#262626', borderRadius: 4, overflow: 'hidden' }}>
                              <div style={{ width: `${(d.rides / max) * 100}%`, height: '100%', background: d.rides ? '#facc15' : 'transparent', borderRadius: 4 }} />
                            </div>
                            <div style={{ fontSize: 12, color: d.rides ? '#ddd' : '#555', textAlign: 'right', whiteSpace: 'nowrap' }}>
                              <b style={{ color: d.rides ? '#facc15' : '#555' }}>{d.rides}</b> {d.rides === 1 ? 'ride' : 'rides'} · {d.seats} {d.seats === 1 ? 'seat' : 'seats'}
                              {d.today > 0 && <span style={{ color: '#4ade80' }}> · {d.today} today</span>}
                              <span style={{ color: '#666' }}> · {d.owners.size} {d.owners.size === 1 ? 'owner' : 'owners'}</span>
                            </div>
                          </div>
                        )
                      })}
                      <div style={{ fontSize: 10, color: '#555', marginTop: 8 }}>Tap a city to open its rides. "Active" = posted, not cancelled, not yet past.</div>
                    </div>
                  )
                })()}

                {/* Today's Activity */}
                <div style={{ background: '#1a1a1a', borderRadius: 14, padding: 16, border: '1px solid #222', marginBottom: 16 }}>
                  <div style={{ fontWeight: 700, marginBottom: 12, color: '#facc15' }}>📅 Today's Activity</div>
                  <div onClick={() => { setRideCity('all'); setRideFilter('upcoming'); switchTab('rides') }} style={{ display: 'flex', justifyContent: 'space-between', padding: '8px 0', borderBottom: '1px solid #222', cursor: 'pointer' }}>
                    <span style={{ color: '#888', fontSize: 13 }}>🚗 Rides leaving today</span>
                    <span style={{ fontWeight: 700 }}>{stats.todayRides} ›</span>
                  </div>
                  <div onClick={() => { setRideCity('all'); setRideFilter('bookings'); switchTab('rides') }} style={{ display: 'flex', justifyContent: 'space-between', padding: '8px 0', borderBottom: '1px solid #222', cursor: 'pointer' }}>
                    <span style={{ color: '#888', fontSize: 13 }}>🎫 Booking requests today</span>
                    <span style={{ fontWeight: 700 }}>{stats.todayBookings} ›</span>
                  </div>
                  <div onClick={() => { setRideCity('all'); setRideFilter('upcoming'); switchTab('rides') }} style={{ display: 'flex', justifyContent: 'space-between', padding: '8px 0', borderBottom: '1px solid #222', cursor: 'pointer' }}>
                    <span style={{ color: '#888', fontSize: 13 }}>🧑‍✈️ Active drivers</span>
                    <span style={{ fontWeight: 700 }}>{stats.activeDrivers} ›</span>
                  </div>
                  <div onClick={() => switchTab('pending')} style={{ display: 'flex', justifyContent: 'space-between', padding: '8px 0', borderBottom: '1px solid #222', cursor: 'pointer' }}>
                    <span style={{ color: '#888', fontSize: 13 }}>⏳ Requests awaiting owner approval</span>
                    <span style={{ fontWeight: 700, color: stats.pendingRequests > 0 ? '#f97316' : '#fff' }}>{stats.pendingRequests} ›</span>
                  </div>
                  <div onClick={() => switchTab('revenue')} style={{ display: 'flex', justifyContent: 'space-between', padding: '8px 0', cursor: 'pointer' }}>
                    <span style={{ color: '#888', fontSize: 13 }}>💰 Revenue today</span>
                    <span style={{ fontWeight: 700, color: stats.todayRevenue == null ? '#666' : '#16a34a' }}>{stats.todayRevenue == null ? '—' : `₹${money(stats.todayRevenue)}`}</span>
                  </div>
                </div>

                {/* Revenue Chart */}
                <div style={{ background: '#1a1a1a', borderRadius: 14, padding: 16, border: '1px solid #222', marginBottom: 16 }}>
                  <div onClick={() => switchTab('revenue')} style={{ fontWeight: 700, marginBottom: 16, color: '#facc15', cursor: 'pointer', display: 'flex', justifyContent: 'space-between' }}><span>📊 Real Revenue — Last 30 Days</span><span style={{ color: '#666', fontWeight: 400 }}>›</span></div>
                  {revenueError ? (
                    // A silent ₹0 hid this bug for weeks. If the numbers can't load, say so.
                    <div style={{ background: '#2a1a05', border: '1px solid #92400e', borderRadius: 10, padding: 12, fontSize: 12, color: '#fbbf24', lineHeight: 1.6 }}>
                      ⚠️ Revenue could not be loaded, so it is <b>not</b> ₹0 — it is unknown.<br />
                      Run <b>19_admin_revenue.sql</b> once in the Supabase SQL Editor, then reopen this page.
                      <div style={{ color: '#a16207', fontSize: 10, marginTop: 6, wordBreak: 'break-word' }}>{revenueError}</div>
                    </div>
                  ) : (() => {
                    const rc = revenueData.reduce((s, d) => s + d.recharge, 0)
                    const pr = revenueData.reduce((s, d) => s + d.pro, 0)
                    return (
                      <>
                        <RevenueBars days={revenueData} />
                        <div style={{ display: 'flex', justifyContent: 'space-between', marginTop: 6 }}>
                          <span style={{ fontSize: 9, color: '#444' }}>{revenueData[0]?.label}</span>
                          <span style={{ fontSize: 9, color: '#444' }}>{revenueData[revenueData.length - 1]?.label}</span>
                        </div>
                        <div style={{ textAlign: 'center', fontSize: 11, color: '#888', marginTop: 4 }}>
                          Total: <b style={{ color: '#facc15' }}>₹{money(rc + pr)}</b> in the last 30 days
                        </div>
                        <div style={{ display: 'flex', justifyContent: 'center', gap: 14, fontSize: 10, color: '#666', marginTop: 4 }}>
                          <span><span style={{ color: '#facc15' }}>■</span> Wallet recharges ₹{money(rc)}</span>
                          <span><span style={{ color: '#a855f7' }}>■</span> Pro ₹{money(pr)}</span>
                        </div>
                      </>
                    )
                  })()}
                </div>

                {/* Popular Routes */}
                <div style={{ background: '#1a1a1a', borderRadius: 14, padding: 16, border: '1px solid #222' }}>
                  <div style={{ fontWeight: 700, marginBottom: 12, color: '#facc15' }}>🗺️ Popular Routes</div>
                  {popularRoutes.length === 0 ? (
                    <div style={{ color: '#666', fontSize: 13 }}>No ride data yet</div>
                  ) : popularRoutes.map(([route, count], i) => (
                    <div key={route} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '8px 0', borderBottom: i < popularRoutes.length-1 ? '1px solid #222' : 'none' }}>
                      <div style={{ fontSize: 12, color: '#ccc' }}>
                        <span style={{ color: '#facc15', fontWeight: 700, marginRight: 8 }}>#{i+1}</span>{route}
                      </div>
                      <span style={{ background: '#222', padding: '3px 10px', borderRadius: 10, fontSize: 11, fontWeight: 700, color: '#facc15' }}>{count} {count === 1 ? 'ride' : 'rides'}</span>
                    </div>
                  ))}
                </div>
              </>
            )}

            {/* APPS TAB — feature grid */}
            {(tab === 'apps') && (
              <div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 8 }}>
                {[
                  ['health',    '🩺', 'Health',    healthSummary(health).short,  healthSummary(health).color],
                  ['users',     '👥', 'Users',     `${stats?.totalUsers ?? users.length} total`,    '#2563eb'],
                  ['suspicious','🛡️', 'Safety',    (suspiciousUsers.length + reports.length) > 0 ? `${suspiciousUsers.length + reports.length} to review` : 'Clean', '#ef4444'],
                  ['rides',     '🚗', 'Rides & Bookings', 'All rides + bookings',  '#d97706'],
                  ['pending',   '⏳', 'Pending Requests', stats?.pendingRequests ? `${stats.pendingRequests} waiting` : 'None waiting', '#f97316'],
                  ['notify',    '📢', 'Send Notification', 'Message users',       '#7c3aed'],
                  ['popup',     '🖼️', 'Home Popup', 'Image on Home screen',      '#ec4899'],
                  ['commutes',  '🗺️', 'Commutes',  'Where users travel',        '#14b8a6'],
                  ['feedback',  '💡', 'Feedback',  feedbackList.filter(f=>f.status==='open').length > 0 ? `${feedbackList.filter(f=>f.status==='open').length} new` : 'All done', '#16a34a'],
                  ['subs',      '⭐', 'Subscriptions', 'Pro members',           '#f59e0b'],
                  ['recharges', '💳', 'Recharges', 'Wallet top-ups',           '#22c55e'],
                  ['revenue',   '💰', 'Revenue',   'Earnings',                 '#facc15'],
                  ['cities',    '🏙️', 'Cities',    '6 cities',                 '#06b6d4'],
                  ['ratings',   '⭐', 'Ratings',   'Trust',                    '#f59e0b'],
                  ['referrals', '🎁', 'Referrals', 'Growth',                   '#a855f7'],
                  ['payouts',   '💸', 'Payouts',   'Driver earnings',          '#06b6d4'],
                  ['unpaid',    '🧾', 'Unpaid Fares', 'Owed on past rides',    '#ef4444'],
                  ['audit',     '📜', 'Audit Log', 'Admin actions',            '#64748b'],
                  ['version',   '⚙️', 'Version',   'App control',              '#6366f1'],
                ].map(([v, icon, label, sub, color]) => (
                  <button key={v} onClick={() => switchTab(v)} style={{
                    background: '#1a1a1a', border: `1px solid ${color}44`,
                    borderRadius: 12, padding: '16px 8px',
                    display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 6,
                    cursor: 'pointer',
                  }}>
                    <span style={{ fontSize: 26 }}>{icon}</span>
                    <span style={{ fontSize: 12, fontWeight: 800, color: '#fff' }}>{label}</span>
                    <span style={{ fontSize: 9, color: '#666', textAlign: 'center' }}>{sub}</span>
                  </button>
                ))}
              </div>
              <button onClick={cleanGhostUsers} style={{ width: '100%', background: '#1a0a0a', border: '1px solid #333', color: '#666', borderRadius: 10, padding: '10px', fontSize: 11, fontWeight: 700, cursor: 'pointer', marginTop: 12 }}>
                🧹 Clean Ghost Users (signed up but never completed onboarding)
              </button>
              </div>
            )}

            {/* USERS */}
            {tab === 'users' && (
              <div>
                {/* Search */}
                <div style={{ display: 'flex', gap: 8, marginBottom: 10, alignItems: 'center' }}>
                  <input value={search} onChange={e => setSearch(e.target.value)} placeholder="🔍 Search name, email or phone..."
                    style={{ flex: 1, padding: '10px 14px', borderRadius: 10, border: '1px solid #333', background: '#111', color: '#fff', fontSize: 13 }} />
                  {search && <button onClick={() => setSearch('')} style={{ background: 'none', border: 'none', color: '#666', fontSize: 18, cursor: 'pointer' }}>✕</button>}
                </div>

                {/* Filter + City dropdowns */}
                <div style={{ display: 'flex', gap: 8, marginBottom: 10, alignItems: 'center' }}>
                  <select value={userFilter} onChange={e => setUserFilter(e.target.value)} style={{ flex: 1, padding: '8px 10px', borderRadius: 8, border: '1px solid #333', background: '#111', color: '#fff', fontSize: 12, fontWeight: 600 }}>
                    {[
                      ['all', 'All users'],
                      ['owners', '🚗 Car owners'],
                      ['riders', '🙋 Co-riders'],
                      ['no_role', '❔ No role set'],
                      ['banned', '🚫 Banned'],
                      ['pro', '⭐ Pro'],
                      ['free', '🆓 Free'],
                      ['verified', '✓ Verified'],
                      ['active_today', '🟢 Active today'],
                      ['active_week', '👁 Active this week'],
                      ['active_month', '📅 Active this month'],
                      ['dormant', '😴 Dormant (30d+)'],
                      ['low_balance', '⚠️ Low balance'],
                      ['no_rides', '😴 No rides'],
                      ['referred', '🎁 Referred'],
                      ['ios', '🍎 iOS'],
                      ['android', '🤖 Android'],
                      ['desktop', '💻 Desktop'],
                      ['installed', '📲 Installed app'],
                      ['browser', '🌐 Browser only'],
                      ['unknown_platform', '❓ Unknown device'],
                    ].map(([f, label]) => <option key={f} value={f}>{label}</option>)}
                  </select>
                  <select value={userCity} onChange={e => setUserCity(e.target.value)} style={{ flex: 1, padding: '8px 10px', borderRadius: 8, border: '1px solid #333', background: '#111', color: '#fff', fontSize: 12, fontWeight: 600 }}>
                    <option value="all">🏙️ All cities</option>
                    {CITY_NAMES.map(c => <option key={c} value={c}>{c}</option>)}
                  </select>
                </div>
                {false && (
                <div style={{ display: 'none' }}>
                  {[
                    ['low_balance', '⚠️ Low balance'],
                    ['no_rides', '😴 No rides'],
                    ['referred', '🎁 Referred'],
                    ['ios', '🍎 iOS'],
                    ['android', '🤖 Android'],
                    ['desktop', '💻 Desktop'],
                    ['installed', '📲 Installed app'],
                    ['browser', '🌐 Browser only'],
                    ['unknown_platform', '❓ Unknown device'],
                  ].map(([f, label]) => (
                    <button key={f} onClick={() => setUserFilter(f)} style={{
                      padding: '6px 12px', borderRadius: 20, border: 'none', cursor: 'pointer', whiteSpace: 'nowrap', fontSize: 11, fontWeight: 700,
                      background: userFilter === f ? '#facc15' : '#1a1a1a', color: userFilter === f ? '#111' : '#666',
                    }}>{label}</button>
                  ))}
                </div>
                )}

                {/* Sort */}
                <div style={{ display: 'flex', gap: 8, marginBottom: 12, alignItems: 'center' }}>
                  <span style={{ fontSize: 11, color: '#555', flexShrink: 0 }}>Sort by:</span>
                  <select value={userSort} onChange={e => setUserSort(e.target.value)} style={{ flex: 1, padding: '7px 10px', borderRadius: 8, border: '1px solid #333', background: '#111', color: '#fff', fontSize: 12 }}>
                    <option value="joined_desc">Joined (newest first)</option>
                    <option value="joined_asc">Joined (oldest first)</option>
                    <option value="last_seen">Last active</option>
                    <option value="balance_desc">Balance (highest)</option>
                    <option value="balance_asc">Balance (lowest)</option>
                    <option value="rides_desc">Most rides given</option>
                    <option value="cancellations_desc">Most cancellations</option>
                    <option value="referrals_desc">Most referrals</option>
                  </select>
                </div>

                <div style={{ color: '#888', fontSize: 12, marginBottom: 12 }}>
                  {getFilteredSortedUsers().length} {search || userFilter !== 'all' ? 'results' : 'total users'}
                </div>

                {/* Active-users breakdown — real engagement signal (based on last_seen_at) */}
                <div style={{ display: 'flex', gap: 6, marginBottom: 10, flexWrap: 'wrap' }}>
                  {(() => {
                    const now = Date.now()
                    const a = { today: 0, week: 0, month: 0, dormant: 0 }
                    users.forEach(u => {
                      const t = u.last_seen_at ? new Date(u.last_seen_at).getTime() : 0
                      if (!t || now - t > 30 * 86400000) { a.dormant++; return }
                      if (now - t <= 86400000) a.today++
                      if (now - t <= 7 * 86400000) a.week++
                      a.month++
                    })
                    return [
                      ['active_today', '🟢 Today', a.today, '#22c55e'],
                      ['active_week', '👁 7 days', a.week, '#3b82f6'],
                      ['active_month', '📅 30 days', a.month, '#a855f7'],
                      ['dormant', '😴 Dormant', a.dormant, '#64748b'],
                    ].map(([f, label, n, color]) => (
                      <button key={f} onClick={() => setUserFilter(f)} style={{
                        flex: '1 1 22%', background: '#1a1a1a', border: `1px solid ${userFilter === f ? color : '#222'}`,
                        borderRadius: 10, padding: '8px 4px', cursor: 'pointer', textAlign: 'center',
                      }}>
                        <div style={{ fontSize: 16, fontWeight: 900, color }}>{n}</div>
                        <div style={{ fontSize: 9, color: '#888', marginTop: 2 }}>{label}</div>
                      </button>
                    ))
                  })()}
                </div>

                {/* Device breakdown — who needs which install instructions */}
                <div style={{ display: 'flex', gap: 6, marginBottom: 12, flexWrap: 'wrap' }}>
                  {(() => {
                    const c = { ios: 0, android: 0, desktop: 0, installed: 0, browser: 0, unknown: 0 }
                    users.forEach(u => {
                      if (!u.platform) { c.unknown++; return }
                      c[u.platform] = (c[u.platform] || 0) + 1
                      if (u.is_pwa) c.installed++; else c.browser++
                    })
                    return [
                      ['ios', '🍎', c.ios, '#a855f7'],
                      ['android', '🤖', c.android, '#22c55e'],
                      ['desktop', '💻', c.desktop, '#3b82f6'],
                      ['installed', '📲', c.installed, '#facc15'],
                      ['browser', '🌐', c.browser, '#f97316'],
                      ['unknown_platform', '❓', c.unknown, '#64748b'],
                    ].map(([f, icon, n, color]) => (
                      <button key={f} onClick={() => setUserFilter(f)} style={{
                        flex: '1 1 30%', background: '#1a1a1a', border: `1px solid ${userFilter === f ? color : '#222'}`,
                        borderRadius: 10, padding: '8px 6px', cursor: 'pointer', textAlign: 'center',
                      }}>
                        <div style={{ fontSize: 14 }}>{icon}</div>
                        <div style={{ fontSize: 16, fontWeight: 900, color }}>{n}</div>
                      </button>
                    ))
                  })()}
                </div>

                {getFilteredSortedUsers().map(u => (
                  <div key={u.id} onClick={() => setSelectedUser(u)} style={{ background: '#1a1a1a', borderRadius: 12, padding: 14, marginBottom: 10, border: '1px solid #222', cursor: 'pointer', display: 'flex', gap: 12, alignItems: 'center' }}>
                    <div style={{ width: 44, height: 44, borderRadius: '50%', background: '#333', color: '#facc15', display: 'flex', alignItems: 'center', justifyContent: 'center', fontWeight: 800, fontSize: 16, flexShrink: 0, overflow: 'hidden' }}>
                      {u.avatar_url ? <img src={u.avatar_url} style={{ width: '100%', height: '100%', objectFit: 'cover' }} /> : u.full_name?.[0]?.toUpperCase() || '?'}
                    </div>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                        <span style={{ fontWeight: 700, fontSize: 14 }}>{u.full_name || 'No name'}</span>
                        <span style={{ background: '#222', color: ROLE_META[u.role]?.color || '#777', fontSize: 9, padding: '2px 6px', borderRadius: 8, fontWeight: 700 }}>{ROLE_META[u.role]?.short || '— no role'}</span>
                        {u.banned && <span style={{ background: '#450a0a', color: '#fecaca', fontSize: 9, padding: '2px 5px', borderRadius: 8, fontWeight: 700 }}>🚫</span>}
                        {u.is_verified && <span style={{ background: '#1d4ed8', color: '#fff', fontSize: 9, padding: '2px 5px', borderRadius: 8, fontWeight: 700 }}>✓</span>}
                        {u.subscription_expires_at && new Date(u.subscription_expires_at) > new Date() && <span style={{ background: '#facc15', color: '#111', fontSize: 9, padding: '2px 5px', borderRadius: 8, fontWeight: 700 }}>⭐</span>}
                        {suspiciousUsers.find(s => s.id === u.id) && <span style={{ background: '#7f1d1d', color: '#fca5a5', fontSize: 9, padding: '2px 5px', borderRadius: 8, fontWeight: 700 }}>⚠️</span>}
                      </div>
                      <div style={{ color: '#555', fontSize: 11, marginTop: 2 }}>{u.phone} · 🏙️ {u.city || 'Hyderabad'}</div>
                      <div style={{ display: 'flex', gap: 8, marginTop: 4, alignItems: 'center' }}>
                        <span style={{ color: '#16a34a', fontSize: 12, fontWeight: 700 }}>₹{Math.round((wallets[u.id] || 0) / 100)}</span>
                        <span style={{ color: '#555', fontSize: 11 }}>🚗 {u.total_rides_given || 0} · 🙋 {u.total_rides_taken || 0}</span>
                        <span style={{ color: '#555', fontSize: 11, marginLeft: 'auto' }}>
                          {u.last_seen_at
                            ? `👁 ${new Date(u.last_seen_at).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}`
                            : `📅 ${new Date(u.created_at).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}`}
                        </span>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}

            {/* SUSPICIOUS */}
            {tab === 'suspicious' && (
              <div>
                {/* Safety tab = Fraud detection + Reported messages, toggled */}
                <div style={{ display: 'flex', gap: 6, marginBottom: 14 }}>
                  {[['fraud',`⚠️ Fraud${suspiciousUsers.length?` (${suspiciousUsers.length})`:''}`],['reports',`🚨 Reports${reports.length?` (${reports.length})`:''}`]].map(([v,l]) => (
                    <button key={v} onClick={() => setSafetyView(v)} style={{
                      flex: 1, padding: '8px 0', borderRadius: 8, border: 'none', cursor: 'pointer',
                      background: safetyView === v ? '#facc15' : '#1a1a1a',
                      color: safetyView === v ? '#111' : '#888', fontSize: 12, fontWeight: 700,
                    }}>{l}</button>
                  ))}
                </div>
                {safetyView === 'fraud' && (<>
                <div style={{ background: '#2a0a0a', borderRadius: 12, padding: 14, marginBottom: 16, border: '1px solid #7f1d1d' }}>
                  <div style={{ fontWeight: 700, color: '#fca5a5', marginBottom: 8 }}>⚠️ Fraud Detection</div>
                  <div style={{ fontSize: 12, color: '#888', lineHeight: 1.6 }}>
                    Flagging users with: 4+ cancellations, duplicate phone numbers, or unusually high wallet with zero rides.
                  </div>
                </div>
                {suspiciousUsers.length === 0 ? (
                  <div style={{ textAlign: 'center', padding: 40, color: '#4ade80', fontSize: 20 }}>
                    ✅ No suspicious users detected
                  </div>
                ) : suspiciousUsers.map(u => (
                  <div key={u.id} onClick={() => setSelectedUser(u)} style={{ background: '#1a1a1a', borderRadius: 12, padding: 14, marginBottom: 10, border: '1px solid #7f1d1d', cursor: 'pointer' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
                      <div>
                        <div style={{ fontWeight: 700, fontSize: 14 }}>{u.full_name || 'No name'}</div>
                        <div style={{ color: '#666', fontSize: 12, marginTop: 2 }}>{u.phone} · {u.email?.slice(0,25)}</div>
                      </div>
                      <span style={{ fontSize: 11, color: '#f87171', background: '#3b0000', padding: '3px 8px', borderRadius: 8 }}>Tap to action</span>
                    </div>
                    <div style={{ marginTop: 8 }}>
                      {u.flags.map(f => (
                        <div key={f} style={{ fontSize: 12, color: '#fca5a5', marginTop: 4 }}>• {f}</div>
                      ))}
                    </div>
                  </div>
                ))}
                </>)}
              </div>
            )}

            {/* RIDES */}
            {tab === 'rides' && (
              <div>
                {/* One tab for Rides + Bookings, segregated by filter */}
                <div style={{ display: 'flex', gap: 6, marginBottom: 12, flexWrap: 'wrap' }}>
                  {[['all','All rides'],['upcoming','🟢 Upcoming'],['past','Past'],['bookings','🎫 Bookings']].map(([v,l]) => (
                    <button key={v} onClick={() => setRideFilter(v)} style={{
                      flex: '1 1 auto', padding: '7px 10px', borderRadius: 8, border: 'none', cursor: 'pointer',
                      background: rideFilter === v ? '#facc15' : '#1a1a1a',
                      color: rideFilter === v ? '#111' : '#888', fontSize: 12, fontWeight: 700, whiteSpace: 'nowrap',
                    }}>{l}</button>
                  ))}
                </div>
                <select value={rideCity} onChange={e => setRideCity(e.target.value)} style={{ width: '100%', padding: '8px 10px', borderRadius: 8, border: '1px solid #333', background: '#111', color: '#fff', fontSize: 12, fontWeight: 600, marginBottom: 12 }}>
                  <option value="all">🏙️ All cities</option>
                  {CITY_NAMES.map(c => <option key={c} value={c}>{c}</option>)}
                </select>

                {/* Bookings view — shows every booking, tappable to its ride */}
                {rideFilter === 'bookings' ? (
                  <div>
                    {(() => {
                    const cityBookings = bookings.filter(b => {
                      if (rideCity === 'all') return true
                      const pr = rides.find(r => r.id === b.ride_id)
                      return pr && (pr.city || 'Hyderabad') === rideCity
                    })
                    return (<>
                    <div style={{ color: '#888', fontSize: 12, marginBottom: 12 }}>{cityBookings.length} bookings · tap to see the ride</div>
                    {cityBookings.map(b => {
                      const parentRide = rides.find(r => r.id === b.ride_id)
                      return (
                        <div key={b.id} onClick={() => parentRide && setSelectedRide(parentRide)}
                          style={{ background: '#1a1a1a', borderRadius: 12, padding: 14, marginBottom: 10, border: '1px solid #222', cursor: parentRide ? 'pointer' : 'default' }}>
                          <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                            <div style={{ minWidth: 0 }}>
                              <div style={{ fontWeight: 700, fontSize: 13 }}>🎫 {b.profiles?.full_name || 'Unknown'} <span style={{ color: '#666', fontWeight: 400 }}>booked</span></div>
                              {parentRide && <div style={{ color: '#93c5fd', fontSize: 12, marginTop: 3 }}>{parentRide.from_location} → {parentRide.to_location}</div>}
                              <div style={{ color: '#666', fontSize: 11, marginTop: 3 }}>Paid ₹{b.total_paid} · Owner gets ₹{b.driver_receives}</div>
                              <div style={{ color: '#555', fontSize: 11, marginTop: 2 }}>{new Date(b.created_at).toLocaleDateString('en-IN', { day:'numeric', month:'short' })} · payment: {b.payment_status || 'pending'}</div>
                            </div>
                            <span style={{ fontSize: 10, fontWeight: 700, padding: '2px 8px', borderRadius: 10, height: 'fit-content', background: bookingBadge(b.status).bg, color: bookingBadge(b.status).color }}>● {b.status}</span>
                          </div>
                        </div>
                      )
                    })}
                    </>)
                    })()}
                  </div>
                ) : (() => {
                  const istNow = new Date(Date.now() + 5.5 * 3600000)
                  const todayIST = istNow.toISOString().split('T')[0]
                  const nowTime = istNow.toISOString().slice(11, 16) // HH:MM in IST
                  let visible = rides
                    .filter(r => !r.from_location?.startsWith('TEST_'))
                    .filter(r => rideCity === 'all' || (r.city || 'Hyderabad') === rideCity)
                    .filter(r => {
                      if (rideFilter === 'upcoming') {
                        if (!['active','full'].includes(r.status)) return false
                        if (r.ride_date > todayIST) return true          // future day
                        if (r.ride_date === todayIST) return (r.ride_time || '') >= nowTime // today, not yet passed
                        return false                                      // past day
                      }
                      if (rideFilter === 'past') return r.ride_date < todayIST || ['completed','cancelled'].includes(r.status)
                      return true
                    })
                  // Upcoming → soonest first. Past → most recent first.
                  // All → also chronological (upcoming first, then past).
                  if (rideFilter === 'upcoming') {
                    visible = [...visible].sort((a, b) =>
                      (a.ride_date + (a.ride_time || '')).localeCompare(b.ride_date + (b.ride_time || '')))
                  } else if (rideFilter === 'past') {
                    visible = [...visible].sort((a, b) =>
                      (b.ride_date + (b.ride_time || '')).localeCompare(a.ride_date + (a.ride_time || '')))
                  } else {
                    // All: upcoming rides first (soonest→latest), then past (recent→old)
                    const todayKey = todayIST + nowTime
                    visible = [...visible].sort((a, b) => {
                      const ka = a.ride_date + (a.ride_time || ''), kb = b.ride_date + (b.ride_time || '')
                      const aUp = ka >= todayKey, bUp = kb >= todayKey
                      if (aUp && bUp) return ka.localeCompare(kb)      // both upcoming: soonest first
                      if (!aUp && !bUp) return kb.localeCompare(ka)    // both past: recent first
                      return aUp ? -1 : 1                              // upcoming before past
                    })
                  }
                  return (
                    <>
                      <div style={{ color: '#888', fontSize: 12, marginBottom: 12 }}>{visible.length} rides</div>
                      {visible.map(r => (
                        <div key={r.id} onClick={() => setSelectedRide(r)} style={{ background: '#1a1a1a', borderRadius: 12, padding: 14, marginBottom: 10, border: '1px solid #222', cursor: 'pointer' }}>
                          <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                            <div>
                              <div style={{ fontWeight: 700, fontSize: 13 }}>{r.from_location} → {r.to_location}</div>
                              <div style={{ color: '#666', fontSize: 12, marginTop: 3 }}>{r.profiles?.full_name} · {formatDate(r.ride_date)} · {formatTime(r.ride_time)}</div>
                              <div style={{ color: '#555', fontSize: 11, marginTop: 2 }}>₹{r.fare} · {r.seats_available}/{r.seats_total} seats · {r.ride_type}</div>
                            </div>
                            <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 6 }}>
                              <span style={{ fontSize: 10, fontWeight: 700, padding: '2px 8px', borderRadius: 10, background: r.status === 'active' ? '#052e16' : r.status === 'full' ? '#1e3a5f' : '#3b0764', color: r.status === 'active' ? '#22c55e' : r.status === 'full' ? '#60a5fa' : '#c084fc' }}>● {r.status}</span>
                              {['active','full'].includes(r.status) && (
                                <button onClick={(e) => { e.stopPropagation(); shareRideAdmin(r) }} style={{ padding: '4px 10px', background: '#16a34a', color: '#fff', border: 'none', borderRadius: 6, fontSize: 10, fontWeight: 700, cursor: 'pointer' }}>📲 Share</button>
                              )}
                              {r.status === 'active' && <button onClick={(e) => { e.stopPropagation(); cancelRideAdmin(r.id) }} style={{ padding: '4px 8px', background: '#3b0764', color: '#f0abfc', border: 'none', borderRadius: 6, fontSize: 10, cursor: 'pointer' }}>Cancel</button>}
                            </div>
                          </div>
                        </div>
                      ))}
                    </>
                  )
                })()}
              </div>
            )}

            {/* BOOKINGS */}
            {tab === 'bookings' && (
              <div>
                <div style={{ color: '#888', fontSize: 12, marginBottom: 12 }}>{bookings.length} recent bookings · tap to see the ride</div>
                {bookings.map(b => {
                  const parentRide = rides.find(r => r.id === b.ride_id)
                  return (
                    <div key={b.id} onClick={() => parentRide && setSelectedRide(parentRide)}
                      style={{ background: '#1a1a1a', borderRadius: 12, padding: 14, marginBottom: 10, border: '1px solid #222', cursor: parentRide ? 'pointer' : 'default' }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                        <div style={{ minWidth: 0 }}>
                          <div style={{ fontWeight: 700, fontSize: 13 }}>🎫 {b.profiles?.full_name || 'Unknown'} <span style={{ color: '#666', fontWeight: 400 }}>booked</span></div>
                          {parentRide && <div style={{ color: '#93c5fd', fontSize: 12, marginTop: 3 }}>{parentRide.from_location} → {parentRide.to_location}</div>}
                          <div style={{ color: '#666', fontSize: 11, marginTop: 3 }}>Paid ₹{b.total_paid} · Owner gets ₹{b.driver_receives}</div>
                          <div style={{ color: '#555', fontSize: 11, marginTop: 2 }}>{new Date(b.created_at).toLocaleDateString('en-IN', { day:'numeric', month:'short' })} · payment: {b.payment_status || 'pending'}</div>
                        </div>
                        <span style={{ fontSize: 10, fontWeight: 700, padding: '2px 8px', borderRadius: 10, height: 'fit-content', background: bookingBadge(b.status).bg, color: bookingBadge(b.status).color }}>● {b.status}</span>
                      </div>
                    </div>
                  )
                })}
              </div>
            )}

            {/* BROADCAST */}
            {tab === 'broadcast' && (
              <div>
                <div style={{ background: '#111827', borderRadius: 14, padding: 16, border: '1px solid #1f2937', marginBottom: 16 }}>
                  <div style={{ fontWeight: 700, color: '#facc15', marginBottom: 4 }}>📢 Broadcast to All Users</div>
                  <div style={{ fontSize: 12, color: '#666' }}>Sends a push notification to all {stats?.totalUsers} users</div>
                </div>

                {/* Templates */}
                <div style={{ marginBottom: 16 }}>
                  <div style={{ fontSize: 12, color: '#888', marginBottom: 8 }}>Quick Templates:</div>
                  {BROADCAST_TEMPLATES.map(t => (
                    <div key={t.title} onClick={() => { setBroadcastTitle(t.title); setBroadcastMsg(t.msg) }} style={{ background: '#1a1a1a', borderRadius: 10, padding: '10px 14px', marginBottom: 8, cursor: 'pointer', border: broadcastTitle === t.title ? '1px solid #facc15' : '1px solid #222' }}>
                      <div style={{ fontWeight: 700, fontSize: 13 }}>{t.title}</div>
                      <div style={{ color: '#666', fontSize: 11, marginTop: 3 }}>{t.msg.slice(0, 60)}...</div>
                    </div>
                  ))}
                </div>

                {/* Custom message */}
                <div style={{ background: '#1a1a1a', borderRadius: 14, padding: 16, border: '1px solid #333' }}>
                  <div style={{ fontSize: 12, color: '#888', marginBottom: 8 }}>Or write custom message:</div>
                  <input value={broadcastTitle} onChange={e => setBroadcastTitle(e.target.value)} placeholder="Notification title..."
                    style={{ width: '100%', padding: '10px 12px', borderRadius: 8, border: '1px solid #333', background: '#111', color: '#fff', fontSize: 13, marginBottom: 10, boxSizing: 'border-box' }} />
                  <textarea value={broadcastMsg} onChange={e => setBroadcastMsg(e.target.value)} placeholder="Message body..."
                    rows={4} style={{ width: '100%', padding: '10px 12px', borderRadius: 8, border: '1px solid #333', background: '#111', color: '#fff', fontSize: 13, marginBottom: 12, boxSizing: 'border-box', resize: 'vertical' }} />

                  {broadcastSent !== null && (
                    <div style={{ background: '#052e16', borderRadius: 8, padding: '10px 14px', marginBottom: 12, color: '#4ade80', fontSize: 13, fontWeight: 700 }}>
                      ✅ Sent to {broadcastSent} users!
                    </div>
                  )}

                  <button onClick={handleBroadcast} disabled={broadcastLoading || !broadcastTitle || !broadcastMsg} style={{
                    width: '100%', padding: 14, borderRadius: 12, border: 'none', cursor: 'pointer', fontWeight: 800, fontSize: 15,
                    background: (!broadcastTitle || !broadcastMsg) ? '#333' : '#facc15', color: '#111',
                  }}>
                    {broadcastLoading ? 'Sending...' : `📢 Send to All ${stats?.totalUsers} Users`}
                  </button>
                </div>
              </div>
            )}

            {/* REPORTS */}
            {(tab === 'reports' || (tab === 'suspicious' && safetyView === 'reports')) && (
              <div>
                <div style={{ background: '#2a0a0a', borderRadius: 12, padding: 14, marginBottom: 16, border: '1px solid #7f1d1d' }}>
                  <div style={{ fontWeight: 700, color: '#fca5a5', marginBottom: 4 }}>🚨 Reported Messages</div>
                  <div style={{ fontSize: 12, color: '#888' }}>
                    Users flagged these messages for sharing phone numbers or contact info.
                    You can warn or delete the offending user's account.
                  </div>
                </div>

                {reports.length === 0 ? (
                  <div style={{ textAlign: 'center', padding: 40, color: '#4ade80', fontSize: 20 }}>
                    ✅ No reports pending
                  </div>
                ) : reports.map(r => {
                  const offender = users.find(u => {
                    // Find user who sent this message via booking
                    return false // we'll show booking ID for now
                  })
                  return (
                    <div key={r.id} style={{ background: '#1a1a1a', borderRadius: 12, padding: 14, marginBottom: 10, border: '1px solid #7f1d1d' }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 8 }}>
                        <div style={{ fontSize: 11, color: '#666' }}>
                          Reported by: <span style={{ color: '#fca5a5' }}>{r.reporter?.full_name || 'Unknown'}</span>
                        </div>
                        <div style={{ fontSize: 10, color: '#555' }}>
                          {new Date(r.created_at).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}
                        </div>
                      </div>

                      <div style={{ background: '#2a0a0a', borderRadius: 8, padding: '10px 12px', marginBottom: 10, border: '1px solid #450a0a' }}>
                        <div style={{ fontSize: 11, color: '#888', marginBottom: 4 }}>Reported message:</div>
                        <div style={{ fontSize: 13, color: '#fca5a5' }}>"{r.message_text}"</div>
                      </div>

                      <div style={{ fontSize: 11, color: '#555', marginBottom: 10 }}>
                        Booking ID: {r.booking_id?.slice(0, 8)}...
                      </div>

                      <div style={{ display: 'flex', gap: 8 }}>
                        <button onClick={async () => {
                          // Warn user — send notification to all in this booking
                          const { data: booking } = await supabase.from('bookings').select('rider_id, rides(driver_id)').eq('id', r.booking_id).single()
                          const userIds = [booking?.rider_id, booking?.rides?.driver_id].filter(Boolean)
                          for (const uid of userIds) {
                            await supabase.from('notifications').insert({
                              user_id: uid,
                              title: '⚠️ Account Warning',
                              message: 'Sharing phone numbers or contact info in chat violates our terms. Repeated violations will result in account deletion.',
                              type: 'booking', is_read: false,
                            })
                          }
                          await supabase.from('reported_messages').update({ resolved: true }).eq('id', r.id)
                          logAdmin('warn_users', r.booking_id, { context: 'reported_message' })
                          setReports(prev => prev.filter(x => x.id !== r.id))
                          alert('⚠️ Warning sent to both users in this booking.')
                        }} style={{ flex: 1, padding: '10px', background: '#78350f', color: '#fed7aa', border: 'none', borderRadius: 10, cursor: 'pointer', fontWeight: 700, fontSize: 12 }}>
                          ⚠️ Warn Both Users
                        </button>
                        <button onClick={async () => {
                          await supabase.from('reported_messages').update({ resolved: true }).eq('id', r.id)
                          setReports(prev => prev.filter(x => x.id !== r.id))
                        }} style={{ flex: 1, padding: '10px', background: '#222', color: '#888', border: '1px solid #333', borderRadius: 10, cursor: 'pointer', fontWeight: 700, fontSize: 12 }}>
                          ✓ Dismiss
                        </button>
                      </div>
                    </div>
                  )
                })}
              </div>
            )}
            {/* FEEDBACK */}
            {tab === 'feedback' && (
              <div>
                <div style={{ background: '#1a1200', borderRadius: 12, padding: 14, marginBottom: 16, border: '1px solid #2a1f00' }}>
                  <div style={{ fontWeight: 700, color: '#facc15', marginBottom: 4 }}>💡 User Feedback & Suggestions</div>
                  <div style={{ fontSize: 12, color: '#888' }}>
                    {feedbackList.filter(f => f.status === 'open').length} pending · {feedbackList.filter(f => f.status === 'replied').length} replied · {feedbackList.length} total
                  </div>
                </div>

                {/* Filter bar */}
                <div style={{ display: 'flex', gap: 8, marginBottom: 14, overflowX: 'auto' }}>
                  {['all', 'open', 'replied', 'suggestion', 'bug', 'feature'].map(f => (
                    <button key={f} style={{
                      padding: '5px 12px', borderRadius: 20, border: 'none', cursor: 'pointer',
                      fontSize: 11, fontWeight: 700, whiteSpace: 'nowrap',
                      background: '#1a1a1a', color: '#888',
                    }}>
                      {f.charAt(0).toUpperCase() + f.slice(1)}
                    </button>
                  ))}
                </div>

                {feedbackList.length === 0 ? (
                  <div style={{ textAlign: 'center', padding: 40, color: '#555' }}>No feedback yet</div>
                ) : feedbackList.map(fb => {
                  const typeEmoji = { suggestion: '💡', bug: '🐛', feature: '🚀', other: '💬' }[fb.type] || '💬'
                  return (
                    <div key={fb.id} style={{ background: '#1a1a1a', borderRadius: 14, padding: 16, marginBottom: 12, border: fb.status === 'open' ? '1px solid #2a2a2a' : '1px solid #052e16' }}>
                      {/* User info */}
                      <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 10 }}>
                        <div style={{ width: 36, height: 36, borderRadius: '50%', background: '#333', overflow: 'hidden', flexShrink: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', fontWeight: 700, color: '#facc15', fontSize: 14 }}>
                          {fb.profiles?.avatar_url ? <img src={fb.profiles.avatar_url} style={{ width: '100%', height: '100%', objectFit: 'cover' }} /> : fb.profiles?.full_name?.[0]?.toUpperCase() || '?'}
                        </div>
                        <div style={{ flex: 1 }}>
                          <div style={{ fontWeight: 700, fontSize: 14, color: '#fff' }}>{fb.profiles?.full_name || 'Unknown'}</div>
                          <div style={{ fontSize: 11, color: '#555' }}>{fb.profiles?.email?.slice(0, 30)}</div>
                        </div>
                        <div style={{ textAlign: 'right' }}>
                          <div style={{ fontSize: 11, color: '#666' }}>{typeEmoji} {fb.type}</div>
                          <div style={{ fontSize: 10, color: '#555', marginTop: 2 }}>
                            {new Date(fb.created_at).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}
                          </div>
                        </div>
                      </div>

                      {/* Message */}
                      <div style={{ background: '#111', borderRadius: 10, padding: '10px 12px', marginBottom: 10, fontSize: 14, color: '#ccc', lineHeight: 1.5 }}>
                        {fb.message}
                      </div>

                      {/* Admin reply shown */}
                      {fb.admin_reply && (
                        <div style={{ background: '#052e16', borderRadius: 10, padding: '10px 12px', marginBottom: 10, border: '1px solid #166534' }}>
                          <div style={{ fontSize: 11, color: '#4ade80', fontWeight: 700, marginBottom: 4 }}>Your reply:</div>
                          <div style={{ fontSize: 13, color: '#86efac' }}>{fb.admin_reply}</div>
                        </div>
                      )}

                      {/* Reply input */}
                      {replyingTo === fb.id ? (
                        <div>
                          <textarea
                            value={replyText[fb.id] || ''}
                            onChange={e => setReplyText(prev => ({ ...prev, [fb.id]: e.target.value }))}
                            placeholder="Write your reply..."
                            rows={3}
                            style={{ width: '100%', padding: '10px', background: '#222', border: '1px solid #333', color: '#fff', borderRadius: 8, fontSize: 13, fontFamily: 'inherit', resize: 'none', outline: 'none', boxSizing: 'border-box', marginBottom: 8 }}
                          />
                          <div style={{ display: 'flex', gap: 8 }}>
                            <button onClick={async () => {
                              const reply = replyText[fb.id]?.trim()
                              if (!reply) return
                              await supabase.from('feedback').update({
                                admin_reply: reply,
                                status: 'replied',
                                replied_at: new Date().toISOString(),
                              }).eq('id', fb.id)
                              // Notify user
                              await supabase.from('notifications').insert({
                                user_id: fb.user_id,
                                title: '💡 Team replied to your suggestion!',
                                message: reply.slice(0, 80),
                                type: 'booking', is_read: false,
                              })
                              setReplyingTo(null)
                              setReplyText(prev => ({ ...prev, [fb.id]: '' }))
                              setFeedbackList(prev => prev.map(f => f.id === fb.id ? { ...f, admin_reply: reply, status: 'replied', replied_at: new Date().toISOString() } : f))
                            }} style={{ flex: 1, padding: '9px', background: '#16a34a', color: '#fff', border: 'none', borderRadius: 8, fontWeight: 700, fontSize: 13, cursor: 'pointer' }}>
                              ✅ Send Reply
                            </button>
                            <button onClick={() => setReplyingTo(null)} style={{ padding: '9px 14px', background: '#222', color: '#888', border: '1px solid #333', borderRadius: 8, cursor: 'pointer', fontSize: 13 }}>
                              Cancel
                            </button>
                          </div>
                        </div>
                      ) : (
                        <div style={{ display: 'flex', gap: 8 }}>
                          <button onClick={() => setReplyingTo(fb.id)} style={{
                            flex: 1, padding: '9px', background: '#1e3a5f', color: '#60a5fa',
                            border: '1px solid #1e40af', borderRadius: 8, fontSize: 12, fontWeight: 700, cursor: 'pointer',
                          }}>
                            {fb.admin_reply ? '✏️ Edit Reply' : '💬 Reply'}
                          </button>
                          <button onClick={async () => {
                            await supabase.from('feedback').update({ status: 'closed' }).eq('id', fb.id)
                            setFeedbackList(prev => prev.map(f => f.id === fb.id ? { ...f, status: 'closed' } : f))
                          }} style={{
                            padding: '9px 12px', background: '#222', color: '#555',
                            border: '1px solid #333', borderRadius: 8, fontSize: 11, cursor: 'pointer',
                          }}>
                            ✓ Close
                          </button>
                        </div>
                      )}
                    </div>
                  )
                })}
              </div>
            )}
            {/* ── REVENUE DASHBOARD ── */}
            {tab === 'revenue' && (
              <RevenueTab supabase={supabase} />
            )}

            {tab === 'recharges' && (
              <RechargesTab supabase={supabase} />
            )}

            {/* ── CITY ANALYTICS ── */}
            {tab === 'cities' && (
              <CityAnalyticsTab supabase={supabase} />
            )}

            {/* ── RATINGS MONITOR ── */}
            {tab === 'ratings' && (
              <RatingsTab supabase={supabase} />
            )}

            {/* ── HEALTH: data checks + errors from users' phones ── */}
            {tab === 'health' && (
              <HealthTab supabase={supabase} />
            )}

            {/* ── REFERRAL TRACKER ── */}
            {tab === 'referrals' && (
              <ReferralsTab supabase={supabase} users={users} />
            )}

            {/* ── NOTIFICATION CENTER ── */}
            {tab === 'notify' && (
              <NotifyTab supabase={supabase} users={users} />
            )}

            {/* ── SUBSCRIPTIONS ── */}
            {tab === 'subs' && (
              <SubscriptionsTab supabase={supabase} />
            )}

            {/* ── LIVE RIDES ── */}
            {tab === 'live' && (
              <LiveRidesTab supabase={supabase} />
            )}

            {/* ── PAYOUTS ── */}
            {tab === 'payouts' && (
              <PayoutsTab supabase={supabase} />
            )}

            {/* ── PENDING REQUESTS ── */}
            {tab === 'pending' && (
              <PendingBookingsTab supabase={supabase} />
            )}

            {/* ── HOME POPUP ── */}
            {tab === 'popup' && (
              <HomePopupTab supabase={supabase} />
            )}

            {/* ── COMMUTES ── */}
            {tab === 'commutes' && (
              <CommutesTab supabase={supabase} users={users} />
            )}

            {/* ── UNPAID FARES ── */}
            {tab === 'unpaid' && (
              <UnpaidFaresTab supabase={supabase} />
            )}

            {/* ── AUDIT LOG ── */}
            {tab === 'audit' && (
              <AuditLogTab supabase={supabase} users={users} />
            )}

            {/* ── APP VERSION ── */}
            {tab === 'version' && (
              <AppVersionTab supabase={supabase} />
            )}
          </>
        )}
      </div>
    </div>

    {/* User detail panel */}
    {selectedUser && <UserDetailPanel u={selectedUser} />}
    {selectedRide && <RideDetailPanel ride={selectedRide} supabase={supabase} onClose={() => setSelectedRide(null)} />}

    {/* Photo viewer */}
    {viewAdminPhoto && (
      <div onClick={() => setViewAdminPhoto(null)} style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.92)', zIndex: 9999, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
        <img src={viewAdminPhoto} alt="avatar" style={{ maxWidth: '88vw', maxHeight: '80vh', borderRadius: 16, objectFit: 'contain' }} />
        <button onClick={() => setViewAdminPhoto(null)} style={{ position: 'absolute', top: 20, right: 20, background: 'rgba(255,255,255,0.15)', border: 'none', color: '#fff', fontSize: 24, width: 44, height: 44, borderRadius: '50%', cursor: 'pointer' }}>✕</button>
      </div>
    )}
  </>
  )
}

// ── REVENUE DASHBOARD ──
// Shows a ride's full booking detail: who booked, seats, payment status, contact.
function RideDetailPanel({ ride, supabase, onClose }) {
  const [bookings, setBookings] = useState(null)

  useEffect(() => {
    if (!ride?.id) return
    supabase.from('bookings')
      .select('*, profiles:rider_id(full_name, phone, email)')
      .eq('ride_id', ride.id)
      .order('created_at', { ascending: false })
      .then(({ data }) => setBookings(data || []))
  }, [ride?.id])

  const fmtDate = d => d ? new Date(d).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '—'
  const payColor = { paid: '#4ade80', pending: '#fbbf24', failed: '#f87171', refunded: '#a78bfa' }
  const statusColor = { confirmed: '#4ade80', cancelled: '#f87171', completed: '#60a5fa' }

  return (
    <div onClick={onClose} style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.85)', zIndex: 200, display: 'flex', alignItems: 'flex-end' }}>
      <div onClick={e => e.stopPropagation()} style={{ background: '#111', borderRadius: '20px 20px 0 0', padding: 20, width: '100%', maxWidth: 480, margin: '0 auto', maxHeight: '90vh', overflowY: 'auto' }}>
        <div style={{ width: 40, height: 4, background: '#333', borderRadius: 2, margin: '0 auto 16px' }} />

        {/* Ride summary */}
        <div style={{ fontSize: 16, fontWeight: 800, color: '#fff', marginBottom: 4 }}>{ride.from_location} → {ride.to_location}</div>
        <div style={{ fontSize: 12, color: '#888', marginBottom: 3 }}>Driver: {ride.profiles?.full_name || '—'}</div>
        <div style={{ fontSize: 12, color: '#888', marginBottom: 3 }}>{formatDate(ride.ride_date)} · {formatTime(ride.ride_time)} · ₹{ride.fare}</div>
        <div style={{ fontSize: 12, color: '#888', marginBottom: 14 }}>
          Seats: {ride.seats_available}/{ride.seats_total} available · <span style={{ color: statusColor[ride.status] || '#888' }}>● {ride.status}</span>
        </div>
        <PickupPoints ride={ride} dark />
        {ride.route_description && <div style={{ fontSize: 11, color: '#666', background: '#1a1a1a', borderRadius: 8, padding: '8px 10px', marginBottom: 14 }}>🛣️ {ride.route_description}</div>}

        {/* Bookings */}
        <div style={{ fontSize: 13, fontWeight: 800, color: '#facc15', marginBottom: 8 }}>
          🎫 Bookings {bookings ? `(${bookings.length})` : ''}
        </div>
        {bookings === null ? (
          <div style={{ color: '#666', fontSize: 12, padding: 10 }}>Loading…</div>
        ) : bookings.length === 0 ? (
          <div style={{ color: '#666', fontSize: 12, padding: 20, textAlign: 'center' }}>No bookings on this ride yet</div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {bookings.map(b => (
              <div key={b.id} style={{ background: '#1a1a1a', border: '1px solid #222', borderRadius: 10, padding: 12 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 6 }}>
                  <div>
                    <div style={{ fontSize: 13, fontWeight: 700, color: '#fff' }}>{b.profiles?.full_name || 'Unknown'}</div>
                    <div style={{ fontSize: 11, color: '#888' }}>{b.profiles?.phone || '—'}</div>
                  </div>
                  <div style={{ textAlign: 'right' }}>
                    <div style={{ fontSize: 10, fontWeight: 700, color: statusColor[b.status] || '#888' }}>● {b.status}</div>
                    <div style={{ fontSize: 10, fontWeight: 700, color: payColor[b.payment_status] || '#888', marginTop: 2 }}>💰 {b.payment_status}</div>
                  </div>
                </div>
                <div style={{ display: 'flex', gap: 12, fontSize: 11, color: '#666', flexWrap: 'wrap' }}>
                  <span>💺 {b.seats_booked} seat{b.seats_booked > 1 ? 's' : ''}</span>
                  <span>💵 ₹{b.ride_fare || ride.fare} fare</span>
                  <span>📅 {fmtDate(b.created_at)}</span>
                </div>
              </div>
            ))}
          </div>
        )}

        <button onClick={onClose} style={{ width: '100%', marginTop: 16, padding: 10, background: 'none', border: '1px solid #333', borderRadius: 10, color: '#666', fontSize: 13, cursor: 'pointer' }}>
          Close
        </button>
      </div>
    </div>
  )
}

function RevenueTab({ supabase }) {
  const [data, setData] = useState(null)
  useEffect(() => { load() }, [])
  async function load() {
    // REAL revenue = money Razorpay actually captured: wallet recharges + Pro subscriptions.
    // Added up in the database (19_admin_revenue.sql). The old version summed wallet_transactions.amount
    // in the browser: Pro rows are ₹0 markers (price lives in the Razorpay ledger) so Pro always read ₹0,
    // and the API's 1,000-row limit cut off the newest rows.
    // Platform fees (booking_fee/posting_fee) = engagement metric, mostly from bonus money.
    const [ovRes, proSubs] = await Promise.all([
      supabase.rpc('admin_overview_stats'),
      supabase.from('profiles').select('id')
        .not('subscription_expires_at','is',null).gt('subscription_expires_at', new Date().toISOString()),
    ])
    if (ovRes.error || !ovRes.data) { setData({ error: ovRes.error?.message || 'No data returned' }); return }

    const r = ovRes.data.rev
    const RAZ_RATE = 0.0236 // Razorpay ~2% + 18% GST on that
    const recharges = rupees(r.recharge_all)
    const subscriptions = rupees(r.pro_all)
    const realAll = recharges + subscriptions
    setData({
      realAll, realNet: realAll * (1 - RAZ_RATE),
      real30: rupees(r.recharge_30d + r.pro_30d), real7: rupees(r.recharge_7d + r.pro_7d),
      recharges, subscriptions, platformFees: rupees(ovRes.data.platform_fees),
      proCount: proSubs.data?.length || 0,
      days: (ovRes.data.daily || []).map(x => ({ date: x.d, label: dayLabel(x.d), recharge: rupees(x.recharge), pro: rupees(x.pro) })),
    })
  }
  if (!data) return <div style={{color:'#888',padding:40,textAlign:'center'}}>Loading...</div>
  if (data.error) return (
    <div style={{background:'#2a1a05',border:'1px solid #92400e',borderRadius:12,padding:16,fontSize:13,color:'#fbbf24',lineHeight:1.7}}>
      ⚠️ Revenue could not be loaded, so it is <b>not</b> ₹0 — it is unknown.<br />
      Run <b>19_admin_revenue.sql</b> once in the Supabase SQL Editor, then reopen this tab.
      <div style={{color:'#a16207',fontSize:11,marginTop:8,wordBreak:'break-word'}}>{data.error}</div>
    </div>
  )
  const noRevenue = data.days.every(d => d.recharge + d.pro === 0)
  return (
    <div>
      {/* Top cards — REAL revenue */}
      <div style={{display:'grid',gridTemplateColumns:'1fr 1fr 1fr 1fr',gap:10,marginBottom:16}}>
        {[['💰 Real (All Time)',`₹${money(data.realAll)}`,'#facc15','#111'],['📅 30 Days',`₹${money(data.real30)}`,'#16a34a','#fff'],['📅 7 Days',`₹${money(data.real7)}`,'#2563eb','#fff'],['⭐ Pro Active',`${data.proCount}`,'#7c3aed','#fff']].map(([l,v,bg,c])=>(
          <div key={l} style={{background:bg,borderRadius:12,padding:'14px 12px'}}>
            <div style={{fontSize:10,color:c==='#111'?'#854d0e':'rgba(255,255,255,0.6)',marginBottom:4}}>{l}</div>
            <div style={{fontSize:22,fontWeight:900,color:c}}>{v}</div>
          </div>
        ))}
      </div>

      {/* Breakdown */}
      <div style={{background:'#111',borderRadius:14,padding:16,marginBottom:12}}>
        <div style={{fontSize:12,fontWeight:700,color:'#facc15',marginBottom:14}}>💵 Real Revenue Breakdown</div>
        {[
          ['💳 Wallet Recharges', data.recharges, '#22c55e'],
          ['⭐ Pro Subscriptions', data.subscriptions, '#a855f7'],
        ].map(([l,v,c])=>(
          <div key={l} style={{display:'flex',justifyContent:'space-between',padding:'10px 0',borderBottom:'1px solid #1a1a1a'}}>
            <span style={{color:'#888',fontSize:13}}>{l}</span>
            <span style={{fontWeight:700,color:c,fontSize:14}}>₹{money(v)}</span>
          </div>
        ))}
        <div style={{display:'flex',justifyContent:'space-between',padding:'12px 0 4px'}}>
          <span style={{color:'#fff',fontSize:14,fontWeight:800}}>🟢 Gross Revenue</span>
          <span style={{fontWeight:900,color:'#facc15',fontSize:16}}>₹{money(data.realAll)}</span>
        </div>
        <div style={{display:'flex',justifyContent:'space-between',padding:'4px 0'}}>
          <span style={{color:'#888',fontSize:12}}>🏦 Net after Razorpay (~2.36%)</span>
          <span style={{fontWeight:700,color:'#86efac',fontSize:13}}>≈ ₹{money(data.realNet)}</span>
        </div>
      </div>

      {/* Daily real revenue chart */}
      <div style={{background:'#111',borderRadius:14,padding:16}}>
        <div style={{fontSize:12,fontWeight:700,color:'#facc15',marginBottom:14}}>📈 Real Revenue — Last 30 Days</div>
        {noRevenue
          ? <div style={{color:'#555',textAlign:'center',padding:30}}>No real revenue in the last 30 days</div>
          : <>
              <RevenueBars days={data.days} height={90} />
              <div style={{display:'flex',justifyContent:'space-between',marginTop:6}}>
                <span style={{fontSize:9,color:'#444'}}>{data.days[0]?.label}</span>
                <span style={{fontSize:9,color:'#444'}}>{data.days[data.days.length-1]?.label}</span>
              </div>
              <div style={{display:'flex',justifyContent:'center',gap:14,fontSize:10,color:'#666',marginTop:6}}>
                <span><span style={{color:'#facc15'}}>■</span> Wallet recharges</span>
                <span><span style={{color:'#a855f7'}}>■</span> Pro</span>
              </div>
            </>
        }
      </div>

      {/* Platform fees — engagement metric (separate, not real revenue) */}
      <div style={{marginTop:12,padding:14,background:'#0a0a0a',border:'1px solid #1a1a1a',borderRadius:12}}>
        <div style={{display:'flex',justifyContent:'space-between',alignItems:'center'}}>
          <span style={{color:'#888',fontSize:13}}>📊 Platform fees collected</span>
          <span style={{fontWeight:700,color:'#64748b',fontSize:14}}>₹{money(data.platformFees)}</span>
        </div>
        <div style={{fontSize:10,color:'#444',marginTop:6,lineHeight:1.5}}>
          ⚠️ Engagement metric only — NOT counted as real revenue. Most ₹2 fees are paid from signup/referral bonus money (gifted by us), so this isn't actual income.
        </div>
      </div>

      <div style={{marginTop:12,padding:12,background:'#111',borderRadius:12,fontSize:11,color:'#555',lineHeight:1.6}}>
        💡 <b style={{color:'#888'}}>Real Revenue</b> = actual cash in via Razorpay (wallet recharges + Pro subscriptions). Wallet recharges are user funds you hold; subscriptions are pure income. Net is after Razorpay's ~2.36% cut.
      </div>
    </div>
  )
}

// ── RECHARGES (real wallet top-ups via Razorpay) ──
function RechargesTab({ supabase }) {
  const [rows, setRows] = useState(null)
  const [sweep, setSweep] = useState({ busy: false, msg: '' })
  useEffect(() => { load() }, [])

  // Ask Razorpay about every order from the last 30 days that we never credited.
  // Anything captured there gets credited now (idempotent — safe to run any time).
  async function reconcileAll() {
    setSweep({ busy: true, msg: 'Checking Razorpay for uncredited payments…' })
    try {
      const { data: { session } } = await supabase.auth.getSession()
      const res = await fetch(`${import.meta.env.VITE_SUPABASE_URL}/functions/v1/razorpay-order`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${session?.access_token}` },
        body: JSON.stringify({ action: 'admin_reconcile', since_days: 30 }),
      })
      const r = await res.json()
      if (!r?.success) throw new Error(r?.error || 'failed')
      const total = (r.credited || []).reduce((t, c) => t + c.amount, 0) / 100
      setSweep({ busy: false, msg: r.credited?.length
        ? `✅ Credited ${r.credited.length} payment(s), ₹${total}. Checked ${r.checked} unfinished order(s).`
        : `✓ Nothing to credit. ${r.checked} unfinished order(s) checked — none were paid.` })
      if (r.credited?.length) load()
    } catch (e) {
      setSweep({ busy: false, msg: `Could not reconcile: ${e.message}` })
    }
  }
  async function load() {
    const { data: txns } = await supabase
      .from('wallet_transactions')
      .select('user_id, amount, description, created_at')
      .eq('type', 'razorpay')
      .order('created_at', { ascending: false })
    const ids = [...new Set((txns || []).map(t => t.user_id))]
    let names = {}
    if (ids.length) {
      const { data: profs } = await supabase
        .from('profiles').select('id, full_name, phone').in('id', ids)
      ;(profs || []).forEach(p => { names[p.id] = p })
    }
    setRows((txns || []).map(t => ({
      ...t,
      name: names[t.user_id]?.full_name || 'Unknown',
      phone: names[t.user_id]?.phone || '—',
      rupees: Math.abs(Number(t.amount || 0)) / 100,
    })))
  }
  if (!rows) return <div style={{ color: '#888', padding: 40, textAlign: 'center' }}>Loading...</div>
  const total = rows.reduce((s, r) => s + r.rupees, 0)
  return (
    <div>
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10, marginBottom: 16 }}>
        <div style={{ background: '#22c55e', borderRadius: 12, padding: '14px 12px' }}>
          <div style={{ fontSize: 10, color: 'rgba(255,255,255,0.7)', marginBottom: 4 }}>💳 Total Recharged</div>
          <div style={{ fontSize: 22, fontWeight: 900, color: '#fff' }}>₹{total.toFixed(0)}</div>
        </div>
        <div style={{ background: '#1a1a1a', borderRadius: 12, padding: '14px 12px' }}>
          <div style={{ fontSize: 10, color: '#888', marginBottom: 4 }}>🧾 Transactions</div>
          <div style={{ fontSize: 22, fontWeight: 900, color: '#facc15' }}>{rows.length}</div>
        </div>
      </div>
      <div style={{ background: '#1a1a1a', borderRadius: 12, padding: 12, marginBottom: 12 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
          <div>
            <div style={{ fontWeight: 700, color: '#fff', fontSize: 13 }}>Paid at Razorpay but not in a wallet?</div>
            <div style={{ fontSize: 11, color: '#777', marginTop: 2 }}>Re-checks every unfinished order from the last 30 days and credits what Razorpay captured.</div>
          </div>
          <button onClick={reconcileAll} disabled={sweep.busy} style={{ padding: '9px 14px', background: '#facc15', color: '#111', border: 'none', borderRadius: 10, fontWeight: 800, fontSize: 12, cursor: 'pointer', opacity: sweep.busy ? 0.6 : 1 }}>
            {sweep.busy ? 'Checking…' : '🔄 Reconcile with Razorpay'}
          </button>
        </div>
        {sweep.msg && <div style={{ marginTop: 10, fontSize: 12, color: sweep.msg.startsWith('✅') || sweep.msg.startsWith('✓') ? '#4ade80' : '#fca5a5', lineHeight: 1.5 }}>{sweep.msg}</div>}
      </div>
      {rows.length === 0 ? (
        <div style={{ color: '#555', textAlign: 'center', padding: 40 }}>No recharges yet</div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          {rows.map((r, i) => (
            <div key={i} style={{ background: '#1a1a1a', borderRadius: 12, padding: 14, display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <div>
                <div style={{ fontWeight: 700, color: '#fff', fontSize: 14 }}>{r.name}</div>
                <div style={{ fontSize: 11, color: '#666', marginTop: 2 }}>{r.phone}</div>
                <div style={{ fontSize: 10, color: '#444', marginTop: 2 }}>
                  {new Date(r.created_at).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}
                </div>
              </div>
              <div style={{ fontWeight: 900, color: '#22c55e', fontSize: 18 }}>+₹{r.rupees.toFixed(0)}</div>
            </div>
          ))}
        </div>
      )}
      <div style={{ marginTop: 12, padding: 12, background: '#111', borderRadius: 12, fontSize: 11, color: '#555', lineHeight: 1.6 }}>
        💡 Real wallet recharges via Razorpay. This is money users added (held by you). Admin top-ups/gifts are NOT shown here.
      </div>
    </div>
  )
}

// ── CITY ANALYTICS ──
function CityAnalyticsTab({ supabase }) {
  const [data, setData] = useState(null)
  useEffect(()=>{load()},[])
  async function load() {
    const [ridesRes, usersRes, bookRes] = await Promise.all([
      supabase.from('rides').select('city,from_location,to_location,ride_time'),
      supabase.from('profiles').select('city'),
      supabase.from('bookings').select('status,rides(city)'),
    ])
    const cities = CITY_NAMES
    const cs = {}
    cities.forEach(c=>{cs[c]={rides:0,users:0,bookings:0,corridors:{},hours:{}}})
    ;(ridesRes.data||[]).forEach(r=>{
      const c=r.city||'Hyderabad'
      if(!cs[c])return
      cs[c].rides++
      const corr=`${r.from_location?.split(' ').slice(0,2).join(' ')} → ${r.to_location?.split(' ').slice(0,2).join(' ')}`
      cs[c].corridors[corr]=(cs[c].corridors[corr]||0)+1
      const hr=parseInt(r.ride_time?.split(':')[0]||0)
      cs[c].hours[hr]=(cs[c].hours[hr]||0)+1
    })
    ;(usersRes.data||[]).forEach(u=>{const c=u.city||'Hyderabad';if(cs[c])cs[c].users++})
    ;(bookRes.data||[]).forEach(b=>{const c=b.rides?.city||'Hyderabad';if(cs[c])cs[c].bookings++})
    setData(cs)
  }
  if(!data)return <div style={{color:'#888',padding:40,textAlign:'center'}}>Loading...</div>
  return (
    <div>
      <div style={{display:'grid',gridTemplateColumns:'1fr',gap:12,marginBottom:16}}>
        {Object.entries(data).map(([city,stats])=>{
          const topC=Object.entries(stats.corridors).sort(([,a],[,b])=>b-a).slice(0,3)
          const peak=Object.entries(stats.hours).sort(([,a],[,b])=>b-a)[0]
          const warn=stats.rides===0||(stats.users>3&&stats.rides<2)
          return (
            <div key={city} style={{background:'#111',borderRadius:14,padding:14,border:warn?'1px solid #ef4444':'1px solid #222'}}>
              <div style={{display:'flex',justifyContent:'space-between',alignItems:'center',marginBottom:10}}>
                <div style={{fontWeight:800,fontSize:14,color:'#fff'}}>{city}</div>
                {warn&&<span style={{background:'#7f1d1d',color:'#fca5a5',fontSize:9,padding:'2px 8px',borderRadius:10,fontWeight:700}}>⚠️ Low Rides</span>}
              </div>
              <div style={{display:'flex',gap:6,marginBottom:10}}>
                {[['🚗',stats.rides,'Rides'],['👥',stats.users,'Users'],['🎫',stats.bookings,'Bookings']].map(([icon,val,label])=>(
                  <div key={label} style={{flex:1,background:'#1a1a1a',borderRadius:8,padding:'8px 4px',textAlign:'center'}}>
                    <div style={{fontSize:14,fontWeight:800,color:'#facc15'}}>{val}</div>
                    <div style={{fontSize:9,color:'#555',marginTop:2}}>{label}</div>
                  </div>
                ))}
              </div>
              {topC.length>0&&<div style={{marginBottom:8}}>{topC.map(([c,n])=>(
                <div key={c} style={{fontSize:10,color:'#666',marginBottom:2,display:'flex',justifyContent:'space-between'}}>
                  <span style={{overflow:'hidden',textOverflow:'ellipsis',whiteSpace:'nowrap',flex:1}}>{c}</span>
                  <span style={{color:'#facc15',flexShrink:0,marginLeft:6}}>{n}x</span>
                </div>
              ))}</div>}
              {peak&&<div style={{fontSize:10,color:'#555'}}>⏰ Peak: {peak[0]}:00–{parseInt(peak[0])+1}:00</div>}
            </div>
          )
        })}
      </div>
      <div style={{background:'#111',borderRadius:12,padding:12,fontSize:12,color:'#555'}}>
        💡 Cities marked ⚠️ have users but low ride supply. Consider targeting drivers there.
      </div>
    </div>
  )
}

// ── RATINGS MONITOR ──
// ── Health: is the data consistent, and what is going wrong on users' phones? ──
function HealthTab({ supabase }) {
  const [health, setHealth] = useState(null)
  const [errors, setErrors] = useState(null)
  const [days, setDays] = useState(7)
  const [open, setOpen] = useState(null)      // expanded error message
  const [busy, setBusy] = useState(false)

  async function load(d = days) {
    setBusy(true)
    const [h, e] = await Promise.all([supabase.rpc('admin_health_check'), supabase.rpc('admin_client_errors', { p_days: d })])
    setHealth(h.error || !h.data ? { error: h.error?.message || 'No data returned' } : h.data)
    setErrors(e.error ? { error: e.error.message } : (e.data || []))
    setBusy(false)
  }
  useEffect(() => { load() }, [])

  async function clear(message) {
    if (!window.confirm(message == null ? 'Remove ALL recorded errors?' : 'Mark this error as fixed and remove its records?')) return
    await supabase.rpc('admin_clear_client_errors', { p_message: message })
    load()
  }

  if (!health) return <div style={{ color: '#888', padding: 40, textAlign: 'center' }}>Checking…</div>
  if (health.error) return (
    <div style={{ background: '#2a1a05', border: '1px solid #92400e', borderRadius: 12, padding: 16, fontSize: 13, color: '#fbbf24', lineHeight: 1.7 }}>
      ⚠️ The health check is not installed.<br />
      Run <b>20_health_and_errors.sql</b> once in the Supabase SQL Editor, then reopen this tab.
      <div style={{ color: '#a16207', fontSize: 11, marginTop: 8, wordBreak: 'break-word' }}>{health.error}</div>
    </div>
  )

  const checks = health.checks || []
  const order = { bad: 0, warn: 1, unknown: 2, ok: 3 }
  const problems = checks.filter(c => c.level !== 'ok').sort((a, b) => order[a.level] - order[b.level])
  const passed = checks.filter(c => c.level === 'ok')
  const look = { bad: ['🔴', '#f87171', '#2a0a0a', '#7f1d1d'], warn: ['🟡', '#fbbf24', '#2a1a05', '#92400e'], unknown: ['⚪', '#9ca3af', '#1a1a1a', '#333'] }
  const cell = (v) => v == null ? '—' : typeof v === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(v) ? fmtIST(v) : String(v)
  const ago = (ts) => { const m = Math.max(0, Math.round((Date.now() - new Date(ts).getTime()) / 60000)); return m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} d ago` }
  const errList = Array.isArray(errors) ? errors : []

  return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
        <div style={{ fontSize: 11, color: '#666' }}>Checked {fmtIST(health.checked_at)}</div>
        <button onClick={() => load()} disabled={busy} style={{ padding: '8px 14px', background: '#222', color: '#fff', border: '1px solid #333', borderRadius: 10, fontSize: 12, fontWeight: 700, cursor: 'pointer', opacity: busy ? 0.5 : 1 }}>{busy ? 'Checking…' : '🔄 Check again'}</button>
      </div>

      {/* 1. Data checks */}
      {problems.length === 0 && (
        <div style={{ background: '#0d1f0d', border: '1px solid #166534', borderRadius: 12, padding: 16, marginBottom: 12, textAlign: 'center', color: '#4ade80', fontWeight: 700 }}>
          ✅ All {checks.length} data checks passed
        </div>
      )}
      {problems.map(c => {
        const [icon, color, bg, border] = look[c.level]
        return (
          <div key={c.key} style={{ background: bg, border: `1px solid ${border}`, borderRadius: 12, padding: 14, marginBottom: 10 }}>
            <div style={{ fontWeight: 700, color, fontSize: 14 }}>{icon} {c.title}{c.level !== 'unknown' && <span> × {c.count}</span>}</div>
            <div style={{ fontSize: 12, color: '#aaa', marginTop: 4, lineHeight: 1.5 }}>{c.why}</div>
            {c.level === 'unknown' && <div style={{ fontSize: 11, color: '#888', marginTop: 6, wordBreak: 'break-word' }}>This check could not run: {c.error}</div>}
            {(c.sample || []).map((row, i) => (
              <div key={i} style={{ background: '#111', borderRadius: 8, padding: '8px 10px', marginTop: 8, fontSize: 12, color: '#ddd', display: 'flex', flexWrap: 'wrap', gap: '4px 12px' }}>
                {Object.entries(row).map(([k, v]) => <span key={k} style={{ wordBreak: 'break-word' }}><span style={{ color: '#666' }}>{k}:</span> {cell(v)}</span>)}
              </div>
            ))}
            {c.count > (c.sample || []).length && c.level !== 'unknown' && c.key !== 'client_errors_24h' &&
              <div style={{ fontSize: 11, color: '#888', marginTop: 6 }}>Showing {(c.sample || []).length} of {c.count}.</div>}
          </div>
        )
      })}
      {passed.length > 0 && problems.length > 0 && (
        <div style={{ background: '#1a1a1a', border: '1px solid #222', borderRadius: 12, padding: 14, marginBottom: 10 }}>
          <div style={{ fontSize: 12, color: '#4ade80', fontWeight: 700, marginBottom: 6 }}>✅ {passed.length} checks passed</div>
          {passed.map(c => <div key={c.key} style={{ fontSize: 12, color: '#666', padding: '2px 0' }}>✓ {c.title}</div>)}
        </div>
      )}

      {/* 2. Errors from users' phones */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', margin: '22px 0 10px' }}>
        <div style={{ fontWeight: 700, color: '#facc15' }}>📱 Errors on users' phones</div>
        <div style={{ display: 'flex', gap: 6 }}>
          {[1, 7, 30].map(d => (
            <button key={d} onClick={() => { setDays(d); load(d) }} style={{ padding: '5px 10px', borderRadius: 8, fontSize: 11, fontWeight: 700, cursor: 'pointer', border: '1px solid #333', background: days === d ? '#facc15' : '#1a1a1a', color: days === d ? '#111' : '#888' }}>{d === 1 ? '24h' : `${d}d`}</button>
          ))}
        </div>
      </div>
      {errors?.error && <div style={{ color: '#fbbf24', fontSize: 12 }}>Could not load errors: {errors.error}</div>}
      {Array.isArray(errors) && errList.length === 0 && (
        <div style={{ background: '#1a1a1a', border: '1px solid #222', borderRadius: 12, padding: 20, textAlign: 'center', color: '#666', fontSize: 13 }}>
          No errors recorded in this period.
          <div style={{ fontSize: 11, color: '#555', marginTop: 6 }}>Errors are recorded only from phones running the new app build.</div>
        </div>
      )}
      {errList.map(e => {
        const isOpen = open === e.message
        const kindLabel = { crash: '💥 Screen crashed', promise: '⚠️ Action failed', api: '🚫 Server refused', manual: '📝 Logged' }[e.kind] || e.kind
        return (
          <div key={e.kind + e.message} style={{ background: '#1a1a1a', border: '1px solid #222', borderRadius: 12, padding: 14, marginBottom: 10 }}>
            <div onClick={() => setOpen(isOpen ? null : e.message)} style={{ cursor: 'pointer' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, fontSize: 11, color: '#888' }}>
                <span>{kindLabel}</span><span>{ago(e.last_seen)}</span>
              </div>
              <div style={{ fontSize: 13, color: '#fff', fontWeight: 600, margin: '6px 0', wordBreak: 'break-word' }}>{e.message}</div>
              <div style={{ fontSize: 12, color: '#aaa' }}>
                <b style={{ color: '#f87171' }}>{e.times}×</b> · {e.users} user{e.users === 1 ? '' : 's'}
                {e.paths?.length ? <span> · {e.paths.join(', ')}</span> : null}
                {e.platforms?.length ? <span> · {e.platforms.join(', ')}</span> : null}
              </div>
            </div>
            {isOpen && (
              <div style={{ marginTop: 10, borderTop: '1px solid #222', paddingTop: 10, fontSize: 11, color: '#888', lineHeight: 1.6 }}>
                {e.who?.length ? <div>Seen by: {e.who.join(', ')}</div> : null}
                <div>First seen {fmtIST(e.first_seen)} · last seen {fmtIST(e.last_seen)}{e.build ? ` · build ${e.build}` : ''}</div>
                {e.extra && <div style={{ wordBreak: 'break-word' }}>Where: {e.extra}</div>}
                {e.stack && <pre style={{ background: '#111', borderRadius: 8, padding: 8, marginTop: 8, whiteSpace: 'pre-wrap', wordBreak: 'break-word', color: '#aaa', fontSize: 10, maxHeight: 180, overflow: 'auto' }}>{e.stack}</pre>}
                <button onClick={() => clear(e.message)} style={{ marginTop: 8, padding: '6px 12px', background: '#052e16', color: '#4ade80', border: '1px solid #166534', borderRadius: 8, fontSize: 11, fontWeight: 700, cursor: 'pointer' }}>✓ Fixed — remove</button>
              </div>
            )}
          </div>
        )
      })}
      {errList.length > 1 && <button onClick={() => clear(null)} style={{ width: '100%', padding: 10, background: 'none', color: '#666', border: '1px dashed #333', borderRadius: 10, fontSize: 12, cursor: 'pointer' }}>Remove all recorded errors</button>}
    </div>
  )
}

function RatingsTab({ supabase }) {
  const [ratings, setRatings] = useState([])
  const [lowUsers, setLowUsers] = useState([])
  useEffect(()=>{load()},[])
  async function load() {
    const [r1, r2, r3] = await Promise.all([
      supabase.from('ratings').select('*').order('created_at',{ascending:false}).limit(40),
      supabase.from('profiles').select('id,full_name,avg_rating,email').lt('avg_rating',3.5).gt('avg_rating',0).order('avg_rating'),
      supabase.from('profiles').select('id,full_name'),
    ])
    // Build name lookup
    const nameMap = {}
    ;(r3.data||[]).forEach(p => { nameMap[p.id] = p.full_name })
    // Attach names to ratings
    const ratedWithNames = (r1.data||[]).map(r => ({
      ...r,
      raterName: nameMap[r.rated_by] || r.rated_by?.slice(0,8) || '?',
      rateeName: nameMap[r.rated_user] || r.rated_user?.slice(0,8) || '?',
    }))
    setRatings(ratedWithNames)
    setLowUsers(r2.data||[])
  }
  return (
    <div>
      {lowUsers.length>0&&(
        <div style={{marginBottom:20}}>
          <div style={{fontSize:11,fontWeight:800,color:'#ef4444',marginBottom:10,letterSpacing:1}}>⚠️ LOW RATED USERS (below 3.5 ⭐)</div>
          {lowUsers.map(u=>(
            <div key={u.id} style={{background:'#1a0a0a',border:'1px solid #7f1d1d',borderRadius:12,padding:14,marginBottom:8,display:'flex',justifyContent:'space-between',alignItems:'center'}}>
              <div>
                <div style={{fontWeight:700,fontSize:13,color:'#fff'}}>{u.full_name}</div>
                <div style={{fontSize:10,color:'#555',marginTop:2}}>{u.email}</div>
              </div>
              <div style={{textAlign:'right'}}>
                <div style={{fontSize:20,fontWeight:900,color:'#ef4444'}}>⭐ {Number(u.avg_rating).toFixed(1)}</div>
                <button onClick={async()=>{
                  await supabase.from('notifications').insert({user_id:u.id,type:'system',title:'⚠️ Rating Notice',message:'Your rating has dropped. Please maintain good conduct to continue using CarpoolKaro.',is_read:false})
                  supabase.rpc('log_admin_action',{p_action:'warn_rating',p_target:u.id,p_details:{}}).then(()=>{},()=>{})
                  alert(`Warning sent to ${u.full_name}`)
                }} style={{marginTop:6,background:'#7f1d1d',color:'#fca5a5',border:'none',borderRadius:8,padding:'4px 10px',fontSize:11,fontWeight:700,cursor:'pointer'}}>⚠️ Warn</button>
              </div>
            </div>
          ))}
        </div>
      )}
      {lowUsers.length===0&&<div style={{background:'#0d1f0d',border:'1px solid #166534',borderRadius:12,padding:16,marginBottom:16,textAlign:'center',color:'#4ade80',fontWeight:700}}>✅ All users have good ratings!</div>}
      <div style={{fontSize:11,fontWeight:800,color:'#888',marginBottom:10,letterSpacing:1}}>RECENT RATINGS</div>
      {ratings.length===0
        ? <div style={{color:'#555',textAlign:'center',padding:30}}>No ratings yet</div>
        : ratings.map(r=>(
          <div key={r.id} style={{background:'#111',borderRadius:12,padding:12,marginBottom:8,display:'flex',justifyContent:'space-between',alignItems:'center'}}>
            <div style={{flex:1}}>
              <div style={{fontSize:12,color:'#fff',fontWeight:600}}>
                <span style={{color:'#94a3b8'}}>{r.raterName}</span>
                <span style={{color:'#555',margin:'0 6px'}}>→</span>
                <span>{r.rateeName}</span>
              </div>
              {r.comment&&<div style={{fontSize:11,color:'#666',marginTop:4,fontStyle:'italic'}}>"{r.comment}"</div>}
              <div style={{fontSize:10,color:'#555',marginTop:3}}>{new Date(r.created_at).toLocaleDateString('en-IN')}</div>
            </div>
            <div style={{fontSize:18,fontWeight:900,color:r.stars>=4?'#facc15':r.stars>=3?'#f97316':'#ef4444',marginLeft:12,whiteSpace:'nowrap'}}>{'⭐'.repeat(Math.min(r.stars||0,5))}</div>
          </div>
        ))
      }
    </div>
  )
}

// ── REFERRAL TRACKER ──
function ReferralsTab({ supabase, users }) {
  const [txns, setTxns] = useState([])
  const [profiles, setProfiles] = useState([])
  useEffect(()=>{load()},[])
  async function load() {
    const [t,p] = await Promise.all([
      supabase.from('wallet_transactions').select('user_id,amount,description,created_at').ilike('description','%referral%').order('created_at',{ascending:false}).limit(50),
      supabase.from('profiles').select('id,full_name,referral_code,referral_count,email').order('referral_count',{ascending:false}),
    ])
    setTxns(t.data||[])
    setProfiles(p.data||[])
  }
  const totalPaid = txns.reduce((s,t)=>s+Number(t.amount),0)
  const topReferrers = profiles.filter(p=>p.referral_count>0).slice(0,10)
  const profileMap = {}
  profiles.forEach(p=>{ profileMap[p.id]=p })
  return (
    <div>
      <div style={{display:'grid',gridTemplateColumns:'1fr 1fr 1fr',gap:10,marginBottom:20}}>
        {[['🎁 Bonuses Paid',`₹${totalPaid}`,'#facc15'],['👥 Total Signups',profiles.filter(p=>p.referred_by).length,'#22c55e'],['🏆 Top Referrer',topReferrers[0]?`${topReferrers[0].full_name?.split(' ')[0]} (${topReferrers[0].referral_count})`:'None','#a855f7']].map(([l,v,c])=>(
          <div key={l} style={{background:'#111',borderRadius:12,padding:14}}>
            <div style={{fontSize:10,color:'#555',marginBottom:6}}>{l}</div>
            <div style={{fontSize:18,fontWeight:800,color:c}}>{v}</div>
          </div>
        ))}
      </div>
      <div style={{fontSize:11,fontWeight:800,color:'#888',marginBottom:10,letterSpacing:1}}>🏆 LEADERBOARD</div>
      {topReferrers.length===0
        ? <div style={{color:'#555',textAlign:'center',padding:30}}>No referrals yet</div>
        : topReferrers.map((p,i)=>(
          <div key={p.id} style={{background:'#111',borderRadius:12,padding:12,marginBottom:8,display:'flex',alignItems:'center',gap:12}}>
            <div style={{width:28,height:28,borderRadius:'50%',background:i===0?'#facc15':i===1?'#9ca3af':i===2?'#b45309':'#222',display:'flex',alignItems:'center',justifyContent:'center',fontWeight:800,fontSize:12,color:i<3?'#111':'#555',flexShrink:0}}>{i+1}</div>
            <div style={{flex:1}}>
              <div style={{fontWeight:700,fontSize:13,color:'#fff'}}>{p.full_name}</div>
              <div style={{fontSize:10,color:'#555'}}>Code: <span style={{color:'#facc15',fontFamily:'monospace'}}>{p.referral_code}</span></div>
            </div>
            <div style={{textAlign:'right'}}>
              <div style={{fontSize:16,fontWeight:900,color:'#facc15'}}>{p.referral_count}</div>
              <div style={{fontSize:9,color:'#555'}}>referrals</div>
            </div>
            <div style={{textAlign:'right'}}>
              <div style={{fontSize:14,fontWeight:700,color:'#22c55e'}}>₹{(p.referral_count||0)*10}</div>
              <div style={{fontSize:9,color:'#555'}}>earned</div>
            </div>
          </div>
        ))
      }
      {txns.length>0&&<>
        <div style={{fontSize:11,fontWeight:800,color:'#888',margin:'16px 0 10px',letterSpacing:1}}>RECENT TRANSACTIONS</div>
        {txns.slice(0,15).map((t,i)=>(
          <div key={i} style={{background:'#111',borderRadius:10,padding:'10px 12px',marginBottom:6,display:'flex',justifyContent:'space-between',alignItems:'center'}}>
            <div>
              <div style={{fontSize:12,color:'#fff'}}>{profileMap[t.user_id]?.full_name||t.user_id?.slice(0,8)||'?'}</div>
              <div style={{fontSize:10,color:'#555',marginTop:2}}>{new Date(t.created_at).toLocaleDateString('en-IN')}</div>
            </div>
            <div style={{fontSize:14,fontWeight:700,color:'#22c55e'}}>+₹{t.amount}</div>
          </div>
        ))}
      </>}
    </div>
  )
}

// ── NOTIFICATION CENTER ──
function NotifyTab({ supabase, users }) {
  const [title, setTitle] = useState('')
  const [message, setMessage] = useState('')
  const [targetType, setTargetType] = useState('all')
  const [targetCity, setTargetCity] = useState('Hyderabad')
  const [sending, setSending] = useState(false)
  const [sent, setSent] = useState(null)
  const [history, setHistory] = useState([])
  useEffect(()=>{loadHistory()},[])
  async function loadHistory() {
    const {data} = await supabase.from('notifications').select('title,message,created_at').eq('type','admin_broadcast').order('created_at',{ascending:false}).limit(15)
    setHistory(data||[])
  }
  const getTargets = () => {
    if(targetType==='city') return users.filter(u=>u.city===targetCity)
    if(targetType==='pro') return users.filter(u=>u.subscription_expires_at&&new Date(u.subscription_expires_at)>new Date())
    if(targetType==='drivers') return users.filter(u=>u.role==='driver'||u.role==='both')
    if(targetType==='riders') return users.filter(u=>u.role==='rider'||u.role==='both')
    // Device targeting — send the right install guidance to the right people
    if(targetType==='ios_browser') return users.filter(u=>u.platform==='ios'&&!u.is_pwa)
    if(targetType==='android_browser') return users.filter(u=>u.platform==='android'&&!u.is_pwa)
    if(targetType==='not_installed') return users.filter(u=>u.platform&&!u.is_pwa)
    return users
  }
  async function send() {
    if(!title.trim()||!message.trim()){alert('Title and message required');return}
    const targets = getTargets()
    if(targets.length===0){alert('No users match this target.');return}
    if(!confirm(`Send this notification to ${targets.length} user${targets.length!==1?'s':''}?\n\n${title}\n${message}`))return
    setSending(true)
    await supabase.from('notifications').insert(targets.map(u=>({user_id:u.id,title,message,type:'admin_broadcast',is_read:false})))
    supabase.rpc('log_admin_action',{p_action:'broadcast',p_target:null,p_details:{title,count:targets.length,target:targetType}}).then(()=>{},()=>{})
    setSending(false)
    setSent(targets.length)
    setTitle('');setMessage('')
    loadHistory()
    setTimeout(()=>setSent(null),4000)
  }
  const targetCount = getTargets().length
  return (
    <div>
      <div style={{background:'#111',borderRadius:14,padding:16,marginBottom:16}}>
        <div style={{fontSize:13,fontWeight:800,color:'#fff',marginBottom:14}}>🔔 Send Notification</div>
        <div style={{marginBottom:12}}>
          <div style={{fontSize:11,color:'#888',marginBottom:6,fontWeight:700}}>SEND TO</div>
          <div style={{display:'flex',gap:6,flexWrap:'wrap'}}>
            {[['all','🌐 All'],['city','🏙️ City'],['pro','⭐ Pro'],['drivers','🚗 Drivers'],['riders','🙋 Riders'],['ios_browser','🍎 iOS (not installed)'],['android_browser','🤖 Android (not installed)'],['not_installed','📲 Not installed']].map(([v,l])=>(
              <button key={v} onClick={()=>setTargetType(v)} style={{padding:'6px 12px',borderRadius:20,border:'none',cursor:'pointer',fontSize:11,fontWeight:700,background:targetType===v?'#facc15':'#1a1a1a',color:targetType===v?'#111':'#888'}}>{l}</button>
            ))}
          </div>
          {targetType==='city'&&(
            <select value={targetCity} onChange={e=>setTargetCity(e.target.value)} style={{marginTop:8,padding:'8px 12px',background:'#1a1a1a',color:'#fff',border:'1px solid #333',borderRadius:8,fontSize:12,width:'100%'}}>
              {CITY_NAMES.map(c=><option key={c}>{c}</option>)}
            </select>
          )}
          <div style={{marginTop:8,fontSize:11,color:'#facc15'}}>→ Will notify <strong>{targetCount}</strong> user{targetCount!==1?'s':''}</div>
        </div>
        <div style={{marginBottom:10}}>
          <div style={{fontSize:11,color:'#888',marginBottom:6,fontWeight:700}}>TITLE</div>
          <input value={title} onChange={e=>setTitle(e.target.value)} placeholder="e.g. 🎉 New Feature!" maxLength={60} style={{width:'100%',padding:'10px 12px',background:'#1a1a1a',color:'#fff',border:'1px solid #333',borderRadius:8,fontSize:13,boxSizing:'border-box'}}/>
        </div>
        <div style={{marginBottom:12}}>
          <div style={{fontSize:11,color:'#888',marginBottom:6,fontWeight:700}}>MESSAGE</div>
          <textarea value={message} onChange={e=>setMessage(e.target.value)} placeholder="Write your message..." rows={3} maxLength={300} style={{width:'100%',padding:'10px 12px',background:'#1a1a1a',color:'#fff',border:'1px solid #333',borderRadius:8,fontSize:13,resize:'vertical',boxSizing:'border-box'}}/>
          <div style={{fontSize:10,color:'#555',textAlign:'right'}}>{message.length}/300</div>
        </div>
        <div style={{marginBottom:14}}>
          <div style={{fontSize:11,color:'#888',marginBottom:6,fontWeight:700}}>QUICK TEMPLATES</div>
          <div style={{display:'flex',gap:6,flexWrap:'wrap',maxHeight:170,overflowY:'auto'}}>
            {[
              // Launch & growth
              ['🎉 We\'re on Play Store!','CarpoolKaro is now live on the Google Play Store! Update or download the app for the best experience.'],
              ['📲 Add to Home Screen','Add CarpoolKaro to your home screen for quick access and to receive ride notifications. Tap the menu in your browser → "Add to Home Screen".'],
              ['🚗 New Routes Available','New carpool routes are available near you. Open the app to find a ride for your commute!'],
              ['🏙️ Now in Your City','CarpoolKaro is now active in your city! Start sharing rides and save on your daily commute.'],
              // Engagement
              ['🙋 Post a Ride','Driving to work tomorrow? Post your ride in 30 seconds and earn on your commute.'],
              ['🎫 Book Early','Book your ride for tomorrow now — seats fill up fast during peak hours!'],
              ['⭐ Rate Your Rides','Please rate your recent co-riders. Good ratings build trust in our community!'],
              ['💬 Complete Your Profile','Add your work email and vehicle details to get more bookings and build trust.'],
              // Money / referral
              ['💰 Recharge Bonus','Recharge ₹100 and get ₹20 bonus this week only. Top up your wallet now!'],
              ['🎁 Refer & Earn','Invite a colleague to CarpoolKaro and both of you earn wallet credits. Share your referral code!'],
              ['⭐ Go Pro','Upgrade to Pro for zero platform fees on every ride. Limited-time launch offer!'],
              ['🔔 Low Balance','Your wallet balance is low. Recharge now so you never miss booking a ride.'],
              // Payment nudges
              ['💵 Pending Payments','Have you paid your driver for recent rides? Open "My Rides" to complete any pending payments.'],
              // Green / community
              ['🌿 Go Green','Every carpool saves ~2kg of CO₂. Post or book a ride today and help reduce traffic!'],
              ['📅 Weekend Rides','Heading out this weekend? Find or post a carpool and split the cost.'],
              // Safety
              ['🛡️ Stay Safe','Reminder: keep all chats and payments inside the app. Never share personal contact details.'],
            ].map(([t,m])=>(
              <button key={t} onClick={()=>{setTitle(t);setMessage(m)}} style={{padding:'5px 10px',background:'#1a1a1a',border:'1px solid #333',borderRadius:8,color:'#aaa',fontSize:10,cursor:'pointer'}}>{t}</button>
            ))}
          </div>
        </div>
        {sent!==null&&<div style={{background:'#0d1f0d',border:'1px solid #166534',borderRadius:8,padding:'10px 14px',marginBottom:12,color:'#4ade80',fontSize:13,fontWeight:700}}>✅ Sent to {sent} users!</div>}
        <button onClick={send} disabled={sending||!title||!message} style={{width:'100%',padding:14,background:sending||!title||!message?'#333':'#facc15',color:'#111',border:'none',borderRadius:10,fontSize:14,fontWeight:800,cursor:sending?'default':'pointer'}}>
          {sending?'⏳ Sending...':`🔔 Send to ${targetCount} User${targetCount!==1?'s':''}`}
        </button>
      </div>
      {history.length>0&&<>
        <div style={{fontSize:11,fontWeight:800,color:'#888',marginBottom:10,letterSpacing:1}}>SENT HISTORY</div>
        {history.map((n,i)=>(
          <div key={i} style={{background:'#111',borderRadius:10,padding:'10px 12px',marginBottom:6}}>
            <div style={{display:'flex',justifyContent:'space-between'}}>
              <div style={{fontWeight:700,fontSize:12,color:'#fff'}}>{n.title}</div>
              <div style={{fontSize:10,color:'#555'}}>{new Date(n.created_at).toLocaleDateString('en-IN')}</div>
            </div>
            <div style={{fontSize:11,color:'#666',marginTop:4}}>{n.message}</div>
          </div>
        ))}
      </>}
    </div>
  )
}

// ── SUBSCRIPTIONS MANAGEMENT ──
function SubscriptionsTab({ supabase }) {
  const [subs, setSubs] = useState([])
  const [loading, setLoading] = useState(true)
  const [subRevenue, setSubRevenue] = useState(0)
  const [promoDate, setPromoDate] = useState('2026-12-31')
  useEffect(() => { load() }, [])
  async function load() {
    setLoading(true)
    const [profRes, ovRes] = await Promise.all([
      supabase.from('profiles')
        .select('id,full_name,email,phone,subscription_expires_at,created_at')
        .not('subscription_expires_at', 'is', null)
        .order('subscription_expires_at', { ascending: false }),
      // Pro money comes from the Razorpay ledger via 19_admin_revenue.sql. Summing wallet_transactions here
      // always gave ₹0: a Pro purchase is stored there as a ₹0 marker row.
      supabase.rpc('admin_overview_stats'),
    ])
    setSubs(profRes.data || [])
    setSubRevenue(ovRes.error || !ovRes.data ? null : rupees(ovRes.data.rev.pro_all))
    setLoading(false)
  }
  async function grantPro(userId) {
    const expires = new Date(Date.now() + 30 * 86400000).toISOString()
    const { error } = await supabase.rpc('admin_set_subscription', { p_user_id: userId, p_expires_at: expires })
    const data = error ? null : [{ id: userId }]
    if (error || !data?.length) {
      alert('Could not grant Pro. The admin update policy may be missing — run the admin RLS SQL for profiles.')
      return
    }
    alert('✅ Pro granted for 30 days')
    load()
  }

  // Grant Pro to a SINGLE user until a chosen date (for targeting VIPs / active drivers).
  async function grantProUntil(userId, dateStr) {
    if (!dateStr) return
    const expires = new Date(dateStr + 'T23:59:59').toISOString()
    const { error } = await supabase.rpc('admin_set_subscription', { p_user_id: userId, p_expires_at: expires })
    const data = error ? null : [{ id: userId }]
    if (error || !data?.length) { alert('Could not grant. Check the admin profile-update policy.'); return }
    alert(`✅ Pro granted until ${new Date(dateStr).toLocaleDateString('en-IN', { day:'numeric', month:'short', year:'numeric' })}`)
    load()
  }

  // LAUNCH PROMO: grant Pro to ALL users until a chosen date. This is the
  // "free Pro until Dec 31 to attract early users" move.
  async function grantProToAll(dateStr) {
    if (!dateStr) return
    const label = new Date(dateStr).toLocaleDateString('en-IN', { day:'numeric', month:'short', year:'numeric' })
    if (!confirm(`Give FREE Pro to ALL users until ${label}?\n\nThis updates every user's account. Use for launch promos.`)) return
    const expires = new Date(dateStr + 'T23:59:59').toISOString()
    // Server-side bulk grant, admin-gated. Requires 02_admin_bulk_pro.sql.
    const { data, error } = await supabase.rpc('admin_set_subscription_all', { p_expires_at: expires })
    if (error) { alert('Could not apply promo: ' + error.message); return }
    alert(`✅ Free Pro granted to ${data ?? 0} users until ${label}`)
    load()
  }
  async function revokePro(userId) {
    if (!confirm('Revoke Pro access?')) return
    // Set expiry to yesterday (not null) so the user still appears under "Expired".
    const yesterday = new Date(Date.now() - 86400000).toISOString()
    const { error } = await supabase.rpc('admin_set_subscription', { p_user_id: userId, p_expires_at: yesterday })
    const data = error ? null : [{ id: userId }]
    if (error || !data?.length) {
      alert('Could not revoke. The admin update policy may be missing — run the admin RLS SQL for profiles.')
      return
    }
    load()
  }
  const now = new Date()
  const active = subs.filter(s => new Date(s.subscription_expires_at) > now)
  const expired = subs.filter(s => new Date(s.subscription_expires_at) <= now)
  if (loading) return <div style={{color:'#888',padding:40,textAlign:'center'}}>Loading...</div>
  return (
    <div>
      <div style={{display:'grid',gridTemplateColumns:'1fr 1fr 1fr',gap:10,marginBottom:20}}>
        {[['⭐ Active Pro',active.length,'#facc15'],['💀 Expired',expired.length,'#ef4444'],['💰 Pro revenue',subRevenue==null?'—':`₹${money(subRevenue)}`,'#22c55e']].map(([l,v,c])=>(
          <div key={l} style={{background:'#111',borderRadius:12,padding:14}}>
            <div style={{fontSize:10,color:'#555',marginBottom:6}}>{l}</div>
            <div style={{fontSize:22,fontWeight:900,color:c}}>{v}</div>
          </div>
        ))}
      </div>
      {/* 🎁 Launch promo — grant free Pro to ALL users until a chosen date */}
      <div style={{ background: 'linear-gradient(135deg,#1e1b4b,#312e81)', borderRadius: 12, padding: 14, marginBottom: 20, border: '1px solid #4f46e5' }}>
        <div style={{ fontSize: 13, fontWeight: 800, color: '#c7d2fe', marginBottom: 4 }}>🎁 Launch Promo</div>
        <div style={{ fontSize: 11, color: '#a5b4fc', marginBottom: 10 }}>Give free Pro to every user until a date — to attract early users.</div>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          <input type="date" value={promoDate} onChange={e => setPromoDate(e.target.value)}
            style={{ flex: 1, padding: '8px 10px', borderRadius: 8, border: '1px solid #4f46e5', background: '#1e1b4b', color: '#fff', fontSize: 12 }} />
          <button onClick={() => grantProToAll(promoDate)}
            style={{ padding: '9px 14px', background: '#facc15', color: '#111', border: 'none', borderRadius: 8, fontSize: 12, fontWeight: 800, cursor: 'pointer', whiteSpace: 'nowrap' }}>
            Grant to ALL
          </button>
        </div>
      </div>

      <div style={{fontSize:11,fontWeight:800,color:'#facc15',marginBottom:10,letterSpacing:1}}>⭐ ACTIVE PRO MEMBERS</div>
      {active.length === 0 ? <div style={{color:'#555',textAlign:'center',padding:20}}>No active subscriptions</div> :
        active.map(s => (
          <div key={s.id} style={{background:'#111',borderRadius:12,padding:14,marginBottom:8,display:'flex',justifyContent:'space-between',alignItems:'center'}}>
            <div>
              <div style={{fontWeight:700,fontSize:13,color:'#fff'}}>{s.full_name}</div>
              <div style={{fontSize:10,color:'#555',marginTop:2}}>{s.phone} · {s.email}</div>
              <div style={{fontSize:10,color:'#facc15',marginTop:4}}>
                Expires: {new Date(s.subscription_expires_at).toLocaleDateString('en-IN',{day:'numeric',month:'short',year:'numeric'})}
                &nbsp;({Math.ceil((new Date(s.subscription_expires_at)-now)/86400000)} days left)
              </div>
            </div>
            <button onClick={() => revokePro(s.id)} style={{background:'#7f1d1d',color:'#fca5a5',border:'none',borderRadius:8,padding:'6px 10px',fontSize:10,fontWeight:700,cursor:'pointer'}}>Revoke</button>
          </div>
        ))
      }
      {expired.length > 0 && <>
        <div style={{fontSize:11,fontWeight:800,color:'#555',margin:'16px 0 10px',letterSpacing:1}}>💀 EXPIRED</div>
        {expired.slice(0,10).map(s => (
          <div key={s.id} style={{background:'#111',borderRadius:12,padding:12,marginBottom:6,display:'flex',justifyContent:'space-between',alignItems:'center',opacity:0.6}}>
            <div>
              <div style={{fontWeight:600,fontSize:13,color:'#888'}}>{s.full_name}</div>
              <div style={{fontSize:10,color:'#555',marginTop:2}}>Expired: {new Date(s.subscription_expires_at).toLocaleDateString('en-IN')}</div>
            </div>
            <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
              <button onClick={() => grantPro(s.id)} style={{background:'#111',color:'#facc15',border:'1px solid #facc15',borderRadius:8,padding:'6px 10px',fontSize:10,fontWeight:700,cursor:'pointer'}}>Grant 30d</button>
              <button onClick={() => grantProUntil(s.id, promoDate)} style={{background:'#111',color:'#c7d2fe',border:'1px solid #4f46e5',borderRadius:8,padding:'6px 10px',fontSize:10,fontWeight:700,cursor:'pointer'}} title={`Grant until ${promoDate}`}>Until {new Date(promoDate).toLocaleDateString('en-IN',{day:'numeric',month:'short'})}</button>
            </div>
          </div>
        ))}
      </>}
    </div>
  )
}

// ── LIVE RIDES MONITOR ──
function LiveRidesTab({ supabase }) {
  const [rides, setRides] = useState([])
  const [loading, setLoading] = useState(true)
  const [lastRefresh, setLastRefresh] = useState(new Date())
  useEffect(() => { load(); const t = setInterval(load, 30000); return () => clearInterval(t) }, [])
  async function load() {
    setLoading(true)
    const { data } = await supabase.from('rides')
      .select('*, profiles(full_name,phone,avg_rating,vehicle_model,vehicle_number)')
      .in('status', ['active','full'])
      .order('ride_date').order('ride_time')
    setRides(data || [])
    setLastRefresh(new Date())
    setLoading(false)
  }
  function shareRide(r) {
    const dateStr = new Date(r.ride_date).toLocaleDateString('en-IN', { day: 'numeric', month: 'long', year: 'numeric' })
    const t = r.ride_time?.slice(0,5) || ''
    const [h, m] = t.split(':')
    const timeStr = h ? `${((+h % 12) || 12)}:${m} ${+h >= 12 ? 'PM' : 'AM'}` : ''
    const msg = `🚗 Carpool Available — ${dateStr}

🕘 Ride Time: ${timeStr}
👤 Name: ${r.profiles?.full_name || ''}
🚘 Vehicle: ${r.profiles?.vehicle_model || ''}${r.profiles?.vehicle_number ? ` (${r.profiles.vehicle_number})` : ''}

📍 From: ${r.from_location}
📍 To: ${r.to_location}
${r.route_description ? `🛣️ Route: ${r.route_description}\n` : ''}${pointsText(r)}💰 Fare: ₹${r.fare} per seat
💺 Seats Available: ${r.seats_available}

🔗 Book on CarpoolKaro: https://app.carpoolkaro.com`
    window.open(`https://wa.me/?text=${encodeURIComponent(msg)}`, '_blank')
  }
  const istNow = new Date(Date.now() + 5.5*3600000)
  const todayIST = istNow.toISOString().split('T')[0]
  const todayRides = rides.filter(r => r.ride_date === todayIST)
  const upcomingRides = rides.filter(r => r.ride_date > todayIST)
  return (
    <div>
      <div style={{display:'flex',justifyContent:'space-between',alignItems:'center',marginBottom:16}}>
        <div style={{display:'grid',gridTemplateColumns:'1fr 1fr 1fr',gap:10,flex:1}}>
          {[['🔴 Live Today',todayRides.length,'#ef4444'],['📅 Upcoming',upcomingRides.length,'#facc15'],['🚗 Total Active',rides.length,'#22c55e']].map(([l,v,c])=>(
            <div key={l} style={{background:'#111',borderRadius:12,padding:14}}>
              <div style={{fontSize:9,color:'#555',marginBottom:4}}>{l}</div>
              <div style={{fontSize:22,fontWeight:900,color:c}}>{v}</div>
            </div>
          ))}
        </div>
      </div>
      <div style={{fontSize:10,color:'#555',marginBottom:12,textAlign:'right'}}>
        🔄 Auto-refreshes every 30s · Last: {lastRefresh.toLocaleTimeString('en-IN')}
      </div>
      {todayRides.length > 0 && <>
        <div style={{fontSize:11,fontWeight:800,color:'#ef4444',marginBottom:10,letterSpacing:1}}>🔴 TODAY'S RIDES</div>
        {todayRides.map(r => (
          <div key={r.id} style={{background:'#111',borderRadius:12,padding:14,marginBottom:8,borderLeft:`3px solid ${r.status==='full'?'#2563eb':'#16a34a'}`}}>
            <div style={{display:'flex',justifyContent:'space-between',alignItems:'flex-start'}}>
              <div>
                <div style={{fontWeight:700,fontSize:13,color:'#fff'}}>{r.from_location} → {r.to_location}</div>
                <div style={{fontSize:11,color:'#888',marginTop:3}}>{r.profiles?.full_name} · {r.ride_time?.slice(0,5)}</div>
              </div>
              <span style={{background:r.status==='full'?'#1d4ed8':'#166534',color:r.status==='full'?'#93c5fd':'#4ade80',fontSize:9,padding:'3px 8px',borderRadius:100,fontWeight:700}}>
                {r.status==='full'?'🔵 FULL':'🟢 OPEN'}
              </span>
            </div>
            <div style={{display:'flex',gap:8,marginTop:10,alignItems:'center'}}>
              {[['💺',`${r.seats_available}/${r.seats_total} seats`],['💰',`₹${r.fare}`],[r.ride_type==='to_office'?'🏢':'🏠',r.ride_type==='to_office'?'To Office':'To Home']].map(([icon,val])=>(
                <span key={val} style={{background:'#1a1a1a',borderRadius:20,padding:'3px 10px',fontSize:11,color:'#888'}}>{icon} {val}</span>
              ))}
              <button onClick={()=>shareRide(r)} style={{marginLeft:'auto',background:'#16a34a',color:'#fff',border:'none',borderRadius:20,padding:'5px 14px',fontSize:11,fontWeight:700,cursor:'pointer'}}>📲 Share</button>
            </div>
          </div>
        ))}
      </>}
      {upcomingRides.length > 0 && <>
        <div style={{fontSize:11,fontWeight:800,color:'#facc15',margin:'16px 0 10px',letterSpacing:1}}>📅 UPCOMING RIDES</div>
        {upcomingRides.slice(0,20).map(r => (
          <div key={r.id} style={{background:'#111',borderRadius:12,padding:12,marginBottom:6,opacity:0.85}}>
            <div style={{display:'flex',justifyContent:'space-between',alignItems:'flex-start',gap:8}}>
              <div style={{flex:1}}>
                <div style={{fontWeight:600,fontSize:13,color:'#fff'}}>{r.from_location} → {r.to_location}</div>
                <div style={{fontSize:11,color:'#555',marginTop:3}}>{new Date(r.ride_date).toLocaleDateString('en-IN',{day:'numeric',month:'short'})} · {r.ride_time?.slice(0,5)} · {r.profiles?.full_name} · 💺 {r.seats_available}/{r.seats_total}</div>
              </div>
              <button onClick={()=>shareRide(r)} style={{background:'#16a34a',color:'#fff',border:'none',borderRadius:20,padding:'5px 12px',fontSize:11,fontWeight:700,cursor:'pointer',whiteSpace:'nowrap'}}>📲 Share</button>
            </div>
          </div>
        ))}
      </>}
      {rides.length === 0 && !loading && (
        <div style={{color:'#555',textAlign:'center',padding:40}}>No active rides right now</div>
      )}
    </div>
  )
}

// ── PAYOUT TRACKER ──
function PayoutsTab({ supabase }) {
  const [data, setData] = useState(null)
  useEffect(() => { load() }, [])
  async function load() {
    const [completedRides, profiles] = await Promise.all([
      supabase.from('bookings').select('rider_id,seats_booked,ride_fare,rides(driver_id,fare,from_location,to_location,ride_date)').eq('status','completed'),
      supabase.from('profiles').select('id,full_name,phone,upi_id,total_rides_given,avg_rating'),
    ])
    const profileMap = {}
    ;(profiles.data||[]).forEach(p => { profileMap[p.id] = p })
    const driverMap = {}
    ;(completedRides.data||[]).forEach(b => {
      const dId = b.rides?.driver_id
      if (!dId) return
      if (!driverMap[dId]) driverMap[dId] = { rides: 0, earned: 0, profile: profileMap[dId] }
      driverMap[dId].rides++
      driverMap[dId].earned += Number(b.ride_fare || b.rides?.fare || 0) - 2
    })
    const sorted = Object.values(driverMap).sort((a,b) => b.earned - a.earned)
    setData({ drivers: sorted, totalPaid: sorted.reduce((s,d)=>s+d.earned,0) })
  }
  if (!data) return <div style={{color:'#888',padding:40,textAlign:'center'}}>Loading...</div>
  return (
    <div>
      <div style={{display:'grid',gridTemplateColumns:'1fr 1fr',gap:10,marginBottom:20}}>
        {[['🚗 Active Drivers',data.drivers.length,'#facc15'],['💰 Total Earned',`₹${data.totalPaid}`,'#22c55e']].map(([l,v,c])=>(
          <div key={l} style={{background:'#111',borderRadius:12,padding:14}}>
            <div style={{fontSize:10,color:'#555',marginBottom:6}}>{l}</div>
            <div style={{fontSize:22,fontWeight:900,color:c}}>{v}</div>
          </div>
        ))}
      </div>
      <div style={{fontSize:11,color:'#555',background:'#111',borderRadius:10,padding:'10px 14px',marginBottom:16}}>
        💡 Earnings = fare collected via UPI directly from riders. CarpoolKaro only takes ₹2 platform fee per booking.
      </div>
      <div style={{fontSize:11,fontWeight:800,color:'#888',marginBottom:10,letterSpacing:1}}>🏆 TOP EARNERS</div>
      {data.drivers.length === 0 ? <div style={{color:'#555',textAlign:'center',padding:30}}>No completed rides yet</div> :
        data.drivers.map((d,i) => (
          <div key={i} style={{background:'#111',borderRadius:12,padding:14,marginBottom:8,display:'flex',alignItems:'center',gap:12}}>
            <div style={{width:28,height:28,borderRadius:'50%',background:i===0?'#facc15':i===1?'#9ca3af':i===2?'#b45309':'#222',display:'flex',alignItems:'center',justifyContent:'center',fontWeight:800,fontSize:12,color:i<3?'#111':'#555',flexShrink:0}}>{i+1}</div>
            <div style={{flex:1}}>
              <div style={{fontWeight:700,fontSize:13,color:'#fff'}}>{d.profile?.full_name||'Unknown'}</div>
              <div style={{fontSize:10,color:'#555',marginTop:2}}>
                {d.profile?.phone} · UPI: {d.profile?.upi_id||'Not set'}
              </div>
            </div>
            <div style={{textAlign:'right'}}>
              <div style={{fontSize:18,fontWeight:900,color:'#22c55e'}}>₹{d.earned}</div>
              <div style={{fontSize:9,color:'#555'}}>{d.rides} rides</div>
            </div>
          </div>
        ))
      }
    </div>
  )
}

// ── APP VERSION CONTROL ──
function AppVersionTab({ supabase }) {
  const [settings, setSettings] = useState({})
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [announcement, setAnnouncement] = useState('')
  const [version, setVersion] = useState('2.0.0')
  useEffect(() => { load() }, [])
  async function load() {
    setLoading(true)
    const { data } = await supabase.from('app_settings').select('key,value')
    const map = {}
    ;(data||[]).forEach(s => { map[s.key] = s.value })
    setSettings(map)
    setAnnouncement(map.announcement || '')
    setVersion(map.min_version || '2.0.0')
    setLoading(false)
  }
  async function saveSetting(key, value) {
    setSaving(true)
    await supabase.from('app_settings').upsert({ key, value, updated_at: new Date().toISOString() })
    await load()
    setSaving(false)
  }
  if (loading) return <div style={{color:'#888',padding:40,textAlign:'center'}}>Loading...</div>
  const isMaintenance = settings.maintenance_mode === 'true'
  const isForceUpdate = settings.force_update === 'true'
  return (
    <div>
      {/* Maintenance Mode */}
      <div style={{background:isMaintenance?'#1a0a0a':'#111',border:`1px solid ${isMaintenance?'#ef4444':'#222'}`,borderRadius:14,padding:16,marginBottom:12}}>
        <div style={{display:'flex',justifyContent:'space-between',alignItems:'center'}}>
          <div>
            <div style={{fontWeight:800,fontSize:14,color:isMaintenance?'#ef4444':'#fff'}}>
              🔧 Maintenance Mode {isMaintenance?'(ON)':'(OFF)'}
            </div>
            <div style={{fontSize:11,color:'#555',marginTop:4}}>
              When ON → users see maintenance screen, cannot use app
            </div>
          </div>
          <button onClick={() => saveSetting('maintenance_mode', isMaintenance?'false':'true')} disabled={saving}
            style={{background:isMaintenance?'#16a34a':'#dc2626',color:'#fff',border:'none',borderRadius:10,padding:'10px 16px',fontSize:12,fontWeight:800,cursor:'pointer',flexShrink:0,marginLeft:12}}>
            {isMaintenance?'Turn OFF':'Turn ON'}
          </button>
        </div>
      </div>

      {/* Force Update */}
      <div style={{background:'#111',borderRadius:14,padding:16,marginBottom:12}}>
        <div style={{display:'flex',justifyContent:'space-between',alignItems:'center',marginBottom:12}}>
          <div>
            <div style={{fontWeight:800,fontSize:14,color:'#fff'}}>🔄 Force Update</div>
            <div style={{fontSize:11,color:'#555',marginTop:4}}>Show update prompt to all users</div>
          </div>
          <button onClick={() => saveSetting('force_update', isForceUpdate?'false':'true')} disabled={saving}
            style={{background:isForceUpdate?'#16a34a':'#f59e0b',color:isForceUpdate?'#fff':'#111',border:'none',borderRadius:10,padding:'10px 14px',fontSize:12,fontWeight:800,cursor:'pointer',flexShrink:0,marginLeft:12}}>
            {isForceUpdate?'Disable':'Enable'}
          </button>
        </div>
        <div style={{fontSize:11,color:'#888',marginBottom:6,fontWeight:700}}>MIN VERSION</div>
        <div style={{display:'flex',gap:8}}>
          <input value={version} onChange={e=>setVersion(e.target.value)} placeholder="e.g. 2.1.0"
            style={{flex:1,padding:'8px 12px',background:'#1a1a1a',color:'#fff',border:'1px solid #333',borderRadius:8,fontSize:13}} />
          <button onClick={() => saveSetting('min_version', version)} disabled={saving}
            style={{background:'#facc15',color:'#111',border:'none',borderRadius:8,padding:'8px 14px',fontSize:12,fontWeight:800,cursor:'pointer'}}>Save</button>
        </div>
      </div>

      {/* Announcement Banner */}
      <div style={{background:'#111',borderRadius:14,padding:16,marginBottom:12}}>
        <div style={{fontWeight:800,fontSize:14,color:'#fff',marginBottom:4}}>📢 Announcement Banner</div>
        <div style={{fontSize:11,color:'#555',marginBottom:12}}>Shows at top of app for all users. Leave empty to hide.</div>
        <div style={{display:'flex',gap:6,flexWrap:'wrap',marginBottom:10}}>
          {[
            '🔧 Scheduled maintenance tonight 11 PM – 1 AM IST. Please plan accordingly.',
            '🎉 New feature launched! Try live location sharing in chat.',
            '🚀 App updated! Restart the app for the latest version.',
            '🏖️ Holiday schedule: Fewer rides on 15 Aug. Post early!',
            '💰 Special offer: Refer a friend this week, earn ₹20 bonus!',
            '⚠️ Server maintenance on Sunday 2 AM – 4 AM IST.',
          ].map(t => (
            <button key={t} onClick={() => setAnnouncement(t)}
              style={{padding:'5px 10px',background:'#1a1a1a',border:'1px solid #333',borderRadius:8,color:'#888',fontSize:10,cursor:'pointer',textAlign:'left'}}>
              {t.slice(0,40)}...
            </button>
          ))}
        </div>
        <textarea value={announcement} onChange={e=>setAnnouncement(e.target.value)} rows={3}
          placeholder="e.g. 🎉 New feature: Live location sharing is now available!"
          style={{width:'100%',padding:'10px 12px',background:'#1a1a1a',color:'#fff',border:'1px solid #333',borderRadius:8,fontSize:13,resize:'vertical',boxSizing:'border-box',marginBottom:10}} />
        <div style={{display:'flex',gap:8}}>
          <button onClick={() => saveSetting('announcement', announcement)} disabled={saving}
            style={{flex:1,background:'#facc15',color:'#111',border:'none',borderRadius:10,padding:12,fontSize:13,fontWeight:800,cursor:'pointer'}}>
            💾 Save Announcement
          </button>
          {announcement && <button onClick={() => { setAnnouncement(''); saveSetting('announcement', '') }}
            style={{background:'#333',color:'#888',border:'none',borderRadius:10,padding:12,fontSize:12,cursor:'pointer'}}>Clear</button>}
        </div>
      </div>

      {/* Current Status */}
      <div style={{background:'#0a0a0a',borderRadius:12,padding:14,fontSize:11,color:'#555'}}>
        <div style={{fontWeight:700,color:'#888',marginBottom:8}}>CURRENT STATUS</div>
        {Object.entries(settings).map(([k,v]) => (
          <div key={k} style={{display:'flex',justifyContent:'space-between',marginBottom:4}}>
            <span style={{color:'#555'}}>{k}</span>
            <span style={{color:'#facc15',fontFamily:'monospace'}}>{v||'(empty)'}</span>
          </div>
        ))}
      </div>
    </div>
  )
}

// ── AUDIT LOG — every admin action, newest first ──
function AuditLogTab({ supabase, users }) {
  const [rows, setRows] = useState(null)
  useEffect(() => { load() }, [])
  async function load() {
    const { data } = await supabase.from('admin_actions').select('*').order('created_at', { ascending: false }).limit(200)
    setRows(data || [])
  }
  const nameOf = (id) => users.find(u => u.id === id)?.full_name || (id ? id.slice(0, 8) : '—')
  const LABEL = {
    wallet_credit: '💰 Wallet credit', grant_pro: '⭐ Granted Pro', revoke_pro: '✕ Revoked Pro',
    ban_user: '🚫 Banned user', unban_user: '✓ Unbanned user', delete_user: '🗑️ Deleted user',
    cancel_ride: '🚗 Cancelled ride', broadcast: '📢 Broadcast', warn_users: '⚠️ Warned users',
    warn_rating: '⚠️ Rating warning',
  }
  if (rows === null) return <div style={{ color: '#888', padding: 40, textAlign: 'center' }}>Loading…</div>
  return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
        <div style={{ fontSize: 13, fontWeight: 800, color: '#facc15' }}>📜 Audit Log <span style={{ color: '#555', fontWeight: 400 }}>· last {rows.length}</span></div>
        <button onClick={load} style={{ background: '#222', border: 'none', color: '#facc15', padding: '6px 12px', borderRadius: 8, fontSize: 11, fontWeight: 700, cursor: 'pointer' }}>↺ Refresh</button>
      </div>
      {rows.length === 0 ? (
        <div style={{ color: '#666', fontSize: 13, padding: 20, textAlign: 'center' }}>No admin actions recorded yet.</div>
      ) : rows.map(r => (
        <div key={r.id} style={{ background: '#1a1a1a', border: '1px solid #222', borderRadius: 10, padding: '10px 12px', marginBottom: 6 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
            <span style={{ fontSize: 13, fontWeight: 700, color: '#fff' }}>{LABEL[r.action] || r.action}</span>
            <span style={{ fontSize: 10, color: '#555', flexShrink: 0 }}>{new Date(r.created_at).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}</span>
          </div>
          {r.target_user && <div style={{ fontSize: 11, color: '#888', marginTop: 3 }}>→ {nameOf(r.target_user)}</div>}
          {r.details && Object.keys(r.details).length > 0 && (
            <div style={{ fontSize: 10, color: '#666', marginTop: 3, fontFamily: 'monospace', wordBreak: 'break-word' }}>
              {Object.entries(r.details).map(([k, v]) => `${k}: ${v}`).join(' · ')}
            </div>
          )}
        </div>
      ))}
    </div>
  )
}

// ── UNPAID FARES — confirmed bookings on past rides, fare not settled ──
function UnpaidFaresTab({ supabase }) {
  const [rows, setRows] = useState(null)
  useEffect(() => { load() }, [])
  async function load() {
    const istNow = new Date(Date.now() + 5.5 * 60 * 60 * 1000)
    const today = istNow.toISOString().split('T')[0]
    const { data } = await supabase
      .from('bookings')
      .select('id, rider_id, ride_fare, seats_booked, payment_status, driver_confirmed, payment_disputed_at, payment_claimed_at, created_at, rides!inner(from_location,to_location,ride_date,driver_id), profiles(full_name,phone)')
      .eq('status', 'confirmed')
      .lte('rides.ride_date', today)
      .order('created_at', { ascending: false })
      .limit(500)
    setRows((data || []).filter(b => b.payment_status !== 'paid' && !b.driver_confirmed))
  }
  if (rows === null) return <div style={{ color: '#888', padding: 40, textAlign: 'center' }}>Loading…</div>
  const owed = (b) => Number(b.ride_fare || 0) * (b.seats_booked || 1)
  const totalOwed = rows.reduce((s, b) => s + owed(b), 0)
  return (
    <div>
      <div style={{ background: '#1a0a0a', border: '1px solid #7f1d1d', borderRadius: 12, padding: 14, marginBottom: 14 }}>
        <div style={{ fontSize: 11, color: '#f87171', fontWeight: 700 }}>🧾 UNPAID FARES (past rides)</div>
        <div style={{ fontSize: 24, fontWeight: 900, color: '#ef4444', marginTop: 4 }}>₹{totalOwed} <span style={{ fontSize: 12, color: '#888', fontWeight: 600 }}>across {rows.length} booking{rows.length !== 1 ? 's' : ''}</span></div>
        <div style={{ fontSize: 10, color: '#666', marginTop: 4 }}>Rider hasn't paid and the driver hasn't confirmed receipt. These are UPI-direct fares between users — not platform money.</div>
      </div>
      {rows.length === 0 ? (
        <div style={{ color: '#15803d', fontSize: 13, padding: 20, textAlign: 'center' }}>All past fares settled 🎉</div>
      ) : rows.map(b => (
        <div key={b.id} style={{ background: '#1a1a1a', border: '1px solid #222', borderRadius: 10, padding: '10px 12px', marginBottom: 6 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
            <span style={{ fontSize: 13, fontWeight: 700, color: '#fff' }}>{b.profiles?.full_name || 'Rider'}{b.payment_disputed_at && (!b.payment_claimed_at || new Date(b.payment_disputed_at) > new Date(b.payment_claimed_at)) && <span style={{ marginLeft: 6, fontSize: 10, fontWeight: 800, color: '#fca5a5', background: '#450a0a', border: '1px solid #7f1d1d', borderRadius: 6, padding: '1px 6px' }}>DISPUTED</span>}</span>
            <span style={{ fontSize: 14, fontWeight: 800, color: '#f87171', flexShrink: 0 }}>⏳ ₹{owed(b)}</span>
          </div>
          <div style={{ fontSize: 11, color: '#888', marginTop: 3 }}>{b.rides?.from_location} → {b.rides?.to_location}</div>
          <div style={{ fontSize: 10, color: '#555', marginTop: 2 }}>{b.rides?.ride_date}{b.profiles?.phone ? ` · ${b.profiles.phone}` : ''}</div>
        </div>
      ))}
    </div>
  )
}

// ── PENDING REQUESTS — riders waiting on an owner to approve/decline ──
// Oldest first. Red = waiting 2h+ or the ride starts within 3h.
function PendingBookingsTab({ supabase }) {
  const [rows, setRows] = useState(null)
  useEffect(() => { load() }, [])
  async function load() {
    const { data, error } = await supabase
      .from('bookings')
      .select('id, created_at, seats_booked, rider_id, profiles(full_name, phone), rides!inner(id, from_location, to_location, ride_date, ride_time, driver_id, profiles(full_name, phone))')
      .eq('status', 'pending')
      .order('created_at', { ascending: true })
    if (error) console.error('pending load:', error.message)
    setRows(data || [])
  }
  const waPhone = (p) => { const d = String(p || '').replace(/\D/g, ''); return d.length === 10 ? '91' + d : d }
  const fmtAgo = (ms) => {
    const m = Math.max(0, Math.round(ms / 60000))
    return m < 60 ? `${m} min` : m < 1440 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${Math.floor(m / 1440)}d`
  }
  const fmtTime = (t) => {
    const [h, m] = String(t || '').split(':')
    return h ? `${((+h % 12) || 12)}:${m} ${+h >= 12 ? 'PM' : 'AM'}` : ''
  }

  async function nudge(b) {
    const r = b.rides
    const { error } = await supabase.from('notifications').insert({
      user_id: r.driver_id, type: 'booking', ride_id: r.id, booking_id: b.id, is_read: false,
      title: '⏳ A rider is waiting for you',
      message: `${b.profiles?.full_name || 'A rider'} requested ${b.seats_booked || 1} seat${(b.seats_booked || 1) > 1 ? 's' : ''} on ${r.from_location} → ${r.to_location}. Approve or decline in My Rides.`,
    })
    if (error) { alert('Could not send: ' + error.message); return }
    supabase.rpc('log_admin_action', { p_action: 'nudge_driver', p_target: r.driver_id, p_details: { booking_id: b.id } }).then(() => {}, () => {})
    alert('🔔 Owner nudged.')
  }

  function whatsapp(b) {
    const r = b.rides
    const phone = waPhone(r.profiles?.phone)
    if (!phone) { alert('This owner has no phone number on file.'); return }
    const msg = `Hi ${r.profiles?.full_name || ''}, ${b.profiles?.full_name || 'a rider'} has requested your ride ${r.from_location} → ${r.to_location} on CarpoolKaro. Please approve or decline here: https://app.carpoolkaro.com/my-rides`
    window.open(`https://wa.me/${phone}?text=${encodeURIComponent(msg)}`, '_blank')
  }

  if (rows === null) return <div style={{ color: '#888', padding: 40, textAlign: 'center' }}>Loading…</div>
  const now = Date.now()
  return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
        <div style={{ fontSize: 13, fontWeight: 800, color: '#f97316' }}>⏳ Awaiting owner approval <span style={{ color: '#555', fontWeight: 400 }}>· {rows.length}</span></div>
        <button onClick={load} style={{ background: '#222', border: 'none', color: '#facc15', padding: '6px 12px', borderRadius: 8, fontSize: 11, fontWeight: 700, cursor: 'pointer' }}>↺ Refresh</button>
      </div>
      {rows.length === 0 ? (
        <div style={{ color: '#15803d', fontSize: 13, padding: 20, textAlign: 'center' }}>No requests waiting — every request has been answered 🎉</div>
      ) : rows.map(b => {
        const r = b.rides
        const waited = now - new Date(b.created_at).getTime()
        const rideAt = new Date(`${r.ride_date}T${(r.ride_time || '00:00').slice(0, 5)}:00+05:30`).getTime()
        const untilRide = rideAt - now
        const urgent = waited > 2 * 3600000 || untilRide < 3 * 3600000
        return (
          <div key={b.id} style={{ background: '#1a1a1a', border: `1px solid ${urgent ? '#7f1d1d' : '#222'}`, borderRadius: 12, padding: 12, marginBottom: 8 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
              <span style={{ fontSize: 13, fontWeight: 700, color: '#fff' }}>{r.from_location} → {r.to_location}</span>
              <span style={{ fontSize: 11, fontWeight: 700, color: urgent ? '#f87171' : '#888', flexShrink: 0 }}>waiting {fmtAgo(waited)}</span>
            </div>
            <div style={{ fontSize: 11, color: '#888', marginTop: 4 }}>
              🗓 {new Date(`${r.ride_date}T00:00:00+05:30`).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' })} · {fmtTime(r.ride_time)}
              {untilRide > 0 ? ` · starts in ${fmtAgo(untilRide)}` : ' · ride time passed'}
            </div>
            <div style={{ fontSize: 12, color: '#ccc', marginTop: 6 }}>
              🙋 <b>{b.profiles?.full_name || 'Rider'}</b> wants {b.seats_booked || 1} seat{(b.seats_booked || 1) > 1 ? 's' : ''}
            </div>
            <div style={{ fontSize: 12, color: '#ccc', marginTop: 2 }}>
              🚗 Owner: <b>{r.profiles?.full_name || '—'}</b>{r.profiles?.phone ? <span style={{ color: '#666' }}> · {r.profiles.phone}</span> : null}
            </div>
            <div style={{ display: 'flex', gap: 8, marginTop: 10 }}>
              <button onClick={() => nudge(b)} style={{ flex: 1, padding: 9, background: '#78350f', color: '#fed7aa', border: 'none', borderRadius: 10, fontSize: 12, fontWeight: 700, cursor: 'pointer' }}>🔔 Nudge owner</button>
              <button onClick={() => whatsapp(b)} style={{ flex: 1, padding: 9, background: '#14532d', color: '#bbf7d0', border: 'none', borderRadius: 10, fontSize: 12, fontWeight: 700, cursor: 'pointer' }}>💬 WhatsApp owner</button>
            </div>
          </div>
        )
      })}
      <div style={{ fontSize: 10, color: '#555', marginTop: 8, textAlign: 'center' }}>Unanswered requests auto-expire at ride time.</div>
    </div>
  )
}

// ── HOME POPUP — list of image popups users see once each on Home ──
const POPUP_TARGETS = [
  ['all', '🌐 Everyone'],
  ['ios_browser', '🍎 iOS in browser (not installed)'],
  ['android_browser', '🤖 Android in browser (not installed)'],
  ['browser', '🌐 Anyone not installed'],
  ['installed', '📲 Installed app only'],
  ['ios', '🍎 All iOS'],
  ['android', '🤖 All Android'],
  ['desktop', '💻 Desktop'],
]
const MAX_POPUPS = 5

function HomePopupTab({ supabase }) {
  const [list, setList] = useState(null)
  const [file, setFile] = useState(null)
  const [preview, setPreview] = useState('')
  const [title, setTitle] = useState('')
  const [cta, setCta] = useState('')
  const [link, setLink] = useState('')
  const [until, setUntil] = useState('')
  const [target, setTarget] = useState('all')
  const [city, setCity] = useState('all')
  const [role, setRole] = useState('all')
  const [busy, setBusy] = useState(false)

  useEffect(() => { load() }, [])
  async function load() {
    const { data } = await supabase.from('app_settings').select('value').eq('key', 'home_popup').maybeSingle()
    let v = []
    try { v = data?.value ? JSON.parse(data.value) : [] } catch (_) {}
    setList(Array.isArray(v) ? v : (v && v.image_url ? [v] : []))
  }
  async function saveList(next, action, details) {
    const { error } = await supabase.from('app_settings').upsert({ key: 'home_popup', value: JSON.stringify(next), updated_at: new Date().toISOString() })
    if (error) { alert('Could not save: ' + error.message); return false }
    supabase.rpc('log_admin_action', { p_action: action, p_target: null, p_details: details }).then(() => {}, () => {})
    setList(next)
    return true
  }

  function pick(e) {
    const f = e.target.files?.[0]
    if (!f) return
    if (!f.type.startsWith('image/')) { alert('Please pick an image file.'); return }
    if (f.size > 5 * 1024 * 1024) { alert('Image must be under 5 MB.'); return }
    setFile(f); setPreview(URL.createObjectURL(f))
  }

  async function publish() {
    if (!file) { alert('Choose an image first.'); return }
    if ((list || []).length >= MAX_POPUPS) { alert(`Max ${MAX_POPUPS} live popups. Remove one first.`); return }
    const l = link.trim()
    if (l && !l.startsWith('/') && !l.startsWith('https://')) { alert('Link must be an app page like /post or a full https:// link.'); return }
    const tLabel = POPUP_TARGETS.find(t => t[0] === target)?.[1] || target
    const who = [tLabel, city !== 'all' ? `in ${city}` : 'all cities', role === 'owners' ? 'car owners' : role === 'riders' ? 'co-riders' : 'owners + riders'].join(' · ')
    if (!confirm(`Publish this popup?\n\nShown to: ${who}${until ? `\nUntil: ${until}` : ''}\n\nEach matching user sees it once.`)) return
    setBusy(true)
    const ext = (file.name.split('.').pop() || 'jpg').toLowerCase()
    const path = `popup-${Date.now()}.${ext}`
    const { error: upErr } = await supabase.storage.from('announcements').upload(path, file, { contentType: file.type, upsert: false })
    if (upErr) { setBusy(false); alert('Upload failed: ' + upErr.message); return }
    const { data: pub } = supabase.storage.from('announcements').getPublicUrl(path)
    const popup = { id: String(Date.now()), image_url: pub.publicUrl, title: title.trim(), cta: cta.trim(), link: l, until: until || null, target, city, role }
    const ok = await saveList([...(list || []), popup], 'publish_popup', { title: popup.title, target, city, role, until: popup.until })
    setBusy(false)
    if (!ok) return
    setFile(null); setPreview(''); setTitle(''); setCta(''); setLink(''); setUntil(''); setTarget('all'); setCity('all'); setRole('all')
    alert('✅ Popup published. Matching users see it the next time they open Home.')
  }

  async function remove(p) {
    if (!confirm(`Remove this popup?${p.title ? `\n\n"${p.title}"` : ''}\n\nUsers who haven't seen it yet won't get it.`)) return
    setBusy(true)
    await saveList((list || []).filter(x => x.id !== p.id), 'remove_popup', { title: p.title })
    setBusy(false)
  }

  const input = { width: '100%', padding: '9px 12px', background: '#1a1a1a', color: '#fff', border: '1px solid #333', borderRadius: 8, fontSize: 13, boxSizing: 'border-box', marginBottom: 10 }
  const label = { fontSize: 11, color: '#888', fontWeight: 700, marginBottom: 5 }
  if (list === null) return <div style={{ color: '#888', padding: 40, textAlign: 'center' }}>Loading…</div>
  const expired = (p) => p.until && new Date(`${p.until}T23:59:59+05:30`) < new Date()

  return (
    <div>
      {/* Live popups */}
      <div style={{ background: '#111', borderRadius: 14, padding: 14, marginBottom: 14, border: '1px solid #222' }}>
        <div style={{ fontSize: 13, fontWeight: 800, color: '#fff', marginBottom: 10 }}>
          Live popups <span style={{ color: '#666', fontWeight: 400 }}>· {list.length} of {MAX_POPUPS}</span>
        </div>
        {list.length === 0 ? (
          <div style={{ fontSize: 12, color: '#666' }}>No popup is live. Publish one below.</div>
        ) : list.map((p, i) => (
          <div key={p.id} style={{ display: 'flex', gap: 12, alignItems: 'flex-start', padding: '10px 0', borderTop: i ? '1px solid #222' : 'none' }}>
            <img src={p.image_url} alt="" style={{ width: 72, height: 72, objectFit: 'cover', borderRadius: 10, background: '#222', flexShrink: 0 }} />
            <div style={{ flex: 1, minWidth: 0, fontSize: 12, color: '#aaa' }}>
              <div style={{ color: '#fff', fontWeight: 700 }}>{p.title || <span style={{ color: '#666' }}>(no caption)</span>}</div>
              <div style={{ marginTop: 2 }}>👥 {POPUP_TARGETS.find(t => t[0] === (p.target || 'all'))?.[1] || p.target}{p.city && p.city !== 'all' ? ` · 🏙️ ${p.city}` : ''}{p.role === 'owners' ? ' · 🚗 owners' : p.role === 'riders' ? ' · 🙋 riders' : ''}</div>
              {p.link && <div>🔗 {p.cta || 'Open'} → {p.link}</div>}
              <div style={{ color: expired(p) ? '#f87171' : '#888' }}>⏱ {p.until ? (expired(p) ? `expired ${p.until}` : `until ${p.until}`) : 'no end date'}</div>
              <button onClick={() => remove(p)} disabled={busy} style={{ marginTop: 6, padding: '6px 12px', background: '#7f1d1d', color: '#fca5a5', border: 'none', borderRadius: 8, fontSize: 11, fontWeight: 700, cursor: 'pointer' }}>Remove</button>
            </div>
          </div>
        ))}
        <div style={{ fontSize: 10, color: '#555', marginTop: 8, lineHeight: 1.5 }}>
          A user sees at most one popup per app open — the first one above they haven't seen that matches their device. Order = publish order.
        </div>
      </div>

      {/* New popup */}
      <div style={{ background: '#111', borderRadius: 14, padding: 14, border: '1px solid #222' }}>
        <div style={{ fontSize: 13, fontWeight: 800, color: '#fff', marginBottom: 12 }}>🖼️ New popup</div>
        <div style={label}>IMAGE (best: portrait 1080×1350 or square, under 5 MB)</div>
        <input type="file" accept="image/*" onChange={pick} style={{ ...input, padding: 8 }} />
        {preview && <img src={preview} alt="preview" style={{ width: '100%', maxHeight: 320, objectFit: 'contain', borderRadius: 12, background: '#000', marginBottom: 10 }} />}
        <div style={label}>DEVICE</div>
        <select value={target} onChange={e => setTarget(e.target.value)} style={input}>
          {POPUP_TARGETS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
        </select>
        <div style={{ display: 'flex', gap: 8 }}>
          <div style={{ flex: 1 }}>
            <div style={label}>CITY</div>
            <select value={city} onChange={e => setCity(e.target.value)} style={input}>
              <option value="all">🌐 All cities</option>
              {CITY_NAMES.map(c => <option key={c} value={c}>{c}</option>)}
            </select>
          </div>
          <div style={{ flex: 1 }}>
            <div style={label}>ROLE</div>
            <select value={role} onChange={e => setRole(e.target.value)} style={input}>
              <option value="all">Owners + riders</option>
              <option value="owners">🚗 Car owners only</option>
              <option value="riders">🙋 Co-riders only</option>
            </select>
          </div>
        </div>
        <div style={label}>CAPTION (optional)</div>
        <input value={title} onChange={e => setTitle(e.target.value)} maxLength={80} placeholder="e.g. Happy Diwali from CarpoolKaro 🪔" style={input} />
        <div style={label}>BUTTON LINK (optional)</div>
        <input value={link} onChange={e => setLink(e.target.value)} placeholder="/post · /install · /subscription · or https://…" style={input} />
        {link.trim() && (<>
          <div style={label}>BUTTON TEXT</div>
          <input value={cta} onChange={e => setCta(e.target.value)} maxLength={30} placeholder="e.g. Show me how" style={input} />
        </>)}
        <div style={label}>SHOW UNTIL (optional — leave empty for no end date)</div>
        <input type="date" value={until} onChange={e => setUntil(e.target.value)} style={input} />
        <button onClick={publish} disabled={busy || !file} style={{ width: '100%', padding: 12, background: file ? '#facc15' : '#333', color: file ? '#111' : '#777', border: 'none', borderRadius: 10, fontSize: 14, fontWeight: 800, cursor: file ? 'pointer' : 'default' }}>
          {busy ? 'Publishing…' : '🚀 Publish popup'}
        </button>
        <div style={{ fontSize: 10, color: '#555', marginTop: 8, lineHeight: 1.5 }}>
          Tip for iOS: target "iOS in browser", upload an image showing Share → Add to Home Screen, and link the button to /install.
        </div>
      </div>
    </div>
  )
}

// ── COMMUTES — where users live and work, who filled the form, custom areas to add to zones ──
function CommutesTab({ supabase, users }) {
  const [allRows, setAllRows] = useState(null)
  const [cityFilter, setCityFilter] = useState('all')
  useEffect(() => { load() }, [])
  async function load() {
    const { data, error } = await supabase.from('commute_schedules').select('*').order('updated_at', { ascending: false })
    if (error) { console.error('commutes load:', error.message); alert('Could not load commutes: ' + error.message + '\n\nRun 13_admin_commutes.sql if you have not.') }
    setAllRows(data || [])
  }
  if (allRows === null) return <div style={{ color: '#888', padding: 40, textAlign: 'center' }}>Loading…</div>

  const byId = {}; users.forEach(u => { byId[u.id] = u })
  const cityOf = (uid) => byId[uid]?.city || 'Hyderabad'
  // Per-city summary over ALL rows (before the filter)
  const cityStats = {}
  users.forEach(u => { const c = u.city || 'Hyderabad'; cityStats[c] = cityStats[c] || { users: 0, filled: 0, owners: 0, riders: 0 }; cityStats[c].users++ })
  allRows.forEach(r => { const c = cityOf(r.user_id); cityStats[c] = cityStats[c] || { users: 0, filled: 0, owners: 0, riders: 0 }; cityStats[c].filled++; if (['driver','both'].includes(byId[r.user_id]?.role)) cityStats[c].owners++; else cityStats[c].riders++ })
  const cities = Object.entries(cityStats).sort((a, b) => b[1].users - a[1].users)
  const rows = cityFilter === 'all' ? allRows : allRows.filter(r => cityOf(r.user_id) === cityFilter)
  const usersInScope = cityFilter === 'all' ? users : users.filter(u => (u.city || 'Hyderabad') === cityFilter)
  const roleOf = (r) => byId[r.user_id]?.role
  const isOwner = (r) => ['driver', 'both'].includes(roleOf(r))
  const count = (arr, keyFn) => { const m = {}; arr.forEach(x => { const k = keyFn(x); if (k) m[k] = (m[k] || 0) + 1 }); return Object.entries(m).sort((a, b) => b[1] - a[1]) }

  const filled = rows.length
  const owners = rows.filter(isOwner)
  const riders = rows.filter(r => !isOwner(r))
  const autoOn = owners.filter(r => r.auto_post && r.is_active).length
  const notFilled = usersInScope.filter(u => !allRows.find(r => r.user_id === u.id))
  const notFilledOwners = notFilled.filter(u => ['driver', 'both'].includes(u.role)).length

  const homes = count(rows, r => r.home_label)
  const offices = count(rows, r => r.office_label)
  const corridors = count(rows, r => `${r.home_label} → ${r.office_label}`)
  const corridorRoles = {}
  rows.forEach(r => { const k = `${r.home_label} → ${r.office_label}`; corridorRoles[k] = corridorRoles[k] || { o: 0, r: 0 }; corridorRoles[k][isOwner(r) ? 'o' : 'r']++ })

  // "Type my own" entries — review these and add them to a zone in cities.js
  const customMap = {}
  rows.forEach(r => {
    if (r.home_custom) { const k = r.home_label; customMap[k] = customMap[k] || { n: 0, who: [] }; customMap[k].n++; customMap[k].who.push(byId[r.user_id]?.full_name || '?') }
    if (r.office_custom) { const k = r.office_label; customMap[k] = customMap[k] || { n: 0, who: [] }; customMap[k].n++; customMap[k].who.push(byId[r.user_id]?.full_name || '?') }
  })
  const customs = Object.entries(customMap).sort((a, b) => b[1].n - a[1].n)

  const Card = ({ title, children, color = '#facc15' }) => (
    <div style={{ background: '#111', borderRadius: 14, padding: 14, marginBottom: 12, border: '1px solid #222' }}>
      <div style={{ fontSize: 12, fontWeight: 800, color, marginBottom: 10, letterSpacing: 0.5 }}>{title}</div>
      {children}
    </div>
  )
  const Row = ({ k, v, sub }) => (
    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '6px 0', borderBottom: '1px solid #1f1f1f', gap: 8 }}>
      <span style={{ fontSize: 12, color: '#ddd', minWidth: 0 }}>{k}{sub && <span style={{ color: '#666', fontSize: 10 }}> {sub}</span>}</span>
      <span style={{ fontSize: 12, fontWeight: 800, color: '#facc15', flexShrink: 0 }}>{v}</span>
    </div>
  )

  return (
    <div>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 10 }}>
        <select value={cityFilter} onChange={e => setCityFilter(e.target.value)} style={{ flex: 1, padding: '8px 10px', background: '#111', color: '#fff', border: '1px solid #333', borderRadius: 8, fontSize: 12, fontWeight: 600 }}>
          <option value="all">🏙️ All cities</option>
          {cities.map(([c]) => <option key={c} value={c}>{c}</option>)}
        </select>
        <button onClick={load} style={{ background: '#222', border: 'none', color: '#facc15', padding: '8px 12px', borderRadius: 8, fontSize: 11, fontWeight: 700, cursor: 'pointer' }}>↺</button>
      </div>

      <Card title="🏙️ BY CITY" color="#14b8a6">
        <div style={{ display: 'grid', gridTemplateColumns: '1.4fr 1fr 1fr 1fr 1fr', gap: 4, fontSize: 10, color: '#666', fontWeight: 700, paddingBottom: 4, borderBottom: '1px solid #222' }}>
          <span>City</span><span style={{ textAlign: 'right' }}>Users</span><span style={{ textAlign: 'right' }}>Filled</span><span style={{ textAlign: 'right' }}>🚗</span><span style={{ textAlign: 'right' }}>🙋</span>
        </div>
        {cities.map(([c, st]) => (
          <div key={c} onClick={() => setCityFilter(c)} style={{ display: 'grid', gridTemplateColumns: '1.4fr 1fr 1fr 1fr 1fr', gap: 4, fontSize: 12, padding: '6px 0', borderBottom: '1px solid #1f1f1f', cursor: 'pointer', color: cityFilter === c ? '#facc15' : '#ddd' }}>
            <span style={{ fontWeight: 700 }}>{c}</span>
            <span style={{ textAlign: 'right' }}>{st.users}</span>
            <span style={{ textAlign: 'right', color: st.filled ? '#4ade80' : '#666' }}>{st.filled}</span>
            <span style={{ textAlign: 'right' }}>{st.owners}</span>
            <span style={{ textAlign: 'right' }}>{st.riders}</span>
          </div>
        ))}
        <div style={{ fontSize: 10, color: '#555', marginTop: 6 }}>Tap a city to scope everything below to it.</div>
      </Card>

      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8, marginBottom: 12 }}>
        {[
          ['Filled the form', filled, '#4ade80'],
          ['Not filled', notFilled.length, '#f87171'],
          ['Owners w/ commute', owners.length, '#facc15'],
          ['Riders w/ commute', riders.length, '#60a5fa'],
          ['Auto-post ON', autoOn, '#a855f7'],
          ['Owners NOT filled', notFilledOwners, '#f97316'],
        ].map(([l, n, c]) => (
          <div key={l} style={{ background: '#1a1a1a', borderRadius: 12, padding: '12px 10px', border: '1px solid #222' }}>
            <div style={{ fontSize: 22, fontWeight: 900, color: c }}>{n}</div>
            <div style={{ fontSize: 10, color: '#888', marginTop: 2 }}>{l}</div>
          </div>
        ))}
      </div>

      <Card title={`✏️ CUSTOM AREAS TO REVIEW · ${customs.length}`} color={customs.length ? '#f97316' : '#4ade80'}>
        {customs.length === 0 ? (
          <div style={{ fontSize: 12, color: '#4ade80' }}>None — every commute uses a known area.</div>
        ) : (<>
          <div style={{ fontSize: 10, color: '#888', marginBottom: 8, lineHeight: 1.5 }}>
            Typed by users with "Other". Add the common ones to the right zone in <code>src/lib/cities.js</code> so they match rides by zone.
          </div>
          {customs.map(([name, { n, who }]) => <Row key={name} k={name} v={n} sub={`· ${[...new Set(who)].slice(0, 3).join(', ')}`} />)}
        </>)}
      </Card>

      <Card title={`🛣️ TOP CORRIDORS · ${corridors.length}`}>
        {corridors.slice(0, 15).map(([k, v]) => <Row key={k} k={k} v={v} sub={`· 🚗${corridorRoles[k].o} 🙋${corridorRoles[k].r}`} />)}
        {corridors.length === 0 && <div style={{ fontSize: 12, color: '#666' }}>No commutes yet.</div>}
      </Card>

      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
        <Card title={`🏠 HOME AREAS · ${homes.length}`}>
          {homes.slice(0, 15).map(([k, v]) => <Row key={k} k={k} v={v} />)}
        </Card>
        <Card title={`🏢 OFFICE AREAS · ${offices.length}`}>
          {offices.slice(0, 15).map(([k, v]) => <Row key={k} k={k} v={v} />)}
        </Card>
      </div>

      <Card title={`🚗 OWNERS WHO HAVEN'T FILLED THE FORM · ${notFilledOwners}`} color="#f97316">
        <div style={{ fontSize: 10, color: '#888', marginBottom: 8 }}>No commute = no auto-posted rides. Worth a personal nudge.</div>
        {notFilled.filter(u => ['driver', 'both'].includes(u.role)).slice(0, 30).map(u => (
          <Row key={u.id} k={u.full_name || u.email} v={u.phone || '—'} sub={u.last_seen_at ? `· seen ${new Date(u.last_seen_at).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}` : '· never seen'} />
        ))}
        {notFilledOwners === 0 && <div style={{ fontSize: 12, color: '#4ade80' }}>Every car owner has a commute saved 🎉</div>}
      </Card>
    </div>
  )
}
