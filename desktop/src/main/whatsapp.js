'use strict'

/**
 * WhatsApp domain: the multi-account WhatsApp Web panes and everything that
 * shares INTO them — clipboard-image share, composer auto-paste, and the
 * synthetic file drop (startDrag can't deliver into the same app's views).
 *
 * Pure extraction from main.js — behavior unchanged. The `whatsapps` map is
 * exported by reference so existing call sites keep their exact shape;
 * layout/menu/window needs are injected via init() as lazy getters.
 */
const { WebContentsView, clipboard, nativeImage, shell, Menu } = require('electron')
const path = require('path')
const fs = require('fs')

const { state } = require('./settings')
const dl = require('./downloads')
const security = require('./security')

const deps = {
  getWin: () => null,
  feedback: () => {},
  sendStateToChrome: () => {},
  applyPreset: () => {},
  layout: () => {},
  wireContextMenu: () => {},
  /** Make the given WhatsApp account visible as a pane (added or swapped in). */
  ensureWaPane: () => {},
}
function init(d) { Object.assign(deps, d) }

const whatsapps = {} // keyed by id

const WHATSAPP_URL = 'https://web.whatsapp.com/'
// A current desktop Chrome UA — WhatsApp Web rejects Electron's default UA
// ("update your browser"). The single most common reason these wrappers fail.
const CHROME_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36'


// ── Share to the linked WhatsApp pane ─────────────────────────────────────────
// The reliable path everywhere: put the image on the OS clipboard, bring the
// active WhatsApp pane forward + focus it, so ⌘V drops it into the open chat.
// autoPaste additionally tries to focus WhatsApp's composer and paste for the
// user (best-effort — WhatsApp Web's DOM can change, so it degrades to manual ⌘V).
function focusWhatsapp(accountId) {
  // Whatever the current split is, make sure the active WhatsApp account is
  // actually on screen (creates its view lazily if needed), then focus it.
  const id = accountId || state.activeWa || (state.waAccounts[0] && state.waAccounts[0].id)
  deps.ensureWaPane(id)
  const wa = whatsapps[id]
  if (wa) { wa.webContents.focus() }
  return wa
}
async function pasteIntoWhatsappComposer(wa) {
  if (!wa) return false
  try {
    // Focus the message composer (the contenteditable with a data-tab), then paste.
    const found = await wa.webContents.executeJavaScript(`(() => {
      const box = document.querySelector('#main footer div[contenteditable="true"]') ||
                  document.querySelector('footer div[contenteditable="true"]')
      if (box) { box.focus(); return true }
      return false
    })()`, true)
    if (!found) return false
    wa.webContents.paste()
    return true
  } catch { return false }
}
// Pasting an image opens WhatsApp's attachment-preview overlay with its own
// caption box (a SEPARATE contenteditable from the message composer). Best-
// effort: find it by its "…caption…" aria-label (WhatsApp's exact wording has
// changed before, so we match loosely), focus it, then reuse the OS clipboard
// — swapped from image to text — to paste the caption in the same way a human
// would. Never auto-sends; the user still reviews and presses Send.
async function typeCaptionIntoWhatsapp(wa, caption) {
  if (!wa || !caption) return false
  try {
    const found = await wa.webContents.executeJavaScript(`(() => {
      const box = [...document.querySelectorAll('div[contenteditable="true"]')]
        .find(el => /caption/i.test(el.getAttribute('aria-label') || ''))
      if (box) { box.focus(); return true }
      return false
    })()`, true)
    if (!found) return false
    clipboard.writeText(caption)
    wa.webContents.paste()
    return true
  } catch { return false }
}
let sharing = false
function chooseAccount() {
  return new Promise(resolve => {
    let chosen = null
    const items = [
      { label: 'Share to WhatsApp · choose an account', enabled: false },
      { label: 'Review the chat and press Send yourself', enabled: false },
      { type: 'separator' },
      ...state.waAccounts.map(account => ({ label: account.label + (account.id === state.activeWa ? ' · active' : ''), click: () => { chosen = account.id } })),
      { type: 'separator' }, { label: 'Cancel', click: () => { chosen = null } },
    ]
    Menu.buildFromTemplate(items).popup({ callback: () => resolve(chosen) })
  })
}
function feedback(result) { deps.feedback(result); return result }
async function shareImageToWhatsApp(image, { autoPaste = false, caption = null } = {}) {
  if (!image || image.isEmpty?.()) return feedback({ ok: false, reason: 'empty', message: 'The image could not be opened.' })
  if (sharing) return { ok: false, reason: 'busy', message: 'Another share is in progress.' }
  sharing = true
  try {
    const accountId = await chooseAccount()
    if (!accountId) return { ok: false, reason: 'cancelled' }
    const account = state.waAccounts.find(a => a.id === accountId)
    if (!account) return feedback({ ok: false, reason: 'account-removed', message: 'This WhatsApp account was removed. Choose another account.' })
    const view = focusWhatsapp(accountId)
    clipboard.writeImage(image)
    let pasted = false, captionPasted = false
    if (autoPaste) {
      await new Promise(resolve => setTimeout(resolve, 250))
      pasted = await pasteIntoWhatsappComposer(view)
      if (caption && pasted) {
        await new Promise(resolve => setTimeout(resolve, 450))
        captionPasted = await typeCaptionIntoWhatsapp(view, caption)
      }
    }
    const message = pasted
      ? `Paste attempted in ${account.label}. Review the attachment, then press Send.` + (caption && !captionPasted ? ' Add the caption manually.' : '')
      : `Image copied for ${account.label}. Open the correct chat and press ${process.platform === 'darwin' ? '⌘V' : 'Ctrl+V'}, then review and send.`
    return feedback({ ok: true, pasted, captionPasted, accountId, accountLabel: account.label, message })
  } catch { return feedback({ ok: false, reason: 'share-failed', message: 'Could not prepare the image. Try copying or downloading it.' }) }
  finally { sharing = false }
}
// Best-effort MIME type for the synthetic WhatsApp drop — WhatsApp Web uses it
// to decide between photo preview and document attachment.
const MIME_BY_EXT = {
  pdf: 'application/pdf', jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png',
  gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml', mp4: 'video/mp4',
  mov: 'video/quicktime', mp3: 'audio/mpeg', doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  csv: 'text/csv', txt: 'text/plain', zip: 'application/zip',
}
function mimeFor(filePath) {
  const ext = (path.extname(filePath) || '').slice(1).toLowerCase()
  return MIME_BY_EXT[ext] || 'application/octet-stream'
}

