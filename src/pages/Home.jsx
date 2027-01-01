import { useState, useEffect, useRef } from 'react'
import { formatTime, formatDate } from '../lib/utils'
import { getCompanyFromEmail } from '../lib/companyDomains'
import DriverProfileModal from '../components/DriverProfileModal'
import GuidedTour from '../components/GuidedTour'
import HomePopup, { nextPopup } from '../components/HomePopup'
import PinPrompt from '../components/PinPrompt'
import { openBookings, whoIsAffected } from '../lib/openBookings'
import { useNavigate } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import { useAuth } from '../lib/AuthContext'
import BottomNav from '../components/BottomNav'
import WhatsAppChannel from '../components/WhatsAppChannel'
import { enablePush, watchPushState } from '../lib/pushNotifications'
import { getSuggestions, resolveArea } from '../lib/cities'
import PickupPoints, { pointsText, rideDistances, DistanceLine, NEAR_PICKUP_M } from '../components/PickupPoints'

// ── Route ranking without maps ──
// Every area in src/lib/cities.js carries a zone (Uppal → East, Kokapet → IT
// Corridor) and aliases (campuses, metro stations, spellings). A ride's free-
// text from/to is resolved to an area via resolveArea(); then the rider's
// saved commute is compared on both ends: same area > same zone > nothing.
const toMin = (t) => { const [h, m] = String(t || '').split(':'); return h ? (+h) * 60 + (+m || 0) : null }
// Minutes since a ride's start time, in IST. Negative = it has not left yet; other days = not left.
function minutesSinceDeparture(r) {
  if (!r?.ride_time) return -1
  const ist = new Date(Date.now() + 5.5 * 60 * 60 * 1000)
  if (r.ride_date !== ist.toISOString().split('T')[0]) return -1
  const [h, m] = String(r.ride_time).split(':')
  return ist.getUTCHours() * 60 + ist.getUTCMinutes() - (parseInt(h) * 60 + parseInt(m))
}

function endScore(city, myLabel, myZone, rideText) {
  if (!myLabel) return 0
  const ride = resolveArea(city, rideText)
  const mine = resolveArea(city, myLabel)
  const myName = mine?.name || myLabel
  const myZ = mine?.zone || myZone
  if (ride && ride.name === myName) return 3                                            // same area
  if (String(rideText || '').toLowerCase().includes(String(myLabel).toLowerCase())) return 3  // custom label typed into the ride
  if (myZ && ride?.zone === myZ) return 1.5                                             // same zone
  return 0
}
// 0 = no match … up to 7 (both ends same area + departure within 45 min)
function commuteScore(c, ride, city) {
  if (!c) return 0
  const hr = parseInt(ride.ride_time?.split(':')[0] || 0)
  const toOffice = ride.ride_type ? ride.ride_type === 'to_office' : hr < 12
  const fromScore = toOffice ? endScore(city, c.home_label, c.home_zone, ride.from_location) : endScore(city, c.office_label, c.office_zone, ride.from_location)
  const toScore   = toOffice ? endScore(city, c.office_label, c.office_zone, ride.to_location) : endScore(city, c.home_label, c.home_zone, ride.to_location)
  let s = fromScore + toScore
  if (s > 0) {
    const want = toMin(toOffice ? c.morning_time : c.evening_time)
    const have = toMin(ride.ride_time)
    if (want != null && have != null) {
      const diff = Math.abs(want - have)
      if (diff <= 45) s += 1; else if (diff <= 90) s += 0.5
    }
  }
  return s
}

// Location autocomplete — uses city-specific locations
function LocationInput({ label, value, onChange, showSug, setShowSug, liveLocations, city }) {
  const cityLocs = getSuggestions(city)
  const combined = [...new Set([...cityLocs, ...(liveLocations || [])])].sort()
  const suggestions = combined.filter(s => s.toLowerCase().includes(value.toLowerCase())).slice(0, 6)
  return (
    <div style={{ position: 'relative' }}>
      <div style={{ fontSize: 10, color: '#888', marginBottom: 4 }}>{label}</div>
      <input
        placeholder={label === 'FROM' ? 'e.g. Uppal' : 'e.g. Kokapet'}
        style={{ width: '100%', padding: '8px 10px', borderRadius: 8, border: '1px solid #333', background: '#222', color: '#fff', fontSize: 12, boxSizing: 'border-box' }}
        value={value}
        onChange={e => { onChange(e.target.value); setShowSug(true) }}
        onFocus={() => setShowSug(true)}
        onBlur={() => setTimeout(() => setShowSug(false), 150)}
      />
      {showSug && suggestions.length > 0 && (
        <div style={{ position: 'absolute', top: '100%', left: 0, right: 0, background: '#1a1a1a', border: '1px solid #333', borderRadius: 8, zIndex: 100, maxHeight: 180, overflowY: 'auto', marginTop: 2 }}>
          {suggestions.map(s => (
            <button key={s} onMouseDown={() => { onChange(s); setShowSug(false) }}
              style={{ width: '100%', padding: '8px 12px', background: 'none', border: 'none', color: '#fff', fontSize: 12, textAlign: 'left', cursor: 'pointer', borderBottom: '1px solid #222' }}>
              📍 {s}
            </button>
          ))}
          <div style={{ padding: '6px 12px', fontSize: 10, color: '#555' }}>Or type any location above</div>
        </div>
      )}
    </div>
  )
}

