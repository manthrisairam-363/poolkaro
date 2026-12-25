// CarpoolKaro Service Worker v3
// Push notifications + offline caching

const CACHE_NAME = 'carpoolkaro-v3'
const OFFLINE_URL = '/'

// Assets to cache on install
const PRECACHE_ASSETS = [
  '/',
  '/icon-192.png',
  '/icon-512.png',
  '/manifest.json',
]

// Install — cache core assets
self.addEventListener('install', (e) => {
  self.skipWaiting()
  e.waitUntil(
    caches.open(CACHE_NAME).then(cache => cache.addAll(PRECACHE_ASSETS).catch(() => {}))
  )
})

// Activate — clean old caches
self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys().then(keys =>
      Promise.all(keys.filter(k => k !== CACHE_NAME).map(k => caches.delete(k)))
    ).then(() => clients.claim())
  )
})

// Fetch — network first, fallback to cache
self.addEventListener('fetch', (e) => {
  // Only handle GET requests for our origin
  if (e.request.method !== 'GET') return
  if (!e.request.url.startsWith(self.location.origin)) return
  // Skip Supabase API calls
  if (e.request.url.includes('supabase.co')) return

  e.respondWith(
    fetch(e.request)
      .then(response => {
        // Cache successful responses for app shell
        if (response.ok && (e.request.url.endsWith('/') || e.request.url.includes('.png') || e.request.url.includes('.js') || e.request.url.includes('.css'))) {
          const cloned = response.clone()
          caches.open(CACHE_NAME).then(cache => cache.put(e.request, cloned))
        }
        return response
      })
      .catch(() => {
        // Offline fallback — return cached version
        return caches.match(e.request) || caches.match(OFFLINE_URL)
      })
  )
})

// Push notifications
self.addEventListener('push', (e) => {
  if (!e.data) return
  const data = e.data.json()
  e.waitUntil(
    self.registration.showNotification(data.title, {
      body: data.body,
      icon: '/icon-512.png',
      badge: '/icon-192.png',
      vibrate: [100, 50, 100],
      data: { url: data.url || '/' },
      actions: data.actions || [],
      tag: data.tag || 'carpoolkaro',
      requireInteraction: false,
    })
  )
})

// Notification click
// Admin alerts arrive without a target screen. Work it out from the title so a tap opens the right
// admin page instead of Home. These titles are only ever sent to the admin. Keep in step with Profile.jsx.
function adminAlertTarget(t) {
  if (/new ride request waiting/i.test(t)) return '/admin?tab=pending'
  if (/booking confirmed — ₹/i.test(t)) return '/admin?tab=rides&view=bookings'
  if (/pro subscription purchased/i.test(t)) return '/admin?tab=subs'
  if (/wallet recharge — ₹/i.test(t)) return '/admin?tab=recharges'
  if (/new user|new member|new sign ?up|signed up|joined carpoolkaro/i.test(t)) return '/admin?tab=users'
  if (/new feedback|feedback received/i.test(t)) return '/admin?tab=feedback'
  if (/message reported|new report/i.test(t)) return '/admin?tab=suspicious'
  return null
}

self.addEventListener('notificationclick', (e) => {
  e.notification.close()
  let url = e.notification.data?.url || '/'
  if (url === '/') url = adminAlertTarget(e.notification.title || '') || '/'
  // Evening "rides on your route" message → Home on the day it is about.
  if (url === '/' && /on your route|going your way/i.test(e.notification.title || '')) url = '/?day=next'
  e.waitUntil(
    clients.matchAll({ type: 'window' }).then(windowClients => {
      for (const client of windowClients) {
        if (client.url.includes(self.location.origin) && 'focus' in client) {
          client.navigate(url)
          return client.focus()
        }
      }
      if (clients.openWindow) return clients.openWindow(url)
    })
  )
})