/**
 * Deliver a file into WhatsApp Web as if it were dropped on the open chat.
 *
 * Why this exists: a drag started with webContents.startDrag() can land in
 * Finder, the Desktop, or any OTHER app, but Chromium never delivers it to a
 * WebContentsView of the SAME app — so "drag from the Downloads shelf onto the
 * WhatsApp pane" silently did nothing. We detect that case after the drag ends
 * and finish the drop ourselves: read the file, rebuild it as a File object
 * inside the WhatsApp page, and dispatch a real DragEvent('drop') on the chat.
 * WhatsApp then shows its normal attachment preview — nothing is sent until
 * the user presses Send.
 */
async function dropFileIntoWhatsApp(wa, filePath) {
  if (!wa) return { ok: false, reason: 'no whatsapp view' }
  try {
    const stat = fs.statSync(filePath)
    if (stat.size > 60 * 1024 * 1024) return { ok: false, reason: 'file too large' } // WhatsApp caps ~64MB
    const b64 = (await fs.promises.readFile(filePath)).toString('base64')
    const ok = await wa.webContents.executeJavaScript(`(async () => {
      const res = await fetch('data:${mimeFor(filePath)};base64,${b64}')
      const blob = await res.blob()
      const file = new File([blob], ${JSON.stringify(path.basename(filePath))}, { type: ${JSON.stringify(mimeFor(filePath))} })
      const dt = new DataTransfer()
      dt.items.add(file)
      // #main = the open conversation. Fall back to the app root so a drop
      // still registers if WhatsApp changes its DOM.
      const target = document.querySelector('#main')
      if (!target) return false
      for (const type of ['dragenter', 'dragover', 'drop']) {
        target.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: dt }))
      }
      return true
    })()`, true)
    return { ok: !!ok }
  } catch (e) { return { ok: false, reason: String(e) } }
}

