// ── Error reporting ──
// Sends crashes and failed actions from a user's phone to the `client_errors` table
// (20_health_and_errors.sql) so they show up in Admin → Health instead of going unseen.
//
// Rules this file must keep:
//  • It must never throw and never slow the app: everything is wrapped, nothing is awaited by callers.
//  • It talks to Supabase with plain fetch (not the supabase client) so a broken client can still report,
//    and so the client's own request logging can't loop back into itself.
//  • No personal data: only the error text, the screen (ids replaced by :id), device type and build.
import { detectPlatform } from './platform'

const URL_BASE = import.meta.env.VITE_SUPABASE_URL
const ANON = import.meta.env.VITE_SUPABASE_ANON_KEY
const BUILD = typeof __BUILD_ID__ !== 'undefined' ? String(__BUILD_ID__) : 'dev'
const nativeFetch = typeof window !== 'undefined' && window.fetch ? window.fetch.bind(window) : null

const MAX_PER_LOAD = 15          // one broken screen must not send hundreds of rows
const REPEAT_GAP_MS = 30 * 1000  // the same message again within 30s is ignored
let sent = 0
const lastSeen = new Map()

// Browser noise that is not a bug in our code.
const IGNORE = [
  /ResizeObserver loop/i,
  /^Script error\.?$/i,
  /AbortError|The user aborted a request|signal is aborted/i,
  /Load failed|Failed to fetch|NetworkError|network connection was lost|Internet connection appears to be offline/i,
  /Non-Error promise rejection captured/i,
  /extension:\/\//i,
]

const cleanPath = (p) => String(p || '')
  .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, ':id')
  .replace(/\/\d+(?=\/|$)/g, '/:id')
  .slice(0, 200)

function platformLabel() {
  try {
    const { platform, isPWA } = detectPlatform()
    return platform === 'desktop' ? 'desktop' : `${platform}-${isPWA ? 'app' : 'web'}`
  } catch (_) { return 'unknown' }
}

function accessToken() {
  try {
    const ref = new URL(URL_BASE).hostname.split('.')[0]
    const raw = localStorage.getItem(`sb-${ref}-auth-token`)
    return raw ? JSON.parse(raw)?.access_token || null : null
  } catch (_) { return null }
}

// kind: 'crash' (screen broke) | 'promise' (unhandled failure) | 'api' (server refused a request) | 'manual'
export function logError(kind, error, extra) {
  try {
    if (!nativeFetch || !URL_BASE || !ANON || BUILD === 'dev') return
    const message = String(error?.message || error || '').trim().slice(0, 500)
    if (!message || IGNORE.some(rx => rx.test(message))) return
    const now = Date.now()
    if (sent >= MAX_PER_LOAD) return
    if (now - (lastSeen.get(message) || 0) < REPEAT_GAP_MS) return
    lastSeen.set(message, now)
    sent++

    const token = accessToken()
    nativeFetch(`${URL_BASE}/rest/v1/rpc/log_client_error`, {
      method: 'POST',
      keepalive: true,
      headers: { 'Content-Type': 'application/json', apikey: ANON, Authorization: `Bearer ${token || ANON}` },
      body: JSON.stringify({
        p_kind: kind,
        p_message: message,
        p_stack: error?.stack ? String(error.stack).slice(0, 2000) : null,
        p_path: cleanPath(window.location.pathname),
        p_platform: platformLabel(),
        p_build: BUILD,
        p_extra: extra ? String(typeof extra === 'string' ? extra : JSON.stringify(extra)).slice(0, 1000) : null,
      }),
    }).catch(() => {})
  } catch (_) { /* never let reporting break the app */ }
}

let installed = false
export function installErrorLogging() {
  if (installed || typeof window === 'undefined') return
  installed = true
  window.addEventListener('error', (e) => {
    // Failed <img>/<script> loads arrive here too, with no message: not app errors.
    if (!e?.message && !e?.error) return
    logError('crash', e.error || e.message, e.filename ? `${String(e.filename).split('/').pop()}:${e.lineno}:${e.colno}` : null)
  })
  window.addEventListener('unhandledrejection', (e) => {
    logError('promise', e?.reason || 'Unhandled promise rejection')
  })
}

// Given to the Supabase client as its fetch. Works exactly like fetch; additionally, when the SERVER
// refuses a database or edge-function request, the refusal is recorded. These are the "I tapped and
// nothing happened" bugs: the app usually swallows them.
export async function reportingFetch(input, init) {
  const res = await nativeFetch(input, init)
  try {
    if (!res.ok && res.status !== 401 && res.status !== 406) {
      const url = new URL(typeof input === 'string' ? input : input.url)
      const isData = url.pathname.startsWith('/rest/v1/') || url.pathname.startsWith('/functions/v1/')
      if (isData && !url.pathname.endsWith('/log_client_error')) {
        const method = (init?.method || 'GET').toUpperCase()
        res.clone().text().then((body) => {
          let detail = body
          try { const j = JSON.parse(body); detail = j.message || j.error || j.msg || body } catch (_) {}
          logError('api', `${method} ${cleanPath(url.pathname.replace('/rest/v1', ''))} → ${res.status}: ${String(detail).slice(0, 300)}`)
        }).catch(() => {})
      }
    }
  } catch (_) {}
  return res
}
