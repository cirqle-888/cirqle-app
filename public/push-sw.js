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

/* ── Opening with no connection ───────────────────────────────────────────
   The installed apps (Android, desktop) and the browser load the app from the
   server. With no connection there was nothing to load, so the app could not
   even start. This part keeps two things on the device:
     · the app's own files (scripts, styles, fonts under /_next/static/),
     · the last Chat page this device was sent.
   With a connection nothing changes: every page still comes from the server
   first. Without one, Chat opens from what is kept, and any other app page
   leads to Chat, which is the part that works offline.

   What is kept is what this device was already shown. It is removed on sign
   out and while an admin views as someone else ('cirqle:shell-clear', sent by
   src/lib/offline/shell.ts). Nothing here answers an API call or a form.    */

const SHELL_PAGES = 'cirqle-shell-page-v1'
const SHELL_FILES = 'cirqle-shell-files-v1'
const SHELL_PATH = '/dashboard/chat'
/** Files kept before the oldest ones no page uses any more are removed. */
const SHELL_FILES_MAX = 900

self.addEventListener('install', () => { self.skipWaiting() })
self.addEventListener('activate', (event) => { event.waitUntil(self.clients.claim()) })

const isAppFile = (pathname) => pathname.startsWith('/_next/static/')
/** Pages of the signed-in app. Never the login, a client portal, a preview or an API. */
const isAppPage = (pathname) => pathname === '/' || pathname === '/dashboard' || pathname.startsWith('/dashboard/')

/** Only a whole, ordinary page of our own is worth keeping. */
function keepablePage(res) {
  return !!res && res.status === 200 && !res.redirected && res.type === 'basic'
    && (res.headers.get('content-type') || '').includes('text/html')
}

function shellPage() {
  return caches.open(SHELL_PAGES).then((c) => c.match(SHELL_PATH)).catch(() => undefined)
}

function keepPage(res) {
  if (!keepablePage(res)) return Promise.resolve()
  // Under the bare path: /dashboard/chat?source=pwa and ?c=… are the same page.
  return caches.open(SHELL_PAGES).then((c) => c.put(SHELL_PATH, res)).catch(() => {})
}

/** The app's own files never change under one name: kept once, then read from the device. */
function fileFromDevice(request) {
  return caches.open(SHELL_FILES).then((cache) =>
    cache.match(request).then((hit) => {
      if (hit) return hit
      return fetch(request).then((res) => {
        if (res && res.status === 200 && res.type === 'basic') cache.put(request, res.clone()).catch(() => {})
        return res
      })
    }),
  )
}

/* Fast start: opening the app (its first page, the dashboard or Chat) waits
   for the server at most FAST_START_MS. A slow connection then opens Chat as
   it was last kept, at once, instead of a blank screen; the server's answer
   still arrives underneath and is kept for next time. With a good connection
   the server answers first and nothing changes. */
const FAST_START_MS = 3000
const isStartPage = (pathname) => pathname === '/' || pathname === '/dashboard' || pathname === SHELL_PATH

/** Server first. Only when it cannot be reached (or, opening the app, is slow): the kept Chat page. */
function pageFromServer(event, url) {
  const isShell = url.pathname === SHELL_PATH
  const fromKept = () => shellPage().then((kept) => {
    if (!kept) return null
    return isShell ? kept : Response.redirect(self.location.origin + SHELL_PATH, 302)
  })
  const network = fetch(event.request).then((res) => {
    if (isShell && keepablePage(res)) event.waitUntil(keepPage(res.clone()))
    return res
  })
  const offline = network.catch((err) => fromKept().then((kept) => {
    if (!kept) throw err
    return kept
  }))
  if (!isStartPage(url.pathname)) return offline
  // Whatever happens, the server's answer is still waited for and kept.
  event.waitUntil(network.catch(() => {}))
  let timer
  const slow = new Promise((resolve) => { timer = setTimeout(resolve, FAST_START_MS) })
    .then(() => fromKept())
    .then((kept) => kept || offline)
  return Promise.race([offline, slow]).finally(() => clearTimeout(timer))
}