async function shareFileToWhatsApp(filePath, opts) {
  try {
    if (dl.isImageFile(filePath)) {
      const img = nativeImage.createFromPath(filePath)
      if (!img.isEmpty()) return await shareImageToWhatsApp(img, opts)
    }
    if (sharing) return { ok: false, reason: 'busy' }
    sharing = true
    try {
      const accountId = await chooseAccount()
      if (!accountId) return { ok: false, reason: 'cancelled' }
      const account = state.waAccounts.find(a => a.id === accountId)
      if (!account) return { ok: false, reason: 'account-removed' }
      const view = focusWhatsapp(accountId)
      const result = await dropFileIntoWhatsApp(view, filePath)
      if (!result.ok) shell.showItemInFolder(filePath)
      return feedback({ ...result, accountLabel: account.label, message: result.ok
        ? `Attachment offered to ${account.label}. Check its preview before pressing Send.`
        : `Could not attach the file in ${account.label}. Drag it from the opened folder into the correct chat.` })
    } finally { sharing = false }
  } catch { return feedback({ ok: false, reason: 'share-failed', message: 'Could not open the file. It may have been moved or deleted.' }) }
}

/**
 * macOS asks the person for the microphone and camera the first time each is
 * wanted (the usage texts are in electron-builder.yml). False when either is
 * refused. On other platforms Chromium's own grant is enough.
 */
async function macMediaAccess(types) {
  if (process.platform !== 'darwin') return true
  const { systemPreferences } = require('electron')
  for (const [kind, type] of [['microphone', 'audio'], ['camera', 'video']]) {
    if (!types.includes(type)) continue
    if (systemPreferences.getMediaAccessStatus(kind) === 'granted') continue
    if (!(await systemPreferences.askForMediaAccess(kind))) return false
  }
  return true
}

/**
 * What web.whatsapp.com may use in its pane: notifications, and the
 * microphone and camera for voice and video calls. Each account has its own
 * session, so each gets the handler. Without one Electron granted every
 * request this pane made (location, clipboard reading, the camera with no
 * usage text in Info.plist — which macOS answers by terminating the app).
 */
function wirePermissions(wa) {
  wa.webContents.session.setPermissionRequestHandler((_wc, permission, callback, details) => {
    if (permission === 'notifications') return callback(true)
    if (permission === 'media') {
      const types = Array.isArray(details?.mediaTypes) && details.mediaTypes.length ? details.mediaTypes : ['audio', 'video']
      macMediaAccess(types).then(ok => callback(ok), () => callback(false))
      return
    }
    callback(false)
  })
}

function createWhatsappView(id) {
  if (whatsapps[id]) return
  const account = state.waAccounts.find(a => a.id === id)
  const wa = new WebContentsView({ webPreferences: { partition: `persist:whatsapp:${id}`, preload: path.join(__dirname, '..', 'preload-whatsapp.js') } })
  wirePermissions(wa)
  require('./pane-health').wire(wa, `wa:${id}`, WHATSAPP_URL)
  security.protectNavigation(wa, shell, ['https://web.whatsapp.com'])
  wa.webContents.setUserAgent(CHROME_UA)
  // A muted account stays muted across recreation — no notification sounds
  // from this pane, so one message to a shared group doesn't chime N times.
  if (account && account.muted) wa.webContents.setAudioMuted(true)
  wa.webContents.loadURL(WHATSAPP_URL, { userAgent: CHROME_UA })
  dl.wireDownloads(wa.webContents.session, 'whatsapp') // images/files saved from WhatsApp land in the common list too
  deps.wireContextMenu(wa, false)                        // Chrome-style right-click menu (Copy Image, etc.)
  dl.wireEscToCloseDownloads(wa)                        // Esc closes the downloads panel
  wa.webContents.setWindowOpenHandler(({ url }) => { security.openExternal(shell, url); return { action: 'deny' } })
  whatsapps[id] = wa
  const w = deps.getWin(); if (w) w.contentView.addChildView(wa)
  // Keep the downloads catcher + panel on top if they're open when a WA view is added.
  dl.raiseDownloadsPanel()
}


/**
 * Fully unload an account's view — used by "pause" (free the memory + network
 * of an account you don't need right now) and by account removal. The login
 * session survives in its persist: partition, so resuming is just a reload.
 */
function destroyWhatsappView(id) {
  const wa = whatsapps[id]
  if (!wa) return
  const w = deps.getWin()
  if (w) { try { w.contentView.removeChildView(wa) } catch { /* already detached */ } }
  try { wa.webContents.close() } catch { /* already closed */ }
  delete whatsapps[id]
}

module.exports = {
  init,
  whatsapps,
  WHATSAPP_URL,
  CHROME_UA,
  focusWhatsapp,
  pasteIntoWhatsappComposer,
  shareImageToWhatsApp,
  shareFileToWhatsApp,
  dropFileIntoWhatsApp,
  createWhatsappView,
  destroyWhatsappView,
}