export default function Home() {
  const { profile, user } = useAuth()
  const [pushState, setPushState] = useState('wait')   // 'wait' = not known yet, so no banner flash
  const [pushBannerDismissed, setPushBannerDismissed] = useState(() => { try { return !!localStorage.getItem('push_banner_dismissed') } catch (_) { return false } })
  useEffect(() => watchPushState(setPushState), [])
  // One request at a time: on the first visit with alerts off, ask only for alerts. The pin pop-up waits for the next visit.
  const [alertsFirst, setAlertsFirst] = useState(() => { try { return !!sessionStorage.getItem('ck_alerts_visit') } catch (_) { return false } })
  useEffect(() => {
    if (pushState !== 'off' || pushBannerDismissed) return
    try {
      if (localStorage.getItem('ck_alerts_seen')) return
      localStorage.setItem('ck_alerts_seen', '1'); sessionStorage.setItem('ck_alerts_visit', '1')
      setAlertsFirst(true)
    } catch (_) {}
  }, [pushState])
  async function enableNotifs() {
    const s = await enablePush(user.id)
    setPushState(s)
    if (s === 'blocked') alert('Notifications are blocked for this site.\n\nTurn them on in your browser settings, then try again.')
  }
  function dismissPushBanner() { try { localStorage.setItem('push_banner_dismissed', '1') } catch (_) {}; setPushBannerDismissed(true) }
  const navigate = useNavigate()
  const [rides, setRides] = useState([])
  const [myBookedRideIds, setMyBookedRideIds] = useState(new Set())
  const [requests, setRequests] = useState([])
  const [bookedRideIds, setBookedRideIds] = useState(new Set())
  const [requestedRideIds, setRequestedRideIds] = useState(new Set())
  const [requestedMap, setRequestedMap] = useState({})   // ride_id -> pending booking_id
  const [bookedMap, setBookedMap] = useState({})         // ride_id -> confirmed booking_id
  const [myRequest, setMyRequest] = useState(null)
  const [loading, setLoading] = useState(true)
  const [search, setSearch] = useState('')
  const [filter, setFilter] = useState('all')
  const [showFilters, setShowFilters] = useState(false)
  const [filterFrom, setFilterFrom] = useState('')
  const [filterTo, setFilterTo] = useState('')
  const [filterDate, setFilterDate] = useState('all')
  const [filterTime, setFilterTime] = useState('all')
  // The day the user picked on the date strip is remembered for this app session, so anything that
  // redraws or reloads the screen (approving a request, an app update) comes back to the SAME day
  // instead of jumping to Today.
  const [selectedDate, setSelectedDateRaw] = useState(() => {
    const nowIST = new Date(Date.now() + 5.5 * 60 * 60 * 1000)
    const todayIST = nowIST.toISOString().split('T')[0]
    // Opened from the evening "rides on your route" message: ?day=2026-12-29, or ?day=next
    // (= tomorrow when tapped in the afternoon/evening, today when tapped the next morning).
    try {
      const want = new URLSearchParams(window.location.search).get('day')
      if (want) {
        window.history.replaceState(window.history.state, '', window.location.pathname)
        const tomorrowIST = new Date(nowIST.getTime() + 86400000).toISOString().split('T')[0]
        const iso = want === 'next' ? (nowIST.getUTCHours() < 12 ? todayIST : tomorrowIST) : want
        if (/^\d{4}-\d{2}-\d{2}$/.test(iso) && iso >= todayIST) { sessionStorage.setItem('ck_home_day', iso); sessionStorage.setItem('ck_skip_prompts', '1'); return iso }
      }
    } catch (_) {}
    try { const saved = sessionStorage.getItem('ck_home_day'); if (saved && saved >= todayIST) return saved } catch (_) {}
    return todayIST
  })
  const setSelectedDate = (iso) => { setSelectedDateRaw(iso); try { sessionStorage.setItem('ck_home_day', iso) } catch (_) {} }
  const didAutoDate = useRef((() => { try { return !!sessionStorage.getItem('ck_home_day') } catch (_) { return false } })())
  // On first load, if the default day (today) has no rides — common on
  // weekends when the commute engine doesn't post — jump to the soonest day
  // in the next 7 that actually has rides, so we never open on a blank day.
  useEffect(() => {
    if (didAutoDate.current || loading) return
    didAutoDate.current = true
    const off = 5.5 * 60 * 60 * 1000
    const dayCount = iso => rides.filter(r => r.ride_date === iso && visibleToMe(r)).length
    if (dayCount(selectedDate) > 0) return
    for (let i = 0; i < 7; i++) {
      const iso = new Date(Date.now() + off + i * 86400000).toISOString().split('T')[0]
      if (dayCount(iso) > 0) { setSelectedDate(iso); break }
    }
  }, [loading])
  const [selectedDriver, setSelectedDriver] = useState(null)
  const [showFromSug, setShowFromSug] = useState(false)
  const [showToSug, setShowToSug] = useState(false)
  const [suggestedRoutes, setSuggestedRoutes] = useState([])
  const [announcement, setAnnouncement] = useState('')
  const [maintenance, setMaintenance] = useState(false)
  const [popups, setPopups] = useState([])
  // 'wait' until settings load; then whether an admin popup is due on this visit (the pin prompt gives way to it).
  const [popupDue, setPopupDue] = useState('wait')
  // The user's saved daily commute — used to rank rides on their route first.
  const [myCommute, setMyCommute] = useState(null)
  useEffect(() => {
    if (!user?.id) return
    supabase.from('commute_schedules')
      .select('*')   // incl. home/office pins (25_point_pins.sql) for distances
      .eq('user_id', user.id).maybeSingle()
      .then(({ data }) => setMyCommute(data || null))
  }, [user?.id])
  // Pickup distance (m) from my pinned start, when it is within 3 km — else null. Used to sort and to mark "on your route".
  const nearPickup = (r) => {
    if (r.driver_id === user?.id) return null
    const d = rideDistances(r, myCommute)
    if (!d || d.pickupM == null || d.pickupM > NEAR_PICKUP_M) return null
    // It must also END on my side: an evening ride starting at my office but going across the city is not mine.
    if (d.dropM != null) return d.dropM <= 5000 ? d.pickupM : null
    const c = myCommute, evening = d.pickupFrom === 'office'
    const end = evening ? endScore(profile?.city, c.home_label, c.home_zone, r.to_location) : endScore(profile?.city, c.office_label, c.office_zone, r.to_location)
    return end >= 1.5 ? d.pickupM : null
  }

  // Fetch app settings
  useEffect(() => {
    async function fetchSettings() {
      const { data } = await supabase.from('app_settings').select('key,value')
      const map = {}
      ;(data||[]).forEach(s => { map[s.key] = s.value })
      setAnnouncement(map.announcement || '')
      setMaintenance(map.maintenance_mode === 'true')
      try {
        const v = map.home_popup ? JSON.parse(map.home_popup) : []
        const list = Array.isArray(v) ? v : (v && v.image_url ? [v] : [])
        setPopups(list)
        setPopupDue(nextPopup(list, profile) ? 'yes' : 'no')
      } catch (_) { setPopups([]); setPopupDue('no') }
    }
    fetchSettings()
  }, [])

  useEffect(() => { fetchSuggestedRoutes() }, [])

  // What has this user already booked (confirmed) or requested (pending)?
  // Used to badge the Home cards and to offer Message/Withdraw on a pending one.
  async function fetchMyBookings() {
    if (!user?.id) return
    const { data } = await supabase.from('bookings').select('id, ride_id, status')
      .eq('rider_id', user.id).in('status', ['confirmed', 'pending'])
    if (!data) return
    const conf = data.filter(b => b.status === 'confirmed')
    const pend = data.filter(b => b.status === 'pending')
    setBookedRideIds(new Set(conf.map(b => b.ride_id)))
    setRequestedRideIds(new Set(pend.map(b => b.ride_id)))
    const rMap = {}; pend.forEach(b => { rMap[b.ride_id] = b.id }); setRequestedMap(rMap)
    const bMap = {}; conf.forEach(b => { bMap[b.ride_id] = b.id }); setBookedMap(bMap)
  }
  useEffect(() => { fetchMyBookings() }, [user?.id])

  // Who sees a ride on Home:
  //  - paused rides: only the owner
  //  - FULL rides: the owner (to approve the last request), and riders who hold
  //    a seat or a pending request on it (their booked card must not vanish).
  //    Everyone else can't book it, so it's hidden.
  function visibleToMe(r) {
    const mine = r.driver_id === user?.id
    // A ride that has already left stays on Home for 1 hour for the owner and its riders (they are
    // on the road: they still need the card, the rider list and chat). Others lose it after 10 min.
    if (!mine && !bookedRideIds.has(r.id) && !requestedRideIds.has(r.id) && minutesSinceDeparture(r) > 10) return false
    if (r.paused && !mine) return false
    if (r.status === 'full' && !mine && !bookedRideIds.has(r.id) && !requestedRideIds.has(r.id)) return false
    return true
  }

  async function withdrawRequest(bookingId) {
    if (!confirm('Withdraw your request?\n\nThe seat is released and nothing was charged.')) return
    const { data, error } = await supabase.rpc('cancel_pending_request', { p_booking_id: bookingId })
    if (error || !data?.success) { alert(data?.error || 'Could not withdraw. Please try again.'); return }
    await fetchMyBookings(); await fetchRides({ silent: true })
  }

  const hasActiveFilters = filterFrom || filterTo || filterDate !== 'all' || filterTime !== 'all'

  // Matching: extract first meaningful keyword from location
  function keyWord(loc) {
    return (loc || '').toLowerCase().split(/[\s,]+/).find(w => w.length > 2) || ''
  }

  // matchScore: checks from/to AND via (route_description)
  // rideVia = the driver's via/route_description field
  function matchScore(fromA, toA, fromB, toB, rideVia = '') {
    const fk = keyWord(fromA), tk = keyWord(toA)
    const searchText = `${fromB} ${toB} ${rideVia}`.toLowerCase()
    const fromMatch = fk && searchText.includes(fk)
    const toMatch = tk && (toB || '').toLowerCase().includes(tk)
    // Via match: rider's FROM is along driver's route
    const viaMatch = fk && rideVia?.toLowerCase().includes(fk)
    return (fromMatch ? 2 : 0) + (toMatch ? 2 : 0) + (viaMatch ? 1 : 0)
  }

  useEffect(() => {
    fetchRides()
    fetchRequests()

    const channel = supabase
      .channel('rides-changes')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'rides' }, () => fetchRides({ silent: true }))
      .subscribe()

    return () => supabase.removeChannel(channel)
  }, [])

  async function fetchSuggestedRoutes() {
    if (!user?.id) return
    // Most-travelled routes from the user's booking HISTORY, so they can book
    // the same route again. Includes completed + confirmed (their past and
    // present rides) — NOT limited to active bookings, so these still show even
    // when the user currently has nothing booked.
    const { data } = await supabase
      .from('bookings')
      .select('rides(from_location, to_location)')
      .eq('rider_id', user.id)
      .in('status', ['confirmed', 'completed'])
      .order('created_at', { ascending: false })
      .limit(30)
    if (!data) return
    // Count route frequency
    const routeCount = {}
    data.forEach(b => {
      if (b.rides?.from_location && b.rides?.to_location) {
        const key = `${b.rides.from_location}||${b.rides.to_location}`
        routeCount[key] = (routeCount[key] || 0) + 1
      }
    })
    const top = Object.entries(routeCount)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 3)
      .map(([key]) => {
        const [from, to] = key.split('||')
        return { from, to }
      })
    setSuggestedRoutes(top)
  }

  async function fetchRequests() {
    const istOffset = 5.5 * 60 * 60 * 1000
    const today = new Date(Date.now() + istOffset).toISOString().split('T')[0]

    const q = (cols) => supabase
      .from('ride_requests')
      .select(`*, profiles(${cols})`)
      .eq('status', 'active')
      .gte('ride_date', today)
      .order('created_at', { ascending: false })
    // A request has no city of its own, so the requester's city is read with it.
    let { data, error } = await q('full_name, is_verified, work_email, work_email_verified, email, city')
    if (error) ({ data } = await q('full_name, is_verified, work_email, work_email_verified, email'))   // never lose the list over one column

    // Only requests from my own city (mine always), and not ones whose time passed over an hour ago.
    const myCity = profile?.city || 'Hyderabad'
    setRequests((data || []).filter(r => {
      if (r.rider_id === user?.id) return true
      if (r.profiles && 'city' in r.profiles && (r.profiles.city || 'Hyderabad') !== myCity) return false
      return minutesSinceDeparture(r) <= 60
    }))

    // Check if current user has an active request
    const mine = (data || []).find(r => r.rider_id === user?.id)
    setMyRequest(mine || null)
  }

  async function cancelMyRequest() {
    if (!myRequest) return
    if (!confirm('Cancel your ride request?\n\nCar owners will no longer see it.')) return
    const { error } = await supabase.from('ride_requests')
      .update({ status: 'cancelled' })
      .eq('id', myRequest.id).eq('rider_id', user.id)
    if (error) { alert('Could not cancel. Please try again.'); return }
    setMyRequest(null)
    fetchRequests()
  }

  // silent = refresh the list in place. Without it the whole list is replaced by the loading
  // spinner, which throws the user back to the top of the page.
  async function fetchRides({ silent = false } = {}) {
    if (!silent) setLoading(true)

    // Use IST date (UTC+5:30) not UTC date — critical for India
    const now = new Date()
    const istOffset = 5.5 * 60 * 60 * 1000
    const istNow = new Date(now.getTime() + istOffset)
    const today = istNow.toISOString().split('T')[0]

    // Show the next 7 days so the date strip can browse the week
    const weekEnd = new Date(istNow.getTime() + 6 * 86400000).toISOString().split('T')[0]

    const { data, error } = await supabase
      .from('rides')
      .select('*, profiles(full_name, vehicle_model, vehicle_number, avg_rating, is_verified, email, work_email, work_email_verified, avatar_url)')
      // Full rides are fetched too; visibleToMe() decides who sees them.
      .in('status', ['active', 'full'])
      .gte('ride_date', today)
      .lte('ride_date', weekEnd)
      .eq('city', profile?.city || 'Hyderabad')
      .order('ride_date', { ascending: true })
      .order('ride_time', { ascending: true })

    if (!error) {
      // Hide today's rides that departed more than 1 hour ago (IST-consistent)
      // Current time in IST minutes-since-midnight
      const istNowTime = new Date(now.getTime() + istOffset)
      const nowMinutes = istNowTime.getUTCHours() * 60 + istNowTime.getUTCMinutes()
      const fresh = (data || []).filter(ride => {
        if (ride.ride_date !== today) return true
        if (!ride.ride_time) return true
        const [h, m] = ride.ride_time.split(':')
        const rideMinutes = parseInt(h) * 60 + parseInt(m)
        // Keep rides that left up to 60 minutes ago. visibleToMe() then shows those only to the
        // people ON the ride (owner + riders); everyone else stops seeing a ride 10 minutes after it leaves.
        return rideMinutes >= (nowMinutes - 60)
      })
      setRides(fresh)
    }
    setLoading(false)
  }

  const istOffset = 5.5 * 60 * 60 * 1000
  const today = new Date(Date.now() + istOffset).toISOString().split('T')[0]
  const tomorrow = new Date(Date.now() + istOffset + 86400000).toISOString().split('T')[0]

  async function togglePause(ride) {
    // Reversible on/off. Off = hidden from riders & not bookable; On = live again.
    if (!ride.paused) {
      const open = await openBookings(ride.id)
      if (!open) { alert('Could not check who booked this ride. Please check your internet and try again.'); return }
      if (open.confirmed.length) {
        // With a confirmed rider this is a real cancellation: it cannot be switched on again.
        if (!confirm(`Cancel this ride?\n\n${whoIsAffected(open)}\n\nEveryone is told. You cannot turn this ride on again.`)) return
        const { data, error } = await supabase.rpc('cancel_ride_by_driver', { p_ride_id: ride.id, p_driver_id: user.id })
        if (error || !data?.success) { alert('Could not update this ride. Please try again.'); return }
        fetchRides({ silent: true }); return
      }
      if (open.waiting.length) {
        if (!confirm(`Turn this ride off?\n\n${whoIsAffected(open)}\n\nThey are told. You can turn the ride on again later.`)) return
        for (const b of open.waiting) {
          const { data, error } = await supabase.rpc('decline_booking', { p_booking_id: b.id, p_driver_id: user.id })
          // "No longer pending" = the rider withdrew meanwhile, which is fine.
          if (error || (!data?.success && !/no longer pending/i.test(data?.error || ''))) { alert('Could not answer the waiting request, so the ride is still on. Please try again.'); fetchRides({ silent: true }); return }
        }
      }
    }
    const { error } = await supabase.from('rides').update({ paused: !ride.paused }).eq('id', ride.id).eq('driver_id', user.id)
    if (error) { alert('Could not update this ride. Please try again.'); return }
    fetchRides({ silent: true })
  }

  const filtered = rides.filter(r => {
    if (!visibleToMe(r)) return false
    if (filter === 'to_office' && r.ride_type !== 'to_office') return false
    if (filter === 'to_home' && r.ride_type !== 'to_home') return false
    // Only apply MANUAL filters (from the filter panel) — never auto-hide based on request
    if (filterFrom && !r.from_location?.toLowerCase().includes(filterFrom.toLowerCase())
      && !r.route_description?.toLowerCase().includes(filterFrom.toLowerCase())) return false
    if (filterTo && !r.to_location?.toLowerCase().includes(filterTo.toLowerCase())
      && !r.route_description?.toLowerCase().includes(filterTo.toLowerCase())) return false
    // The date strip is the primary day selector
    if (r.ride_date !== selectedDate) return false
    if (filterTime === 'morning') {
      const hr = parseInt(r.ride_time?.split(':')[0] || 0)
      if (hr >= 12) return false
    }
    if (filterTime === 'evening') {
      const hr = parseInt(r.ride_time?.split(':')[0] || 0)
      if (hr < 12) return false
    }
    if (search) {
      const q = search.toLowerCase()
      return r.from_location?.toLowerCase().includes(q) || r.to_location?.toLowerCase().includes(q) || r.route_description?.toLowerCase().includes(q)
    }
    return true
  }).sort((a, b) => {
    // 0) Rides whose pinned pickup is within 3 km of my pinned start come first. Among those, by
    //    departure time (sorting them by distance put a 3:30 pm ride above the 9:00 am one).
    const na = nearPickup(a), nb = nearPickup(b)
    if ((na != null) !== (nb != null)) return na != null ? -1 : 1
    if (na != null && nb != null) {
      const t = String(a.ride_time || '').localeCompare(String(b.ride_time || ''))
      if (t !== 0) return t
      return na - nb
    }
    // 1) Rides on the rider's saved commute first (same area > same zone > none)
    const ca = commuteScore(myCommute, a, profile?.city), cb = commuteScore(myCommute, b, profile?.city)
    if (cb !== ca) return cb - ca
    // 2) Then match against an open ride request, if they posted one
    if (myRequest) {
      const sa = matchScore(myRequest.from_location, myRequest.to_location, a.from_location, a.to_location, a.route_description)
      const sb = matchScore(myRequest.from_location, myRequest.to_location, b.from_location, b.to_location, b.route_description)
      if (sb !== sa) return sb - sa
    }
    // 3) Then by departure time — nobody ever sees an empty page
    return String(a.ride_time || '').localeCompare(String(b.ride_time || ''))
  })
  // "On your route" = pickup within 3 km of my pin, or at least one end matches the commute by area/zone.
  const isOnRoute = (r) => !!myCommute && (nearPickup(r) != null || commuteScore(myCommute, r, profile?.city) >= 1.5)
  const onRouteCount = myCommute ? filtered.filter(r => r.driver_id !== user?.id && isOnRoute(r)).length : 0
  // Rider requests, most relevant first: ones on MY commute route, then the rest of my city.
  const reqOnRoute = (r) => !!myCommute && commuteScore(myCommute, r, profile?.city) >= 1.5
  const sortedRequests = [...requests].sort((a, b) => (reqOnRoute(b) ? 1 : 0) - (reqOnRoute(a) ? 1 : 0))
  // The banner above the rides interrupts, so it shows only requests an owner can serve: on my route
  // when I have a commute saved, otherwise anything in my city.
  const bannerRequests = sortedRequests.filter(r => r.rider_id !== user?.id && (!myCommute || reqOnRoute(r)))
  // Nudge: rides have exact pickup pins, but I haven't pinned my own home/office yet.
  const myPinsMissing = !!myCommute && myCommute.home_lat == null && myCommute.office_lat == null
  const ridesHavePins = filtered.some(r => r.driver_id !== user?.id && r.pickup_lat != null)
  const [pinNudgeHidden, setPinNudgeHidden] = useState(() => { try { return localStorage.getItem('ck_pin_nudge_hidden') === '1' } catch (_) { return false } })


  // Pull to refresh
  const touchStartY = useRef(null)
  const scrollRef = useRef(null)
  function onTouchStart(e) { touchStartY.current = e.touches[0].clientY }
  function onTouchEnd(e) {
    if (!touchStartY.current) return
    const diff = e.changedTouches[0].clientY - touchStartY.current
    if (diff > 80 && scrollRef.current?.scrollTop === 0) { fetchRides(); fetchRequests() }
    touchStartY.current = null
  }

  const liveFromLocations = rides.map(r => r.from_location).filter(Boolean)
  const liveToLocations = rides.map(r => r.to_location).filter(Boolean)

  const timeOfDay = () => {
    const h = new Date().getHours()
    if (h < 12) return 'Good Morning'
    if (h < 17) return 'Good Afternoon'
    return 'Good Evening'
  }

  // Bottom sheet state
  const [sheetRide, setSheetRide] = useState(null)


  return (
    <div
      ref={scrollRef}
      onTouchStart={onTouchStart}
      onTouchEnd={onTouchEnd}
      style={{ background: '#f1f5f9', minHeight: '100vh', paddingBottom: 90, overflowY: 'auto' }}
    >
      {/* Maintenance Mode Screen — admin bypasses */}
      {maintenance && !profile?.is_admin && (
        <div style={{ position: 'fixed', inset: 0, background: '#0a0a0a', zIndex: 9999, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', padding: 32 }}>
          <div style={{ fontSize: 64, marginBottom: 24 }}>🔧</div>
          <div style={{ fontSize: 24, fontWeight: 900, color: '#fff', marginBottom: 12, textAlign: 'center' }}>Under Maintenance</div>
          <div style={{ fontSize: 14, color: '#888', textAlign: 'center', lineHeight: 1.6 }}>
            CarpoolKaro is undergoing scheduled maintenance. We'll be back shortly!
          </div>
          <div style={{ marginTop: 32, fontSize: 12, color: '#555' }}>support@carpoolkaro.com</div>
        </div>
      )}

      {/* Announcement Banner */}
      {announcement && (
        <div style={{ background: 'linear-gradient(135deg,#f59e0b,#facc15)', padding: '10px 16px', display: 'flex', alignItems: 'center', gap: 8 }}>
          <span style={{ fontSize: 16, flexShrink: 0 }}>📢</span>
          <span style={{ fontSize: 13, fontWeight: 600, color: '#111', flex: 1 }}>{announcement}</span>
        </div>
      )}

      {/* ── HEADER ── */}
      <div style={{ background: '#fff', position: 'sticky', top: 0, zIndex: 40, boxShadow: '0 1px 8px rgba(0,0,0,0.06)' }}>
        {/* Top bar */}
        <div id="tour-header" style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '12px 16px 8px' }}>
          {/* Small logo */}
          <img src="/logo.png" alt="CarpoolKaro" style={{ height: 32, width: 'auto', flexShrink: 0 }} />
          {/* Location + greeting */}
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 3 }}>
              <span style={{ fontSize: 10, color: '#94a3b8' }}>📍</span>
              <span style={{ fontSize: 11, fontWeight: 700, color: '#64748b' }}>{profile?.city || 'Hyderabad'}</span>
            </div>
            <div style={{ fontSize: 14, fontWeight: 800, color: '#0f172a', lineHeight: 1.2, letterSpacing: '-0.3px' }}>
              {timeOfDay()}, <span style={{ color: '#f59e0b' }}>{profile?.full_name?.split(' ')[0] || 'there'}</span>! 👋
            </div>
          </div>
          {/* Profile avatar — taps to profile */}
          <div
            onClick={() => navigate('/profile')}
            style={{
              width: 36, height: 36, borderRadius: '50%', flexShrink: 0,
              background: 'linear-gradient(135deg,#facc15,#f59e0b)',
              display: 'flex', alignItems: 'center', justifyContent: 'center',
              fontWeight: 800, fontSize: 13, color: '#111', cursor: 'pointer',
              overflow: 'hidden', border: '2px solid #fef3c7',
            }}
          >
            {profile?.avatar_url
              ? <img src={profile.avatar_url} style={{ width: '100%', height: '100%', objectFit: 'cover', pointerEvents: 'none', WebkitTouchCallout: 'none' }} />
              : (profile?.full_name?.split(' ').map(w => w[0]).join('').slice(0,2).toUpperCase() || '?')
            }
          </div>
        </div>
        {/* Search */}
        <div style={{ padding: '0 16px 8px', display: 'flex', gap: 8 }}>
          <input
            placeholder="🔍 Search area or company..."
            style={{ flex: 1, padding: '8px 12px', borderRadius: 10, border: '1.5px solid #e2e8f0', fontSize: 12, background: '#f8fafc', color: '#111', outline: 'none', boxSizing: 'border-box' }}
            value={search} onChange={e => setSearch(e.target.value)}
          />
          <button onClick={() => setShowFilters(!showFilters)} style={{
            background: hasActiveFilters ? '#facc15' : '#f1f5f9', color: hasActiveFilters ? '#111' : '#64748b',
            border: 'none', borderRadius: 10, padding: '8px 12px', fontSize: 12, fontWeight: 600, cursor: 'pointer', flexShrink: 0,
            display: 'flex', alignItems: 'center', gap: 3,
          }}>
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round">
              <line x1="4" y1="6" x2="20" y2="6"/><line x1="8" y1="12" x2="16" y2="12"/><line x1="11" y1="18" x2="13" y2="18"/>
            </svg>
            {hasActiveFilters && <span style={{ fontSize: 9, fontWeight: 900 }}>{[filterFrom,filterTo,filterDate!=='all'?filterDate:'',filterTime!=='all'?filterTime:''].filter(Boolean).length}</span>}
          </button>
        </div>
        {/* Tabs */}
        <div id="tour-tabs" style={{ display: 'flex', gap: 6, padding: '0 16px 10px', overflowX: 'auto', scrollbarWidth: 'none' }}>
          {[['all','All Rides'],['to_office','🏢 Office'],['to_home','🏠 Home'],['requests','🙋 Requests']].map(([v,l]) => (
            <button key={v} onClick={() => setFilter(v)} style={{
              padding: '5px 14px', borderRadius: 20, border: 'none', cursor: 'pointer', whiteSpace: 'nowrap',
              background: filter === v ? '#0f172a' : '#f1f5f9',
              color: filter === v ? '#facc15' : '#64748b',
              fontWeight: filter === v ? 700 : 500, fontSize: 11,
            }}>
              {l}{v === 'requests' && requests.length > 0 ? ` (${requests.length})` : ''}
            </button>
          ))}
        </div>
        {/* Filters panel */}
        {showFilters && (
          <div style={{ padding: '10px 16px 12px', borderTop: '1px solid #f1f5f9' }}>
            <div style={{ display: 'flex', gap: 8, marginBottom: 8 }}>
              <LocationInput label="FROM" value={filterFrom} onChange={setFilterFrom} showSug={showFromSug} setShowSug={setShowFromSug} liveLocations={liveFromLocations} city={profile?.city} />
              <LocationInput label="TO" value={filterTo} onChange={setFilterTo} showSug={showToSug} setShowSug={setShowToSug} liveLocations={liveToLocations} city={profile?.city} />
            </div>
            <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap', marginBottom: 8 }}>
              {[['all','Any Time'],['morning','Morning'],['afternoon','Afternoon'],['evening','Evening']].map(([v,l]) => (
                <button key={v} onClick={() => setFilterTime(v)} style={{ padding: '4px 10px', borderRadius: 8, border: 'none', cursor: 'pointer', fontSize: 11, background: filterTime === v ? '#0f172a' : '#f1f5f9', color: filterTime === v ? '#facc15' : '#64748b', fontWeight: filterTime === v ? 700 : 400 }}>{l}</button>
              ))}
            </div>
            {hasActiveFilters && (
              <button onClick={() => { setFilterFrom(''); setFilterTo(''); setFilterDate('all'); setFilterTime('all') }}
                style={{ width: '100%', padding: '6px', background: '#f1f5f9', color: '#94a3b8', border: 'none', borderRadius: 8, fontSize: 11, cursor: 'pointer' }}>
                ✕ Clear filters
              </button>
            )}
          </div>
        )}
      </div>

      {/* ── CONTENT ── */}
      <div style={{ padding: '10px 14px' }}>

        {/* Enable-notifications nudge — the reliable (tap-based) way to subscribe,
            especially on iOS where the auto-prompt can't work. */}
        {pushState === 'off' && !pushBannerDismissed && (
          <div style={{ background: '#fffbeb', border: '1px solid #fde68a', borderRadius: 12, padding: '12px 14px', marginBottom: 12, display: 'flex', alignItems: 'center', gap: 10 }}>
            <div style={{ fontSize: 22 }}>🔔</div>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ fontSize: 13, fontWeight: 800, color: '#b45309' }}>Turn on ride alerts</div>
              <div style={{ fontSize: 11.5, color: '#92400e', lineHeight: 1.5 }}>Know the moment someone requests your ride — or a car owner approves yours.</div>
            </div>
            <button onClick={enableNotifs} style={{ flexShrink: 0, background: '#111', color: '#facc15', border: 'none', borderRadius: 10, padding: '9px 14px', fontSize: 13, fontWeight: 700, cursor: 'pointer' }}>Enable</button>
            <button onClick={dismissPushBanner} aria-label="Dismiss" style={{ flexShrink: 0, background: 'none', border: 'none', color: '#b45309', fontSize: 20, cursor: 'pointer', lineHeight: 1, padding: 0 }}>×</button>
          </div>
        )}

        {/* Date strip — browse rides across the week (Hopr-style) */}
        {filter !== 'requests' && (
          <div style={{ display: 'flex', gap: 8, overflowX: 'auto', paddingBottom: 10, marginBottom: 2 }}>
            {Array.from({ length: 7 }, (_, i) => {
              const d = new Date(Date.now() + istOffset + i * 86400000)
              const iso = d.toISOString().split('T')[0]
              // `d` carries IST wall-clock in its UTC fields. The weekday MUST be
              // read from those same UTC fields (getUTCDay) as the date number
              // (getUTCDate) — toLocaleDateString would re-apply the browser's
              // timezone and shift the label a day off.
              const WD = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
              const label = i === 0 ? 'Today' : i === 1 ? 'Tmrw' : WD[d.getUTCDay()]
              const count = rides.filter(r => r.ride_date === iso && visibleToMe(r)).length
              const active = selectedDate === iso
              return (
                <button key={iso} onClick={() => setSelectedDate(iso)} style={{
                  flex: '0 0 auto', minWidth: 58, padding: '8px 8px', borderRadius: 12, cursor: 'pointer',
                  border: active ? '2px solid #111' : '1.5px solid #e5e7eb',
                  background: active ? '#111' : '#fff', color: active ? '#facc15' : '#334155', textAlign: 'center',
                }}>
                  <div style={{ fontSize: 10, fontWeight: 700 }}>{label}</div>
                  <div style={{ fontSize: 15, fontWeight: 800, margin: '1px 0' }}>{d.getUTCDate()}</div>
                  <div style={{ fontSize: 9, fontWeight: 700, color: active ? '#facc15' : (count ? '#16a34a' : '#cbd5e1') }}>
                    {count ? count + (count > 1 ? ' rides' : ' ride') : '—'}
                  </div>
                </button>
              )
            })}
          </div>
        )}

        {/* Your active ride request — banner on the All Rides tab only */}
        {myRequest && filter === 'all' && (
          <div style={{ background: '#eff6ff', border: '1.5px solid #bfdbfe', borderRadius: 14, padding: '12px 14px', marginBottom: 12, display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
            <div style={{ minWidth: 0 }}>
              <div style={{ fontSize: 11, color: '#2563eb', fontWeight: 700, marginBottom: 2 }}>🙋 YOUR ACTIVE REQUEST</div>
              <div style={{ fontSize: 13, fontWeight: 700, color: '#111', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                {myRequest.from_location} → {myRequest.to_location}
              </div>
              <div style={{ fontSize: 11, color: '#666', marginTop: 1 }}>
                {myRequest.ride_date}{myRequest.ride_time ? ` · ${myRequest.ride_time}` : ''}
              </div>
            </div>
            <button onClick={cancelMyRequest} style={{ flexShrink: 0, padding: '8px 14px', background: '#fff', color: '#dc2626', border: '1.5px solid #fecaca', borderRadius: 10, fontSize: 12, fontWeight: 700, cursor: 'pointer' }}>
              Cancel
            </button>
          </div>
        )}

        {/* Rider requests for drivers */}
        {filter !== 'requests' && bannerRequests.length > 0 && (
          <div style={{ background: '#eff6ff', borderRadius: 12, padding: '10px 12px', marginBottom: 10, border: '1px solid #bfdbfe' }}>
            <div style={{ fontSize: 10, fontWeight: 700, color: '#2563eb', marginBottom: 5 }}>
              🙋 {bannerRequests.length} {bannerRequests.length === 1 ? 'RIDER' : 'RIDERS'} LOOKING FOR A RIDE{myCommute ? ' ON YOUR ROUTE' : ''}
            </div>
            {bannerRequests.slice(0,2).map(req => (
              <div key={req.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '4px 0', borderTop: '1px solid #dbeafe' }}>
                <div>
                  <div style={{ fontSize: 11, color: '#1e40af', fontWeight: 600 }}>{req.from_location} → {req.to_location}</div>
                  <div style={{ fontSize: 10, color: '#60a5fa' }}>{req.ride_time ? `${formatTime(req.ride_time)} · ` : ''}{new Date(req.ride_date).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}</div>
                </div>
                <button onClick={async () => {
                  await supabase.from('notifications').insert({ user_id: req.rider_id, type: 'booking', title: '🚗 A car owner can offer you a ride!', message: `Available for ${req.from_location} → ${req.to_location}.`, is_read: false })
                  alert('✅ Rider notified!')
                }} style={{ background: '#2563eb', color: '#fff', border: 'none', borderRadius: 6, padding: '3px 8px', fontSize: 10, fontWeight: 700, cursor: 'pointer', flexShrink: 0, marginLeft: 8 }}>Notify</button>
              </div>
            ))}
          </div>
        )}

        {/* Requests tab */}
        {filter === 'requests' ? (
          <div>
            <button onClick={() => navigate('/request')} style={{ width: '100%', padding: 13, background: '#0f172a', color: '#facc15', border: 'none', borderRadius: 12, fontSize: 14, fontWeight: 700, cursor: 'pointer', marginBottom: 12 }}>
              + Post My Ride Request
            </button>
            {sortedRequests.map(req => {
              const initials = req.profiles?.full_name?.split(' ').map(w => w[0]).join('').slice(0,2).toUpperCase() || '?'
              const co = getCompanyFromEmail(req.profiles?.work_email_verified ? req.profiles?.work_email : req.profiles?.email)
              return (
                <div key={req.id} style={{ background: '#fff', borderRadius: 14, padding: 14, marginBottom: 8, boxShadow: '0 1px 6px rgba(0,0,0,0.06)', border: req.rider_id === user?.id ? '2px solid #facc15' : '1px solid #f0f0f0' }}>
                  <div style={{ display: 'flex', gap: 10, alignItems: 'center', marginBottom: 8 }}>
                    <div style={{ width: 36, height: 36, borderRadius: '50%', background: '#7c3aed', color: '#fff', display: 'flex', alignItems: 'center', justifyContent: 'center', fontWeight: 700, fontSize: 13, flexShrink: 0 }}>{initials}</div>
                    <div style={{ flex: 1 }}>
                      <div style={{ fontWeight: 700, fontSize: 13, display: 'flex', alignItems: 'center', gap: 6 }}>
                        {req.profiles?.full_name}
                        {req.rider_id === user?.id && <span style={{ background: '#facc15', borderRadius: 5, padding: '1px 6px', fontSize: 9, fontWeight: 700, color: '#111' }}>YOURS</span>}
                        {req.rider_id !== user?.id && reqOnRoute(req) && <span style={{ background: '#dcfce7', borderRadius: 5, padding: '1px 6px', fontSize: 9, fontWeight: 700, color: '#166534' }}>ON YOUR ROUTE</span>}
                        {co && <span style={{ background: '#f8fafc', color: '#334155', fontSize: 9, padding: '1px 6px', borderRadius: 6, fontWeight: 700 }}>{co.name}</span>}
                      </div>
                      <div style={{ fontSize: 11, color: '#888' }}>Needs {req.seats_needed} seat{req.ride_time ? ` · ${formatTime(req.ride_time)}` : ''} · {new Date(req.ride_date).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}</div>
                    </div>
                    {req.rider_id !== user?.id && (
                      <button onClick={async () => {
                        await supabase.from('notifications').insert({ user_id: req.rider_id, type: 'booking', title: '🚗 Someone can offer you a ride!', message: `A car owner is available for ${req.from_location} → ${req.to_location}.`, is_read: false })
                        alert('✅ Rider notified!')
                      }} style={{ background: '#0f172a', color: '#facc15', border: 'none', borderRadius: 8, padding: '6px 10px', fontSize: 11, fontWeight: 700, cursor: 'pointer', flexShrink: 0 }}>🔔</button>
                    )}
                  </div>
                  <div style={{ fontSize: 12, fontWeight: 600, color: '#334155' }}>{req.from_location} → {req.to_location}</div>
                  {req.note && <div style={{ fontSize: 11, color: '#888', fontStyle: 'italic', marginTop: 4 }}>"{req.note}"</div>}
                  {req.rider_id === user?.id && (
                    <button onClick={cancelMyRequest} style={{ marginTop: 10, width: '100%', padding: 9, background: '#fff', color: '#dc2626', border: '1.5px solid #fecaca', borderRadius: 10, fontSize: 12, fontWeight: 700, cursor: 'pointer' }}>
                      🗑️ Cancel My Request
                    </button>
                  )}
                </div>
              )
            })}
          </div>
        ) : loading ? (
          <div>{[1,2,3,4].map(i => (
            <div key={i} style={{ background: '#fff', borderRadius: 14, padding: 14, marginBottom: 8, height: 80, boxShadow: '0 1px 4px rgba(0,0,0,0.05)' }}>
              <div style={{ width: '50%', height: 9, background: '#f1f5f9', borderRadius: 5, marginBottom: 8 }} />
              <div style={{ width: '80%', height: 11, background: '#f1f5f9', borderRadius: 5, marginBottom: 8 }} />
              <div style={{ width: '40%', height: 9, background: '#f1f5f9', borderRadius: 5 }} />
            </div>
          ))}</div>
        ) : filtered.length === 0 ? (
          <div style={{ textAlign: 'center', padding: 60 }}>
            <div style={{ fontSize: 44 }}>🔍</div>
            <div style={{ color: '#334155', fontWeight: 700, marginTop: 12, fontSize: 15 }}>No rides found</div>
            <div style={{ color: '#94a3b8', fontSize: 12, marginTop: 6 }}>
              {search ? `No rides matching "${search}"` : 'Pull down to refresh'}
            </div>
            <button onClick={() => navigate('/post')} style={{ marginTop: 16, padding: '10px 20px', background: '#0f172a', color: '#facc15', border: 'none', borderRadius: 10, fontWeight: 700, fontSize: 13, cursor: 'pointer' }}>
              + Post a Ride
            </button>
          </div>
        ) : (
          <div>
            {myPinsMissing && ridesHavePins && !pinNudgeHidden && (
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, background: '#eff6ff', border: '1px solid #bfdbfe', borderRadius: 12, padding: '10px 12px', marginBottom: 10 }}>
                <div onClick={() => navigate('/commute')} style={{ flex: 1, cursor: 'pointer' }}>
                  <div style={{ fontSize: 13, fontWeight: 700, color: '#1e3a8a' }}>📍 See how far each pickup is from you</div>
                  <div style={{ fontSize: 11.5, color: '#3b82f6', marginTop: 2 }}>Pin your home and office once — closest rides come first. Tap to set →</div>
                </div>
                <button onClick={() => { setPinNudgeHidden(true); try { localStorage.setItem('ck_pin_nudge_hidden', '1') } catch (_) {} }}
                  aria-label="Hide" style={{ background: 'none', border: 'none', color: '#93c5fd', fontSize: 18, cursor: 'pointer', padding: 0 }}>✕</button>
              </div>
            )}
            {/* MY RIDES shown at top — slightly bigger */}
            {filtered.filter(r => r.driver_id === user?.id).map(ride => (
              <MyRideCard key={ride.id} ride={ride} navigate={navigate} getCompanyFromEmail={getCompanyFromEmail} onTogglePause={togglePause} onChanged={() => fetchRides({ silent: true })} />
            ))}
            {/* ALL OTHER RIDES — compact. Rides on the rider's commute come first,
                then a divider, then everything else by time. */}
            {filtered.filter(r => r.driver_id !== user?.id).map((ride, i, arr) => {
              const onRoute = onRouteCount > 0 && isOnRoute(ride)
              const prevOnRoute = i > 0 && isOnRoute(arr[i - 1])
              const showHeader = onRouteCount > 0 && (i === 0 || (prevOnRoute && !onRoute))
              return (
                <div key={ride.id}>
                  {showHeader && (
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, margin: i === 0 ? '4px 0 8px' : '14px 0 8px' }}>
                      <span style={{ fontSize: 11, fontWeight: 800, color: onRoute ? '#15803d' : '#64748b', letterSpacing: 0.5 }}>
                        {onRoute ? `🎯 ON YOUR ROUTE · ${onRouteCount}` : 'OTHER RIDES'}
                      </span>
                      <div style={{ flex: 1, height: 1, background: '#e5e7eb' }} />
                    </div>
                  )}
                  <CompactRideCard ride={ride} dist={rideDistances(ride, myCommute)} onTap={() => setSheetRide(ride)} getCompanyFromEmail={getCompanyFromEmail} myStatus={bookedRideIds.has(ride.id) ? 'booked' : requestedRideIds.has(ride.id) ? 'requested' : null} myBookingId={requestedMap[ride.id] || bookedMap[ride.id]} onMessage={(id) => navigate(`/chat/${id}`)} onWithdraw={withdrawRequest} onPay={() => navigate(`/book/${ride.id}`)} />
                </div>
              )
            })}
          </div>
        )}
      </div>

      {/* ── BOTTOM SHEET ── */}
      {sheetRide && (
        <div
          onClick={() => setSheetRide(null)}
          style={{ position: 'fixed', inset: 0, background: 'rgba(15,23,42,0.6)', zIndex: 100, display: 'flex', alignItems: 'flex-end' }}
        >
          <div
            onClick={e => e.stopPropagation()}
            style={{ background: '#fff', borderRadius: '24px 24px 0 0', width: '100%', maxHeight: '85vh', overflow: 'auto', padding: '0 20px 40px' }}
          >
            {/* Drag handle */}
            <div style={{ display: 'flex', justifyContent: 'center', padding: '12px 0 8px' }}>
              <div style={{ width: 40, height: 4, background: '#e2e8f0', borderRadius: 2 }} />
            </div>

            {/* Driver info */}
            {(() => {
              const emailForBadge = sheetRide.profiles?.work_email_verified ? sheetRide.profiles?.work_email : sheetRide.profiles?.email
              const co = getCompanyFromEmail(emailForBadge)
              const initials = sheetRide.profiles?.full_name?.split(' ').map(w => w[0]).join('').slice(0,2).toUpperCase() || '?'
              return (
                <>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 14, marginBottom: 20 }}>
                    <div style={{ width: 54, height: 54, borderRadius: '50%', background: 'linear-gradient(135deg,#6366f1,#8b5cf6)', color: '#fff', display: 'flex', alignItems: 'center', justifyContent: 'center', fontWeight: 800, fontSize: 18, flexShrink: 0, overflow: 'hidden' }}>
                      {sheetRide.profiles?.avatar_url ? <img src={sheetRide.profiles.avatar_url} style={{ width: '100%', height: '100%', objectFit: 'cover', pointerEvents: 'none', WebkitTouchCallout: 'none' }} /> : initials}
                    </div>
                    <div style={{ flex: 1 }}>
                      <div style={{ fontSize: 17, fontWeight: 800, color: '#0f172a', display: 'flex', alignItems: 'center', gap: 6 }}>
                        {sheetRide.profiles?.full_name}
                        {sheetRide.profiles?.is_verified && <span style={{ color: '#3b82f6', fontSize: 13 }}>✓</span>}
                      </div>
                      <div style={{ display: 'flex', gap: 6, marginTop: 4, flexWrap: 'wrap' }}>
                        {co && <span style={{ background: '#f8fafc', border: '1px solid #e2e8f0', color: '#334155', fontSize: 10, padding: '2px 8px', borderRadius: 8, fontWeight: 700 }}>🏢 {co.name}</span>}
                        {sheetRide.profiles?.avg_rating > 0 && <span style={{ background: '#fef9c3', color: '#854d0e', fontSize: 10, padding: '2px 8px', borderRadius: 8, fontWeight: 700 }}>⭐ {Number(sheetRide.profiles.avg_rating).toFixed(1)}</span>}
                      </div>
                    </div>
                  </div>

                  {/* Car — plate masked on the public list; full number shows
                      in My Rides → I Booked after booking. */}
                  <div style={{ background: '#f8fafc', borderRadius: 14, padding: '12px 16px', marginBottom: 16 }}>
                    <div style={{ fontSize: 11, color: '#94a3b8', marginBottom: 2 }}>Vehicle</div>
                    <div style={{ fontSize: 14, fontWeight: 700, color: '#0f172a' }}>
                      {(() => {
                        const model = sheetRide.vehicle_model || sheetRide.profiles?.vehicle_model || 'Car'
                        const full = sheetRide.vehicle_number || sheetRide.profiles?.vehicle_number || ''
                        const booked = bookedRideIds.has(sheetRide.id)
                        const shown = !full ? '—' : booked ? full : (full.replace(/\s/g, '').slice(0, 4) + '****')
                        return `${model} · ${shown}`
                      })()}
                    </div>
                    {(sheetRide.vehicle_number || sheetRide.profiles?.vehicle_number) && !bookedRideIds.has(sheetRide.id) && (
                      <div style={{ fontSize: 10, color: '#94a3b8', marginTop: 4 }}>
                        🔒 Full number shown in "My Rides" after you book
                      </div>
                    )}
                  </div>

                  {/* Route */}
                  <div style={{ marginBottom: 16 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 10 }}>
                      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 4 }}>
                        <div style={{ width: 10, height: 10, borderRadius: '50%', background: '#3b82f6' }} />
                        <div style={{ width: 2, height: 20, background: '#e2e8f0' }} />
                        <div style={{ width: 10, height: 10, borderRadius: '50%', background: '#f59e0b' }} />
                      </div>
                      <div style={{ flex: 1 }}>
                        <div style={{ fontSize: 14, fontWeight: 700, color: '#0f172a', marginBottom: 16 }}>{sheetRide.from_location}</div>
                        <div style={{ fontSize: 14, fontWeight: 700, color: '#0f172a' }}>{sheetRide.to_location}</div>
                      </div>
                    </div>
                    <PickupPoints ride={sheetRide} />
                    <DistanceLine dist={rideDistances(sheetRide, myCommute)} style={{ marginTop: -4, marginBottom: 10 }} />
                    {sheetRide.route_description && (
                      <div style={{ background: '#f0f9ff', borderRadius: 10, padding: '8px 12px', display: 'flex', alignItems: 'center', gap: 6, marginBottom: 10 }}>
                        <span style={{ fontSize: 13 }}>🛣️</span>
                        <div>
                          <div style={{ fontSize: 10, color: '#0284c7', fontWeight: 700 }}>VIA</div>
                          <div style={{ fontSize: 13, color: '#0369a1', fontWeight: 600 }}>{sheetRide.route_description}</div>
                        </div>
                      </div>
                    )}
                    <div style={{ display: 'flex', gap: 8 }}>
                      <div style={{ flex: 1, background: '#f8fafc', borderRadius: 10, padding: '8px 12px', textAlign: 'center' }}>
                        <div style={{ fontSize: 10, color: '#94a3b8' }}>Time</div>
                        <div style={{ fontSize: 13, fontWeight: 700, color: '#0f172a' }}>{formatTime(sheetRide.ride_time)}</div>
                      </div>
                      <div style={{ flex: 1, background: '#f8fafc', borderRadius: 10, padding: '8px 12px', textAlign: 'center' }}>
                        <div style={{ fontSize: 10, color: '#94a3b8' }}>Date</div>
                        <div style={{ fontSize: 13, fontWeight: 700, color: '#0f172a' }}>{new Date(sheetRide.ride_date).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}</div>
                      </div>
                      <div style={{ flex: 1, background: '#f8fafc', borderRadius: 10, padding: '8px 12px', textAlign: 'center' }}>
                        <div style={{ fontSize: 10, color: '#94a3b8' }}>Seats</div>
                        <div style={{ fontSize: 13, fontWeight: 700, color: '#0f172a' }}>{sheetRide.seats_available} left</div>
                      </div>
                    </div>
                  </div>

                  {/* Fare + fee */}
                  <div style={{ background: '#f0fdf4', borderRadius: 12, padding: '10px 16px', marginBottom: 20, display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <div>
                      <div style={{ fontSize: 22, fontWeight: 900, color: '#15803d' }}>₹{sheetRide.fare}</div>
                      <div style={{ fontSize: 10, color: '#86efac' }}>per seat</div>
                    </div>
                    <div style={{ fontSize: 11, color: '#6b7280', textAlign: 'right' }}>
                      + ₹2 fee<br/>only if approved
                    </div>
                  </div>

                  {/* Book button — opens the full booking page so the user can
                      choose how many seats (for friends/family) and see the
                      payment step. Booking 1 seat instantly here skipped seat
                      selection entirely. */}
                  <button
                    onClick={() => { setSheetRide(null); navigate(`/book/${sheetRide.id}`) }}
                    style={{ width: '100%', padding: 16, background: 'linear-gradient(135deg,#facc15,#f59e0b)', color: '#111', border: 'none', borderRadius: 16, fontSize: 16, fontWeight: 900, cursor: 'pointer', boxShadow: '0 6px 20px rgba(245,158,11,0.3)', letterSpacing: '-0.3px' }}>
                    Book Now — ₹{sheetRide.fare}
                  </button>
                </>
              )
            })()}
          </div>
        </div>
      )}

      <WhatsAppChannel />
      <BottomNav />
      <GuidedTour />
      {!maintenance && <HomePopup popups={popups} />}
      {!maintenance && <PinPrompt commute={myCommute} onSaved={c => setMyCommute(m => ({ ...m, ...c }))} blocked={popupDue !== 'no' || pushState === 'wait' || alertsFirst} />}
      {selectedDriver && <DriverProfileModal driverId={selectedDriver} onClose={() => setSelectedDriver(null)} />}
    </div>
  )
}

