import { supabase } from './supabase'

// Who is on a ride RIGHT NOW, read from the server. The seat count on the screen can be old:
// a request may have arrived after the list was loaded.
// Returns { confirmed, waiting } or null when it could not be read.
export async function openBookings(rideId) {
  const { data, error } = await supabase.from('bookings')
    .select('id, status, profiles(full_name)').eq('ride_id', rideId).in('status', ['pending', 'confirmed'])
  if (error) return null
  return { confirmed: (data || []).filter(b => b.status === 'confirmed'), waiting: (data || []).filter(b => b.status === 'pending') }
}

const names = (list) => list.map(b => (b.profiles?.full_name || '').trim() || 'A rider').join(', ')

// The part of the question that says what happens to each rider.
export function whoIsAffected({ confirmed, waiting }) {
  const out = []
  if (confirmed.length) out.push(`✅ Confirmed: ${names(confirmed)}\nTheir booking is cancelled and their platform fee is refunded.`)
  if (waiting.length) out.push(`⏳ Waiting for your answer: ${names(waiting)}\nTheir request is declined. No fee was charged.`)
  return out.join('\n\n')
}