/* ── Chat pictures and voice notes with no connection ─────────────────────
   A picture or voice note in chat is loaded from file storage through a
   signed link. With no connection the message was there (it is kept on the
   device) but its picture was a broken frame and its voice note would not
   play. A copy of each one this device has shown is now kept here, under the
   file's own address without the signature, so:
     · with no connection it still shows and plays;
     · a link whose signature has run out still shows what was already seen;
     · the same file is not downloaded twice.
   Only what this device was already given is kept, never videos or large
   files, and never a "save" link. It is all removed on sign out
   (src/lib/offline/shell.ts). If anything here fails, the browser's own
   request goes out exactly as it did before.                              */

const MEDIA = 'cirqle-chat-media-v1'
const MEDIA_PATH = '/storage/v1/object/sign/chat-attachments/'
/** Files kept before the oldest are removed. */
const MEDIA_MAX = 500
/** Bigger than this, a file is not kept. */
const MEDIA_MAX_BYTES = 12 * 1024 * 1024

/** The address a chat file is kept under, or null when the request is not one. */
function mediaKey(request, url) {
  if (!url.hostname.endsWith('.supabase.co') || url.pathname.indexOf(MEDIA_PATH) !== 0) return null
  if (url.searchParams.has('download')) return null
  const to = request.destination
  if (to === 'video' || to === 'document' || to === 'iframe') return null
  return url.origin + url.pathname
}

const rangeOf = (request) => {
  try { return (request.headers && request.headers.get('range')) || '' } catch (_e) { return '' }
}

/** The part of a kept file a player asked for ("bytes=0-", "bytes=100-199", "bytes=-500"). */
function partOf(res, range) {
  const m = /^bytes=(\d*)-(\d*)$/.exec(range)
  if (!m || (m[1] === '' && m[2] === '')) return Promise.resolve(res)
  return res.blob().then((blob) => {
    const size = blob.size
    const start = m[1] === '' ? Math.max(0, size - Number(m[2])) : Number(m[1])
    const end = m[1] === '' || m[2] === '' ? size - 1 : Math.min(Number(m[2]), size - 1)
    if (start >= size || start > end) return new Response(null, { status: 416, headers: { 'Content-Range': 'bytes */' + size } })
    return new Response(blob.slice(start, end + 1), {
      status: 206,
      headers: {
        'Content-Type': res.headers.get('content-type') || 'application/octet-stream',
        'Content-Range': 'bytes ' + start + '-' + end + '/' + size,
        'Content-Length': String(end - start + 1),
        'Accept-Ranges': 'bytes',
      },
    })
  })
}

/** Worth keeping: the whole file, readable, a picture or a sound, not too large. */
function keepableMedia(res) {
  if (!res || res.status !== 200 || res.type === 'opaque') return false
  const type = (res.headers.get('content-type') || '').toLowerCase()
  if (type.indexOf('image/') !== 0 && type.indexOf('audio/') !== 0 && type.indexOf('video/webm') !== 0 && type.indexOf('video/mp4') !== 0) return false
  const size = Number(res.headers.get('content-length') || 0)
  return size > 0 && size <= MEDIA_MAX_BYTES
}

function keepMedia(key, res) {
  return caches.open(MEDIA).then((cache) =>
    cache.put(key, res).then(() => cache.keys()).then((keys) => {
      const extra = keys.length - MEDIA_MAX
      if (extra <= 0) return
      return Promise.all(keys.slice(0, extra).map((k) => cache.delete(k)))
    }),
  ).catch(() => {})
}

/** A readable copy of the file, asked for whole. Fails where the store does not allow it; the caller falls back. */
const wholeFile = (href) => fetch(href, { mode: 'cors', credentials: 'omit' })

