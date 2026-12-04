'use strict'
const path = require('path')
const { pathToFileURL } = require('url')
const APP_ORIGINS = [process.env.CIRQLE_URL || 'https://app.cirqle.work', process.env.STUDIO_URL || 'https://flyer.cirqle.work'].map(u => new URL(u).origin)
const LOCAL_PAGES = new Set(['host.html', 'splitter.html', 'overlay.html', 'downloads.html', 'dl-catcher.html', 'download-fx.html'].map(f => pathToFileURL(path.join(__dirname, '..', f)).href))
const ERROR_PAGE = pathToFileURL(path.join(__dirname, '..', 'error.html')).href
const APP_CHANNELS = new Set(['retry', 'cirqle:logo', 'clipboard:write', 'cirqle:notify', 'cirqle:badge', 'share:receipt', 'presence:query', 'pane:saveStatus'])
function origin(url) { try { return new URL(url).origin } catch { return null } }
function allowed(event, channel) {
  if (!event) return true // Native menu actions use ipcMain.emit internally.
  const frame = event.senderFrame
  if (!frame || frame !== event.sender.mainFrame) return false
  const url = frame.url.split('?')[0].split('#')[0]
  if (LOCAL_PAGES.has(url)) return true
  if (channel === 'client-workspace:open') return origin(frame.url) === APP_ORIGINS[0]
  if (url === ERROR_PAGE) return channel === 'retry'
  return APP_ORIGINS.includes(origin(frame.url)) && APP_CHANNELS.has(channel)
}
function install(ipcMain) {
  const on = ipcMain.on.bind(ipcMain), handle = ipcMain.handle.bind(ipcMain)
  ipcMain.on = (channel, listener) => on(channel, (event, ...args) => { if (allowed(event, channel)) return listener(event, ...args) })
  ipcMain.handle = (channel, listener) => handle(channel, (event, ...args) => {
    if (!allowed(event, channel)) throw new Error('Desktop action unavailable for this page')
    return listener(event, ...args)
  })
}
function openExternal(shell, url) {
  try { if (['https:', 'http:', 'mailto:', 'tel:'].includes(new URL(url).protocol)) return shell.openExternal(url) } catch {}
}
/**
 * A link that is a file rather than a page: by its extension, or because it
 * is a signed storage link (Supabase storage, or an R2 link carrying an AWS
 * signature — the chat's big attachments and videos live there). Such a link
 * belongs in the download shelf, never in the system browser.
 */
const FILE_EXT_RE = /\.(pdf|xlsx?|csv|docx?|pptx?|png|jpe?g|gif|webp|heic|svg|zip|mp4|mov|m4a|mp3|wav|webm|ogg)(\?|#|$)/i
function looksLikeFile(url) {
  if (typeof url !== 'string') return false
  if (FILE_EXT_RE.test(url) || url.includes('/storage/v1/object/')) return true
  try {
    const u = new URL(url)
    return u.hostname.endsWith('.r2.cloudflarestorage.com') || u.searchParams.has('X-Amz-Signature')
  } catch { return false }
}
/**
 * Keep a pane on its own site. Anything else it tries to go to opens in the
 * system browser — except a file (a voice note's Download, a signed storage
 * link), which is saved into the download shelf instead: as a navigation it
 * used to be handed to the browser, signed-out, which showed it or nothing.
 */
function protectNavigation(view, shell, origins = APP_ORIGINS) {
  for (const name of ['will-navigate', 'will-redirect']) view.webContents.on(name, (event, url) => {
    if (origins.includes(origin(url))) return
    event.preventDefault()
    if (looksLikeFile(url)) { try { view.webContents.downloadURL(url); return } catch { /* then the browser */ } }
    openExternal(shell, url)
  })
}
module.exports = { install, allowed, origin, openExternal, protectNavigation, looksLikeFile, APP_ORIGINS }