// ── COMPACT RIDE CARD (other rides) ──
function CompactRideCard({ ride, dist, onTap, getCompanyFromEmail, myStatus, myBookingId, onMessage, onWithdraw, onPay }) {
  const emailForBadge = ride.profiles?.work_email_verified ? ride.profiles?.work_email : ride.profiles?.email
  const co = getCompanyFromEmail(emailForBadge)
  const initials = ride.profiles?.full_name?.split(' ').map(w => w[0]).join('').slice(0,2).toUpperCase() || '?'
  const seatsLeft = ride.seats_available || 0
  const seatsColor = seatsLeft === 1 ? '#dc2626' : seatsLeft === 2 ? '#ea580c' : '#16a34a'

  const carModel = ride.vehicle_model || ride.profiles?.vehicle_model || 'Car'
  const fullPlate = ride.vehicle_number || ride.profiles?.vehicle_number || ''
  // Plate is masked on the public list. Once this rider's seat is CONFIRMED the
  // full number shows here, because this card stays on Home until the ride
  // leaves and the rider needs the plate at pickup.
  const plate = !fullPlate ? '' : myStatus === 'booked' ? fullPlate : (fullPlate.replace(/\s/g, '').slice(0, 4) + '****')

  return (
    <div onClick={onTap}
      style={{ background: '#fff', borderRadius: 14, padding: '12px 14px', marginBottom: 8, boxShadow: '0 1px 6px rgba(0,0,0,0.06)', cursor: 'pointer', border: myStatus ? `1.5px solid ${myStatus === 'booked' ? '#86efac' : '#fde68a'}` : '1px solid #f1f5f9' }}>

      {/* Your status on this ride — so you know you already requested/booked it */}
      {myStatus && (
        <div style={{ marginBottom: 8, display: 'inline-flex', alignItems: 'center', gap: 5, background: myStatus === 'booked' ? '#f0fdf4' : '#fffbeb', color: myStatus === 'booked' ? '#15803d' : '#b45309', border: `1px solid ${myStatus === 'booked' ? '#bbf7d0' : '#fde68a'}`, borderRadius: 20, padding: '3px 10px', fontSize: 11, fontWeight: 800 }}>
          {myStatus === 'booked' ? '✅ You booked this' : '⏳ Requested · awaiting owner approval'}
        </div>
      )}

      {/* Driver + price row */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 10 }}>
        <div style={{ width: 36, height: 36, borderRadius: '50%', background: 'linear-gradient(135deg,#6366f1,#8b5cf6)', color: '#fff', display: 'flex', alignItems: 'center', justifyContent: 'center', fontWeight: 700, fontSize: 12, flexShrink: 0, overflow: 'hidden' }}>
          {ride.profiles?.avatar_url ? <img src={ride.profiles.avatar_url} style={{ width: '100%', height: '100%', objectFit: 'cover', pointerEvents: 'none' }} /> : initials}
        </div>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ fontSize: 13.5, fontWeight: 800, color: '#0f172a', display: 'flex', alignItems: 'center', gap: 5 }}>
            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{ride.profiles?.full_name}</span>
            {ride.profiles?.is_verified && <span style={{ color: '#3b82f6', fontSize: 11, flexShrink: 0 }}>✓</span>}
          </div>
          <div style={{ fontSize: 11, color: '#64748b', display: 'flex', alignItems: 'center', gap: 6 }}>
            {ride.profiles?.avg_rating > 0 && <span style={{ color: '#b45309', fontWeight: 700 }}>⭐ {Number(ride.profiles.avg_rating).toFixed(1)}</span>}
            {co && <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{co.name}</span>}
          </div>
        </div>
        <div style={{ textAlign: 'right', flexShrink: 0 }}>
          <div style={{ fontSize: 17, fontWeight: 900, color: '#0f172a' }}>₹{ride.fare}</div>
          <div style={{ fontSize: 10.5, fontWeight: 700, color: seatsColor }}>{seatsLeft} seat{seatsLeft !== 1 ? 's' : ''} left</div>
        </div>
      </div>

      {/* Route */}
      <div style={{ background: '#f8fafc', borderRadius: 8, padding: '8px 11px', display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8 }}>
        <span style={{ width: 7, height: 7, borderRadius: '50%', background: '#3b82f6', flexShrink: 0 }} />
        <span style={{ fontSize: 13, fontWeight: 700, color: '#0f172a', flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{ride.from_location}</span>
        <span style={{ fontSize: 12, color: '#94a3b8', flexShrink: 0 }}>→</span>
        <span style={{ fontSize: 13, fontWeight: 700, color: '#0f172a', flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', textAlign: 'right' }}>{ride.to_location}</span>
        <span style={{ width: 7, height: 7, borderRadius: '50%', background: '#f59e0b', flexShrink: 0 }} />
      </div>
      {/* Exact pickup/drop: a hint on the list, the full version with map links once booked */}
      {myStatus === 'booked' ? <PickupPoints ride={ride} style={{ marginTop: -2, marginBottom: 8 }} /> : <PickupPoints ride={ride} compact style={{ marginTop: -4, marginBottom: 4, paddingLeft: 2 }} />}
      <DistanceLine dist={dist} style={{ paddingLeft: 2 }} />

      {/* Time + car — the details users said were missing */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 14, fontSize: 12, color: '#475569', flexWrap: 'wrap' }}>
        <span style={{ display: 'flex', alignItems: 'center', gap: 4, fontWeight: 600 }}>
          🕐 {formatTime(ride.ride_time)} · {new Date(ride.ride_date).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}
        </span>
        <span style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
          🚗 {carModel}{plate ? ` · ` : ''}{plate && <b style={myStatus === 'booked' ? { color: '#0f172a', letterSpacing: 0.5 } : undefined}>{plate}</b>}
        </span>
      </div>

      {/* Rider's actions — mirror the owner card so it's not a dead end */}
      {myStatus === 'requested' && myBookingId && (
        <div style={{ display: 'flex', gap: 8, marginTop: 10 }}>
          <button onClick={(e) => { e.stopPropagation(); onMessage?.(myBookingId) }} style={{ flex: 1, padding: 9, background: '#fefce8', color: '#854d0e', border: '1px solid #fef08a', borderRadius: 10, fontSize: 12, fontWeight: 700, cursor: 'pointer' }}>💬 Message owner</button>
          <button onClick={(e) => { e.stopPropagation(); onWithdraw?.(myBookingId) }} style={{ flex: 1, padding: 9, background: '#fef2f2', color: '#dc2626', border: '1px solid #fecaca', borderRadius: 10, fontSize: 12, fontWeight: 700, cursor: 'pointer' }}>Withdraw</button>
        </div>
      )}
      {myStatus === 'booked' && (
        <div style={{ display: 'flex', gap: 8, marginTop: 10 }}>
          {myBookingId && <button onClick={(e) => { e.stopPropagation(); onMessage?.(myBookingId) }} style={{ flex: 1, padding: 9, background: '#fefce8', color: '#854d0e', border: '1px solid #fef08a', borderRadius: 10, fontSize: 12, fontWeight: 700, cursor: 'pointer' }}>💬 Message owner</button>}
          <button onClick={(e) => { e.stopPropagation(); onPay?.() }} style={{ flex: 1, padding: 9, background: '#111', color: '#facc15', border: 'none', borderRadius: 10, fontSize: 12, fontWeight: 700, cursor: 'pointer' }}>💳 Pay fare</button>
        </div>
      )}
    </div>
  )
}

// ── MY RIDE CARD (driver's own posted ride — slightly bigger) ──
function MyRideCard({ ride, navigate, getCompanyFromEmail, onTogglePause, onChanged }) {
  const seatsLeft = ride.seats_available || 0
  const [pendingReqs, setPendingReqs] = useState([])
  const [confirmedPax, setConfirmedPax] = useState([])
  const [busyReq, setBusyReq] = useState(null)

  // Load who's waiting (pending) and who's on board (confirmed) for this ride,
  // so the owner can approve/decline AND still see approved riders afterwards.
  useEffect(() => {
    let alive = true
    if (!['active', 'full'].includes(ride.status)) { setPendingReqs([]); setConfirmedPax([]); return }
    supabase.from('bookings')
      .select('id, rider_id, seats_booked, guest_names, status, profiles(full_name, phone)')
      .eq('ride_id', ride.id).in('status', ['pending', 'confirmed'])
      .order('created_at', { ascending: true })
      .then(({ data }) => {
        if (!alive) return
        setPendingReqs((data || []).filter(b => b.status === 'pending'))
        setConfirmedPax((data || []).filter(b => b.status === 'confirmed'))
      })
    return () => { alive = false }
  }, [ride.id, ride.status, ride.paused, ride.seats_available])

  async function approveReq(r) {
    setBusyReq(r.id)
    const { data, error } = await supabase.rpc('approve_booking', { p_booking_id: r.id, p_driver_id: ride.driver_id })
    setBusyReq(null)
    if (error || !data?.success) { alert(data?.error || error?.message || 'Could not approve'); return }
    // Update this card in place and refresh the list quietly. (This used to reload the whole page,
    // which threw the owner back to Today — painful with several requests to approve on another day.)
    setPendingReqs(reqs => reqs.filter(x => x.id !== r.id))
    setConfirmedPax(pax => [...pax, { ...r, status: 'confirmed' }])
    onChanged?.()
  }
  async function declineReq(r) {
    if (!confirm(`Decline ${r.profiles?.full_name || 'this rider'}'s request?\n\nThe seat is released. No fee is charged.`)) return
    setBusyReq(r.id)
    const { data, error } = await supabase.rpc('decline_booking', { p_booking_id: r.id, p_driver_id: ride.driver_id })
    setBusyReq(null)
    if (error || !data?.success) { alert(data?.error || error?.message || 'Could not decline'); return }
    setPendingReqs(reqs => reqs.filter(x => x.id !== r.id))
  }

  function shareRide() {
    const dateStr = new Date(ride.ride_date).toLocaleDateString('en-IN', { day: 'numeric', month: 'long', year: 'numeric' })
    const link = ride.ride_code ? `https://app.carpoolkaro.com/r/${ride.ride_code}` : `https://app.carpoolkaro.com/book/${ride.id}`
    const p = ride.profiles || {}
    const msg = `🚗 Carpool Available — ${dateStr}

🕘 Ride Time: ${formatTime(ride.ride_time)}
👤 Name: ${p.full_name || ''}
🚘 Vehicle: ${p.vehicle_model || ''}${p.vehicle_number ? ` (${p.vehicle_number})` : ''}

📍 From: ${ride.from_location}
📍 To: ${ride.to_location}
${ride.route_description ? `🛣️ Route: ${ride.route_description}\n` : ''}${pointsText(ride)}💰 Fare: ₹${ride.fare} per seat
💺 Seats Available: ${ride.seats_available}

🔗 Book this ride: ${link}`
    if (navigator.share) navigator.share({ text: msg }).catch(() => {})
    else window.open(`https://wa.me/?text=${encodeURIComponent(msg)}`, '_blank')
  }

  return (
    <div style={{ background: ride.paused ? '#fafafa' : '#fff', opacity: ride.paused ? 0.7 : 1, borderRadius: 16, padding: '14px 14px', marginBottom: 10, border: ride.paused ? '2px solid #e5e7eb' : '2px solid #facc15', boxShadow: ride.paused ? 'none' : '0 2px 12px rgba(250,204,21,0.15)' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
        <span style={{ background: '#facc15', color: '#111', fontSize: 9, fontWeight: 900, padding: '3px 10px', borderRadius: 20, letterSpacing: '0.5px' }}>⭐ YOUR POSTED RIDE</span>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          {ride.status === 'full' && (
            <span style={{ background: '#fef2f2', color: '#ef4444', fontSize: 10, padding: '4px 8px', borderRadius: 8, fontWeight: 700 }}>● Full</span>
          )}
          <button onClick={() => navigate(`/edit-ride/${ride.id}`)} style={{ background: '#f1f5f9', border: 'none', borderRadius: 8, padding: '4px 10px', fontSize: 11, color: '#475569', cursor: 'pointer', fontWeight: 600 }}>Edit</button>
          <div onClick={() => onTogglePause?.(ride)} title={ride.paused ? 'Turn ride ON' : 'Turn ride OFF for this day'} style={{ display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer' }}>
            <span style={{ fontSize: 11, fontWeight: 700, color: ride.paused ? '#9ca3af' : '#16a34a' }}>{ride.paused ? 'Off' : 'On'}</span>
            <div style={{ width: 38, height: 22, borderRadius: 999, background: ride.paused ? '#d1d5db' : '#16a34a', position: 'relative', transition: 'background .15s' }}>
              <div style={{ position: 'absolute', top: 3, left: ride.paused ? 3 : 19, width: 16, height: 16, borderRadius: '50%', background: '#fff', transition: 'left .15s' }} />
            </div>
          </div>
        </div>
      </div>
      {/* Route */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 10 }}>
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 3 }}>
          <span style={{ width: 8, height: 8, borderRadius: '50%', background: '#3b82f6' }} />
          <span style={{ width: 1.5, height: 14, background: '#e2e8f0' }} />
          <span style={{ width: 8, height: 8, borderRadius: '50%', background: '#f59e0b' }} />
        </div>
        <div style={{ flex: 1 }}>
          <div style={{ fontSize: 13, fontWeight: 700, color: '#0f172a', marginBottom: 10 }}>{ride.from_location}</div>
          <div style={{ fontSize: 13, fontWeight: 700, color: '#0f172a' }}>{ride.to_location}</div>
        </div>
        <div style={{ textAlign: 'right' }}>
          <div style={{ fontSize: 18, fontWeight: 900, color: '#0f172a' }}>₹{ride.fare}</div>
          <div style={{ fontSize: 10, color: '#94a3b8' }}>per seat</div>
        </div>
      </div>
      <PickupPoints ride={ride} />
      {/* Meta */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'nowrap' }}>
        <span style={{ background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: 8, padding: '4px 10px', fontSize: 11, color: '#475569', fontWeight: 600, whiteSpace: 'nowrap' }}>🕐 {formatTime(ride.ride_time)}</span>
        <span style={{ background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: 8, padding: '4px 10px', fontSize: 11, color: '#475569', fontWeight: 600, whiteSpace: 'nowrap' }}>📅 {new Date(ride.ride_date).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}</span>
        <span style={{ background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: 8, padding: '4px 10px', fontSize: 11, color: '#475569', fontWeight: 600, whiteSpace: 'nowrap' }}>{seatsLeft > 0 ? `💺 ${seatsLeft} left` : '💺 Full'}</span>
        <button onClick={shareRide} title="Share this ride" style={{ marginLeft: 'auto', flexShrink: 0, background: '#dcfce7', border: 'none', borderRadius: 8, padding: '5px 11px', fontSize: 14, color: '#15803d', cursor: 'pointer', fontWeight: 700, lineHeight: 1 }}>📤</button>
      </div>
      {/* Pending join-requests — approve or decline right here */}
      {pendingReqs.length > 0 && (
        <div style={{ marginTop: 12, background: '#fffbeb', border: '1px solid #fde68a', borderRadius: 12, padding: '10px 12px' }}>
          <div style={{ fontSize: 12, fontWeight: 800, color: '#b45309', marginBottom: 8 }}>
            🙋 {pendingReqs.length} request{pendingReqs.length > 1 ? 's' : ''} — ₹2 each side only when you approve
          </div>
          {pendingReqs.map(r => (
            <div key={r.id} style={{ background: '#fff', borderRadius: 10, padding: '9px 11px', marginTop: 6, border: '1px solid #fef3c7' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontSize: 13, fontWeight: 700, color: '#0f172a' }}>{r.profiles?.full_name || 'Rider'}</div>
                  <div style={{ fontSize: 11.5, color: '#94a3b8' }}>{r.seats_booked} seat{r.seats_booked > 1 ? 's' : ''}{r.guest_names ? ` · ${r.guest_names}` : ''}</div>
                </div>
                <button onClick={() => navigate(`/chat/${r.id}`)} style={{ flexShrink: 0, padding: '6px 10px', background: '#fefce8', border: '1px solid #fef08a', color: '#854d0e', borderRadius: 8, fontSize: 11, fontWeight: 700, cursor: 'pointer' }}>💬</button>
              </div>
              <div style={{ display: 'flex', gap: 6, marginTop: 8 }}>
                <button onClick={() => approveReq(r)} disabled={busyReq === r.id}
                  style={{ flex: 1, padding: '8px', background: '#16a34a', color: '#fff', border: 'none', borderRadius: 8, fontSize: 12, fontWeight: 700, cursor: 'pointer', opacity: busyReq === r.id ? 0.6 : 1 }}>
                  {busyReq === r.id ? '…' : '✅ Approve'}
                </button>
                <button onClick={() => declineReq(r)} disabled={busyReq === r.id}
                  style={{ flex: 1, padding: '8px', background: '#fef2f2', color: '#dc2626', border: '1px solid #fecaca', borderRadius: 8, fontSize: 12, fontWeight: 700, cursor: 'pointer' }}>
                  ❌ Decline
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
      {/* Confirmed riders — one clean line each */}
      {confirmedPax.length > 0 && (
        <div style={{ marginTop: 10, display: 'flex', flexDirection: 'column', gap: 6 }}>
          {confirmedPax.map(p => (
            <div key={p.id} style={{ display: 'flex', alignItems: 'center', gap: 6, background: '#f0fdf4', border: '1px solid #bbf7d0', borderRadius: 10, padding: '7px 11px' }}>
              <span style={{ fontSize: 12 }}>✅</span>
              <span style={{ fontSize: 13, fontWeight: 700, color: '#0f172a' }}>{p.profiles?.full_name || 'Rider'}</span>
              <span style={{ fontSize: 12, color: '#64748b', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>· {p.seats_booked} seat{p.seats_booked > 1 ? 's' : ''}{p.guest_names ? ` · ${p.guest_names}` : ''}</span>
              <button onClick={() => navigate(`/chat/${p.id}`)} style={{ marginLeft: 'auto', flexShrink: 0, padding: '5px 10px', background: '#fefce8', border: '1px solid #fef08a', color: '#854d0e', borderRadius: 8, fontSize: 13, fontWeight: 700, cursor: 'pointer', lineHeight: 1 }}>💬</button>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
