/* Cirqle push service worker. Registered by the PushToggle component.
   Shows a notification on 'push' and focuses/open the app on click. */

// Kinds of alert (see src/lib/notifications/alert-kinds.ts): which buzz, and
// which stay on screen until someone deals with them.
const VIBRATE = {
  reminder: [600, 200, 600, 200, 600, 200, 600, 200, 600],
  urgent: [300, 120, 300, 120, 300],
  mention: [250, 100, 250],
}
const STAYS = { reminder: true, urgent: true, mention: true }

self.addEventListener('push', (event) => {
  let data = {}
  try { data = event.data ? event.data.json() : {} } catch (_e) { data = {} }
  const title = data.title || 'Cirqle'
  const kind = typeof data.kind === 'string' ? data.kind : (data.urgent ? 'urgent' : 'message')
  const options = {
    body: data.body || '',
    tag: data.tag || undefined,
    // A second alert with the same tag still buzzes instead of silently replacing the first.
    renotify: !!data.tag,
    data: { url: data.url || '/dashboard', kind },
    icon: '/icons/icon-192.png',
    badge: '/icons/icon-192.png',
    // A mention, an urgent message or a reminder buzzes longer and stays on
    // screen until someone deals with it.
    vibrate: VIBRATE[kind] || [200, 100, 200],
    requireInteraction: !!STAYS[kind] || data.urgent === true,
    timestamp: Date.now(),
  }
  // Always shown, even with the app open. iPhone and iPad require every push to show a
  // notification: after a few that show nothing, iOS cancels the device's subscription
  // without telling anyone, and alerts stop arriving.
  // Open tabs are told as well, so the app plays the tone for this kind of alert
  // (a reminder rings) even when its live connection has dropped.
  event.waitUntil(Promise.all([
    self.registration.showNotification(title, options),
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clientList) => {
      for (const client of clientList) {
        try { client.postMessage({ type: 'cirqle:push', kind, title, body: options.body, url: options.data.url, tag: options.tag || null }) } catch (_e) {}
      }
    }),
  ]))
})

self.addEventListener('notificationclick', (event) => {
  event.notification.close()
  const url = (event.notification.data && event.notification.data.url) || '/dashboard'
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clientList) => {
      for (const client of clientList) {
        // Focus an existing tab on the same origin and navigate it.
        if ('focus' in client) {
          client.focus()
          if ('navigate' in client) { try { client.navigate(url) } catch (_e) {} }
          return
        }
      }
      if (self.clients.openWindow) return self.clients.openWindow(url)
    }),
  )
})