function mediaFromDevice(event, key) {
  const request = event.request
  const range = rangeOf(request)
  const asBefore = () => fetch(request)
  return caches.open(MEDIA).then((cache) => cache.match(key)).catch(() => undefined).then((kept) => {
    if (kept) return range ? partOf(kept, range) : kept
    if (range) {
      // A player asking for a part: answered as before, and a whole copy is kept beside it.
      event.waitUntil(wholeFile(request.url).then((res) => (keepableMedia(res) ? keepMedia(key, res) : undefined)).catch(() => {}))
      return asBefore()
    }
    return wholeFile(request.url).then((res) => {
      if (keepableMedia(res)) event.waitUntil(keepMedia(key, res.clone()))
      return res
    }, asBefore)
  })
}

self.addEventListener('fetch', (event) => {
  const request = event.request
  if (request.method !== 'GET') return
  let url
  try { url = new URL(request.url) } catch (_e) { return }
  if (url.origin !== self.location.origin) {
    const key = mediaKey(request, url)
    if (key) event.respondWith(mediaFromDevice(event, key))
    return
  }
  if (isAppFile(url.pathname)) { event.respondWith(fileFromDevice(request)); return }
  if (request.mode === 'navigate' && isAppPage(url.pathname)) event.respondWith(pageFromServer(event, url))
  // Everything else (API calls, server actions, other sites) is left alone.
})

/**
 * The page tells us which files it is using. Any not kept yet are fetched (the
 * first visit loaded them before this worker was in charge), and when too many
 * are kept, the oldest that the page does not name are removed.
 */
function warmShell(urls, onChat) {
  const wanted = []
  for (const raw of Array.isArray(urls) ? urls.slice(0, 400) : []) {
    try {
      const u = new URL(raw, self.location.origin)
      if (u.origin === self.location.origin && isAppFile(u.pathname)) wanted.push(u.href)
    } catch (_e) { /* not an address */ }
  }
  const files = caches.open(SHELL_FILES).then((cache) =>
    Promise.all(wanted.map((href) =>
      cache.match(href).then((hit) => hit || fetch(href).then((res) => {
        if (res && res.status === 200 && res.type === 'basic') return cache.put(href, res)
      })).catch(() => {}),
    )).then(() => cache.keys()).then((keys) => {
      let extra = keys.length - SHELL_FILES_MAX
      if (extra <= 0) return
      const inUse = new Set(wanted)
      const gone = []
      for (const key of keys) {
        if (extra <= 0) break
        if (inUse.has(key.url)) continue
        gone.push(cache.delete(key)); extra--
      }
      return Promise.all(gone)
    }),
  ).catch(() => {})
  // On Chat with no page kept yet (the visit that installed this worker).
  const page = !onChat ? Promise.resolve() : shellPage().then((kept) => {
    if (kept) return
    return fetch(SHELL_PATH, { credentials: 'include' }).then(keepPage)
  }).catch(() => {})
  return Promise.all([files, page])
}

/**
 * The page names chat files it expects to need (voice notes not played yet).
 * Each one not kept already is fetched whole and kept, one after another, so
 * it plays with no connection later. Only addresses mediaKey accepts.
 */
function warmMedia(urls) {
  const list = Array.isArray(urls) ? urls.slice(0, 30) : []
  return caches.open(MEDIA).then((cache) =>
    list.reduce((chain, raw) => chain.then(() => {
      let url
      try { url = new URL(raw) } catch (_e) { return }
      const key = mediaKey({ destination: 'audio' }, url)
      if (!key) return
      return cache.match(key).then((hit) => {
        if (hit) return
        return wholeFile(url.href).then((res) => (keepableMedia(res) ? keepMedia(key, res) : undefined))
      }).catch(() => {})
    }), Promise.resolve()),
  ).catch(() => {})
}

self.addEventListener('message', (event) => {
  const data = event.data || {}
  if (data.type === 'cirqle:media-warm') event.waitUntil(warmMedia(data.urls))
  if (data.type === 'cirqle:shell-warm') event.waitUntil(warmShell(data.urls, data.onChat === true))
  if (data.type === 'cirqle:shell-clear') event.waitUntil(caches.delete(SHELL_PAGES).catch(() => {}))
})
