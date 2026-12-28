// "Leave office 5:30 AM" after "leave home 9:00 AM" is nearly always 5:30 PM typed wrong. It matters:
// the evening ride is then posted at 5:30 in the morning and never matches anyone.
// Night shifts are left alone: only a morning start, and only if +12 hours gives a 5 to 14 hour day.
// Same rule as ck_evening_looks_am() in 27_admin_messages_popups.sql.
const mins = (t) => { const m = /^(\d{1,2}):(\d{2})/.exec(String(t || '')); return m ? +m[1] * 60 + +m[2] : null }

export function eveningLooksAM(morning, evening) {
  const a = mins(morning), b = mins(evening)
  if (a == null || b == null) return false
  if (a < 300 || a > 719 || b < 60 || b > 719 || b >= a) return false
  const day = b + 720 - a
  return day >= 300 && day <= 840
}

export function plus12(t) {
  const m = mins(t)
  if (m == null) return t
  const x = (m + 720) % 1440
  return `${String(Math.floor(x / 60)).padStart(2, '0')}:${String(x % 60).padStart(2, '0')}`
}
