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
    data: { url: data.url || '/dashboard', kind, conversationId: data.conversationId || null },
    // A chat message can be answered from the notification itself (Android
    // Chrome types the reply inline; elsewhere the button opens the chat).
    actions: data.conversationId
      ? [{ action: 'reply', type: 'text', title: 'Reply', placeholder: 'Reply…' }, { action: 'read', title: 'Mark as read' }]
      : [],
    // A chat message shows who it is from (the sender's picture, or the room's
    // tile, with the Cirqle mark in the corner). Only our own picture route is
    // accepted; anything else falls back to the app icon.
    icon: typeof data.icon === 'string' && data.icon.startsWith('/api/push-icon/') ? data.icon : '/icons/icon-192.png',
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
    // A chat push reaching the phone means the message is delivered: tell the
    // sender's ticks. Best effort; a failure changes nothing for the alert.
    data.conversationId ? chatAction('delivered', data.conversationId).catch(() => {}) : null,
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clientList) => {
      for (const client of clientList) {
        try { client.postMessage({ type: 'cirqle:push', kind, title, body: options.body, url: options.data.url, tag: options.tag || null }) } catch (_e) {}
      }
    }),
  ]))
})

// The notification's buttons: send the typed reply, or mark the chat read,
// with the signed-in person's cookies. Falls back to opening the chat when
// the reply box was empty or the request fails.
function chatAction(action, conversationId, text) {
  return fetch('/api/chat/notification-action', {
    method: 'POST',
    credentials: 'include',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ action, conversationId, text: text || '' }),
  }).then((res) => {
    // A signed-out phone is redirected to the login page, which is also "ok": only a JSON answer counts.
    if (!res.ok || !(res.headers.get('content-type') || '').includes('json')) return false
    return res.json().then((j) => !!(j && j.ok)).catch(() => false)
  })
}

self.addEventListener('notificationclick', (event) => {
  event.notification.close()
  const url = (event.notification.data && event.notification.data.url) || '/dashboard'
  const conversationId = event.notification.data && event.notification.data.conversationId
  if (conversationId && event.action === 'read') {
    event.waitUntil(chatAction('read', conversationId).catch(() => false))
    return
  }
  if (conversationId && event.action === 'reply' && event.reply && event.reply.trim()) {
    event.waitUntil(
      chatAction('reply', conversationId, event.reply.trim())
        .catch(() => false)
        .then((sent) => sent ? undefined : openChat(url)),
    )
    return
  }
  event.waitUntil(openChat(url))
})

function openChat(url) {
  return (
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
    })
  )
}
