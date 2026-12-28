'use strict'

/**
 * Cirqle Desktop — main process.
 *
 * One window, two side-by-side web views: Cirqle on the left, WhatsApp Web on
 * the right. Electron loads web.whatsapp.com as a top-level page (not an
 * iframe), so X-Frame-Options doesn't apply — the proven Rambox/Ferdi pattern.
 *
 * Workflow is fully manual: you copy in the WhatsApp pane and paste into
 * Cirqle. The "New request from clipboard" action (toolbar / ⌘⇧N), the native
 * Capture menu's clipboard history, and the New-record shortcuts all drive
 * Cirqle's Quick Capture via the `cirqle:capture` window event (preload-cirqle).
 */

const { app, BaseWindow, BrowserWindow, WebContentsView, ipcMain, globalShortcut, clipboard, shell, Menu, nativeImage, screen, Notification } = require('electron')
const path = require('path')
const fs = require('fs')
const { spawn } = require('child_process')

// Dev escape hatch: run a second instance (own settings + single-instance
// lock) alongside the installed app. Must precede every app.getPath() reader.
if (process.env.CIRQLE_USERDATA) app.setPath('userData', process.env.CIRQLE_USERDATA)

const security = require('./main/security')
security.install(ipcMain)
const CH = require('./shared/ipc-channels')
const { state, saveSettings } = require('./main/settings')
const dl = require('./main/downloads')
const wa = require('./main/whatsapp')
const layoutMod = require('./main/layout')
const menus = require('./main/menus')
const notifications = require('./main/notifications')
const presence = require('./main/presence')
const updates = require('./main/updates')
const tray = require('./main/tray')
const login = require('./main/login')
const deeplinks = require('./main/deeplinks')
const health = require('./main/pane-health')
const workspaces = require('./main/workspaces')
const clientWorkspace = require('./main/client-workspace')
const quick = require('./main/quick-actions')
const toolbarMenus = require('./main/toolbar-menus')
const memory = require('./main/memory')
// Cap Chromium's HTTP cache in every session (Cirqle, browser, each WhatsApp
// account). Read when each session is created, so it must be set before ready.
app.commandLine.appendSwitch('disk-cache-size', String(memory.DISK_CACHE_BYTES))
health.init({ getWin: () => win })
updates.init({ getChrome: () => chrome, allowInstall: async () => {
  const ok = await health.confirmClose(['studio', 'studio2'])
  if (ok) quitApproved = true
  return ok
} })
const { buildMenu, wireContextMenu, truncate } = menus

menus.init({
  getWin: () => win,
  reloadCirqle: () => reloadCirqleView(),
  reloadStudio: (which) => reloadStudio(which),
  toggleStudio: () => toggleStudio(),
  toggleStudio2: () => toggleStudio2(),
  sendClipboardToCirqle: () => sendClipboardToCirqle(),
  navigate: (r) => navigate(r),
  printActive: () => printActivePane(),
})
const { layout, applyPreset, TOOLBAR_H, MIN_RATIO, MAX_RATIO, MAX_PANES } = layoutMod

layoutMod.init({
  getWin: () => win,
  getChrome: () => chrome,
  getCirqle: () => cirqle,
  getCirqle2: () => cirqle2,
  getStudio: () => studio,
  getStudio2: () => studio2,
  getWebs: () => webs,
  getSplitters: () => splitters,
  getOverlay: () => overlay,
  ensureView: (pane) => ensureView(pane),
  ensureSplitters: (n) => ensureSplitters(n),
})
const { whatsapps, WHATSAPP_URL, CHROME_UA, focusWhatsapp, pasteIntoWhatsappComposer, shareImageToWhatsApp, shareFileToWhatsApp, dropFileIntoWhatsApp, createWhatsappView } = wa

wa.init({
  feedback: result => chrome?.webContents.send(CH.SHARE_STATUS, result),
  getWin: () => win,
  sendStateToChrome: () => { if (chrome) chrome.webContents.send(CH.STATE, state) },
  applyPreset: (p) => applyPreset(p),
  layout: () => layout(),
  wireContextMenu: (v, c) => wireContextMenu(v, c),
  ensureWaPane: (id) => ensureWaPane(id),
})

dl.init({
  getWin: () => win,
  getChrome: () => chrome,
  buildMenu: () => buildMenu(),
  shareFileToWhatsApp: (p, o) => shareFileToWhatsApp(p, o),
  closeOtherPopups: () => closeOtherPopups(),
  truncate: (x, n) => truncate(x, n),
})

const CIRQLE_URL = (process.env.CIRQLE_URL || 'https://app.cirqle.work').replace(/\/$/, '')
// Offer Studio — the flyer app. A sibling of Cirqle rather than a website:
// same people, same sign-in, and the thing designers have open all day beside
// it. STUDIO_URL overrides it the way CIRQLE_URL does, for `npm run dev`.
const STUDIO_URL = (process.env.STUDIO_URL || 'https://flyer.cirqle.work').replace(/\/$/, '')
let win, chrome, cirqle, cirqle2, studio, studio2, overlay
// The page a Studio pane was on when memory.js freed it, so it reopens there.
const freedUrls = {}
clientWorkspace.init({ cirqleUrl: CIRQLE_URL, studioUrl: STUDIO_URL, feedback: result => chrome?.webContents.send(CH.SHARE_STATUS,result), focusWhatsapp, copyText: text => clipboard.writeText(text) })
const splitters = []   // one per pane boundary, managed by ensureSplitters()
const webs = {}        // built-in browser panes, keyed by web-tab id

const DL_PANEL_W = 380
const DL_PANEL_H = 460


// New-window (target=_blank / window.open) links from the Cirqle pane: if they
// point at a file (report / invoice PDF, Excel, CSV, image) download it into the
// Cirqle folder so it lands in the tray; otherwise open in the system browser.
//
// A BLANK window is different: every Print button in the app (invoices,
// quotations, payroll, statements, funds, analysis) opens one, writes the
// document into it and calls print(); the chat's Files tab opens one and then
// points it at a signed file. Denying it, as before, made all of those do
// nothing in the desktop app. It opens as a plain sandboxed window with no
// bridge: print() shows the system dialog; a file it is pointed at goes to the
// download shelf and the window closes; any other address goes to the browser.
function makeWindowOpenHandler(getView) {
  return ({ url }) => {
    if (security.looksLikeFile(url)) {
      try { getView().webContents.downloadURL(url); return { action: 'deny' } } catch { /* fall through to browser */ }
    }
    if (url === 'about:blank' || url === '') {
      return {
        action: 'allow',
        createWindow: options => {
          const child = new BrowserWindow({
            ...options, width: 960, height: 760, autoHideMenuBar: true, title: 'Cirqle',
            webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, preload: undefined },
          })
          child.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
          child.webContents.on('will-navigate', (event, next) => {
            if (next === 'about:blank') return
            event.preventDefault()
            if (security.looksLikeFile(next)) { try { getView().webContents.downloadURL(next) } catch { /* nothing to save with */ } }
            else security.openExternal(shell, next)
            if (!child.isDestroyed()) child.close()
          })
          return child.webContents
        },
      }
    }
    security.openExternal(shell, url)
    return { action: 'deny' }
  }
}

/** Print whichever Cirqle / Offer Studio pane has the focus (⌘P). */
function printActivePane() {
  const { webContents } = require('electron')
  const focused = webContents.getFocusedWebContents()
  const panes = [cirqle, cirqle2, studio, studio2].filter(Boolean)
  const target = panes.find(v => focused && v.webContents === focused) || cirqle
  if (target && !target.webContents.isDestroyed()) target.webContents.print({}, () => {})
}

function dataUrlToImage(dataUrl) {
  try { return nativeImage.createFromDataURL(dataUrl) } catch { return null }
}
// Dismiss any other transient floating layer so only one is ever open.
function closeOtherPopups() {
  if (overlay) { win.contentView.removeChildView(overlay); overlay = null }
}

// Views are z-ordered by insertion; panes never overlap each other but the
// splitters + toolbar (and any floating panel) must stay above every pane.
// Call after adding ANY pane view.
function raiseChrome() {
  if (!win) return
  for (const s of splitters) { win.contentView.removeChildView(s); win.contentView.addChildView(s) }
  if (chrome) { win.contentView.removeChildView(chrome); win.contentView.addChildView(chrome) }
  dl.raiseDownloadsPanel()
}

function makeSplitter(i) {
  const s = new WebContentsView({ webPreferences: { preload: path.join(__dirname, 'preload-ui.js') } })
  s.webContents.loadFile(path.join(__dirname, 'splitter.html'), { query: { i: String(i) } })
  return s
}
// Keep exactly n splitter views alive (n = pane count − 1).
function ensureSplitters(n) {
  while (splitters.length < n) {
    const s = makeSplitter(splitters.length)
    splitters.push(s)
    if (win) win.contentView.addChildView(s)
  }
  while (splitters.length > n) {
    const s = splitters.pop()
    if (win) { try { win.contentView.removeChildView(s) } catch { /* detached */ } }
    try { s.webContents.close() } catch { /* closed */ }
  }
}

function createCirqle2() {
  if (cirqle2) return
  // backgroundThrottling: Chromium slows timers in a hidden view to ~1/minute,
  // which is the presence heartbeat's own period — beats get dropped and the
  // person flickers to Away at their own desk. Also keeps chat's realtime
  // listeners responsive while the window is behind something.
  cirqle2 = new WebContentsView({ webPreferences: { preload: path.join(__dirname, 'preload-cirqle.js'), backgroundThrottling: false } })
  health.wire(cirqle2, 'cirqle2', CIRQLE_URL)
  cirqle2.webContents.loadURL(cirqle.webContents.getURL() || CIRQLE_URL)
  dl.wireDownloads(cirqle2.webContents.session, 'cirqle')
  wireContextMenu(cirqle2, true)
  dl.wireEscToCloseDownloads(cirqle2)
  security.protectNavigation(cirqle2, shell)
  cirqle2.webContents.setWindowOpenHandler(makeWindowOpenHandler(() => cirqle2))
  // The pane's label follows the page: "Prompt Studio" while it shows Prompt
  // Studio, otherwise the plain compare label the toolbar already knows.
  const nameIt = (url) => {
    const title = besideTitle(url)
    if (state.paneTitles.cirqle2 === title) return
    state.paneTitles.cirqle2 = title
    layoutMod.broadcast()
  }
  cirqle2.webContents.on('did-navigate', (_e, url) => nameIt(url))
  cirqle2.webContents.on('did-navigate-in-page', (_e, url, isMainFrame) => { if (isMainFrame) nameIt(url) })
  win.contentView.addChildView(cirqle2)
  raiseChrome()
}

/** What to call the second Cirqle pane for the page it is on (null = "compare"). */
function besideTitle(url) {
  return String(url || '').startsWith(CIRQLE_URL + '/dashboard/prompt-studio') ? 'Prompt Studio' : null
}

/**
 * Open a Cirqle page in the second Cirqle pane, beside whatever is on screen —
 * how Prompt Studio opens next to the client or the WhatsApp chat it is for.
 * Called again for a page that is already showing there, it puts the pane away
 * (so the toolbar button toggles). With no room for another pane the page opens
 * in the main pane instead, rather than doing nothing.
 */
function openBeside(route) {
  const url = CIRQLE_URL + route
  if (state.panes.includes('cirqle2')) {
    if (cirqle2 && cirqle2.webContents.getURL().startsWith(url)) { layoutMod.removePane('cirqle2'); return }
    cirqle2?.webContents.loadURL(url)
  } else if (layoutMod.addPane('cirqle2')) {
    cirqle2?.webContents.loadURL(url)
  } else {
    navigate(route)
    return
  }
  state.paneTitles.cirqle2 = besideTitle(url)
  layoutMod.broadcast()
  cirqle2?.webContents.focus()
}

/** Bring the window forward — quick actions run from the tray and the Dock too. */
function showApp() {
  if (!win || win.isDestroyed()) return
  if (win.isMinimized()) win.restore()
  win.show()
  win.focus()
}

/** Open Cirqle's own search (⌘K) by pressing the key in the main pane. */
function openSearch() {
  ensureCirqleVisible()
  const wc = cirqle.webContents
  wc.focus()
  const modifiers = [process.platform === 'darwin' ? 'meta' : 'control']
  wc.sendInputEvent({ type: 'keyDown', keyCode: 'K', modifiers })
  wc.sendInputEvent({ type: 'keyUp', keyCode: 'K', modifiers })
}

/**
 * The Offer Studio pane.
 *
 * A first-class pane rather than a browser tab pointed at the right address,
 * because the difference is the whole point of asking for it: downloads land
 * in the common shelf, right-click offers Share Image to Linked WhatsApp —
 * which for a finished flyer IS the job — and the login lives in the same
 * session as Cirqle's rather than the sandboxed browsing one.
 *
 * Not destroyed when its split closes, unlike a browser pane. A browser pane
 * is a page you glanced at; this is a spreadsheet somebody is halfway through
 * typing into, and throwing away the view would throw that away with it.
 */
function createStudio() {
  if (studio) return
  studio = buildStudioView(freedUrls.studio || STUDIO_URL, 'studio')
  delete freedUrls.studio
}

/**
 * The second Offer Studio pane — the flyer app split in two.
 *
 * Two panes of the same app rather than one, because that is how the work is
 * actually done: the offer sheet open on one side, and the offer list, the
 * photo library, or another client's sheet on the other. It opens on whatever
 * page pane one is showing ("split this in two") and the two navigate apart
 * from there.
 *
 * Unlike cirqle2, which settings.js strips at startup, this pane comes back
 * with the window. Same reason the first Studio pane does: a half-typed
 * spreadsheet is not a view you glanced at, and a second one is no less
 * somebody's work in progress.
 */
function createStudio2() {
  if (studio2) return
  studio2 = buildStudioView(freedUrls.studio2 || studioUrlNow(), 'studio2')
  delete freedUrls.studio2
}

/** Whatever the first Studio pane is showing, or the home page if it is not up. */
function studioUrlNow() {
  return (studio && studio.webContents.getURL()) || freedUrls.studio || STUDIO_URL
}

/** Shared builder: the two Studio panes differ only in where they start. */
function buildStudioView(startUrl, paneId) {
  // backgroundThrottling off for the same reason as Cirqle's panes: the sheet
  // autosaves on a timer, and Chromium slows timers in a hidden view to about
  // one a minute.
  const v = new WebContentsView({ webPreferences: { preload: path.join(__dirname, 'preload-cirqle.js'), backgroundThrottling: false } })
  health.wire(v, paneId, STUDIO_URL)
  v.webContents.loadURL(startUrl)
  dl.wireDownloads(v.webContents.session, 'cirqle')
  wireContextMenu(v, true)
  dl.wireEscToCloseDownloads(v)
  security.protectNavigation(v, shell)
  v.webContents.setWindowOpenHandler(makeWindowOpenHandler(() => v))
  win.contentView.addChildView(v)
  raiseChrome()
  return v
}

/** Open Offer Studio beside whatever is there, or put it away if it is up. */
function toggleStudio() {
  if (state.panes.includes('studio')) closePane('studio')
  else layoutMod.addPane('studio')
  layoutMod.broadcast()
}

/**
 * The same, for the second pane. Note what this deliberately does NOT do:
 * re-point the view at pane one's page the way the Cirqle compare toggle
 * does. Closing the split and opening it again should find the sheet where
 * you left it, not back at the top.
 */
function toggleStudio2() {
  if (state.panes.includes('studio2')) closePane('studio2')
  else layoutMod.addPane('studio2')
  layoutMod.broadcast()
}

/** Reload a Studio pane in place, keeping the page. See reloadCirqleView for why. */
function reloadStudio(which) {
  const v = which === 'studio2' ? studio2 : studio
  if (!v) return
  const wc = v.webContents
  if (wc.getURL().startsWith(STUDIO_URL)) wc.reload()
  else wc.loadURL(STUDIO_URL)
}

// ── Built-in browser panes ────────────────────────────────────────────────────
// Hardened: shared 'persist:web' session (logins survive restarts), sandboxed
// renderer, no preload/node access, every site permission denied, downloads
// wired into the common shelf. window.open lands in a new split when there's
// room, else navigates the same pane.
const WEB_HOME = 'https://www.google.com/'
let webSessionWired = false

function webTabFor(id) { return state.webTabs.find(t => t.id === id) }

function createWebView(id) {
  if (webs[id]) return
  const tab = webTabFor(id)
  if (!tab) return
  const v = new WebContentsView({
    webPreferences: { partition: 'persist:web', preload: path.join(__dirname, 'preload-whatsapp.js'), sandbox: true, contextIsolation: true, nodeIntegration: false },
  })
  v.webContents.setUserAgent(wa.CHROME_UA)
  if (!webSessionWired) {
    webSessionWired = true
    dl.wireDownloads(v.webContents.session, 'browser')
    v.webContents.session.setPermissionRequestHandler((_wc, _permission, callback) => callback(false))
  }
  wireContextMenu(v, false)
  dl.wireEscToCloseDownloads(v)
  v.webContents.on('did-navigate', (_e, url) => { tab.url = url; saveSettings(); layoutMod.broadcast() })
  v.webContents.on('did-navigate-in-page', (_e, url, isMainFrame) => {
    if (isMainFrame) { tab.url = url; saveSettings(); layoutMod.broadcast() }
  })
  v.webContents.on('page-title-updated', (_e, title) => {
    tab.label = truncate(title || 'Web', 16); layoutMod.broadcast()
  })
  v.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url)) {
      if (state.panes.length < MAX_PANES) addWebPane(url)
      else v.webContents.loadURL(url)
    } else {
      security.openExternal(shell, url)
    }
    return { action: 'deny' }
  })
  health.wire(v, `web:${id}`, tab.url || WEB_HOME)
  v.webContents.loadURL(tab.url || WEB_HOME)
  webs[id] = v
  win.contentView.addChildView(v)
  raiseChrome()
}

function addWebPane(url) {
  const id = `w${state.webSeq++}`
  state.webTabs.push({ id, label: `Web ${state.webTabs.length + 1}`, url: url || WEB_HOME })
  state.activeWeb = id
  return layoutMod.addPane(`web:${id}`)
}

function destroyWebView(id) {
  const v = webs[id]
  if (!v) return
  try { win.contentView.removeChildView(v) } catch { /* detached */ }
  try { v.webContents.close() } catch { /* closed */ }
  delete webs[id]
}

/**
 * Close the view behind a pane that is off screen (memory.js decides when).
 * Its login stays in its session; ensureView() builds it again on demand.
 */
function freePaneView(pane) {
  if (state.panes.includes(pane)) return
  if (pane.startsWith('wa:')) { wa.destroyWhatsappView(pane.slice(3)); return }
  const closeView = (v) => {
    try { win.contentView.removeChildView(v) } catch { /* detached */ }
    try { v.webContents.close() } catch { /* closed */ }
  }
  if (pane === 'cirqle2' && cirqle2) { closeView(cirqle2); cirqle2 = null; delete state.paneTitles.cirqle2 }
  if (pane === 'studio' && studio) { freedUrls.studio = studio.webContents.getURL(); closeView(studio); studio = null }
  if (pane === 'studio2' && studio2) { freedUrls.studio2 = studio2.webContents.getURL(); closeView(studio2); studio2 = null }
  for (const key of Object.keys(freedUrls)) if (!/^https?:/.test(freedUrls[key] || '')) delete freedUrls[key]
}

/** Pane ids that have a live view right now. */
function livePaneViews() {
  const out = []
  if (cirqle2) out.push('cirqle2')
  if (studio) out.push('studio')
  if (studio2) out.push('studio2')
  for (const id of Object.keys(whatsapps)) out.push(`wa:${id}`)
  return out
}

/** Free hidden panes now and empty the caches, then say what it saved. */
async function freeMemoryNow() {
  const userData = app.getPath('userData')
  const before = await memory.folderSize(userData)
  const freed = memory.sweep({ force: true })
  await memory.clearCaches()
  const after = await memory.folderSize(userData)
  const saved = Math.max(0, before - after)
  const panes = freed.length === 1 ? '1 hidden pane' : `${freed.length} hidden panes`
  chrome?.webContents.send(CH.SHARE_STATUS, { ok: true, message: `Closed ${panes} and cleared ${memory.formatBytes(saved)} of cache. Logins are kept.` })
}

// Lazy view resolver: layout() calls this for every pane it's about to place,
// so a pane can exist in state long before its web view has been created.
// This is also what makes WhatsApp lazy — only VISIBLE accounts get a view.
function ensureView(pane) {
  if (pane === 'cirqle2') { createCirqle2(); return }
  if (pane === 'studio') { createStudio(); return }
  if (pane === 'studio2') { createStudio2(); return }
  if (pane.startsWith('wa:')) {
    const id = pane.slice(3)
    const account = state.waAccounts.find(a => a.id === id)
    if (account && !whatsapps[id]) {
      wa.createWhatsappView(id)
      raiseChrome()
    }
    return
  }
  if (pane.startsWith('web:')) createWebView(pane.slice(4))
}

// Bring a WhatsApp account on screen: reuse its pane if visible, swap it into
// an existing WhatsApp slot, or add a new split. Unpauses the account.
function ensureWaPane(id) {
  if (!id) return
  state.expandedPane = null
  const account = state.waAccounts.find(a => a.id === id)
  if (account && account.paused) { account.paused = false }
  state.activeWa = id
  const pane = `wa:${id}`
  if (state.panes.includes(pane)) { layoutMod.syncLegacy(); layout(); saveSettings(); layoutMod.broadcast(); return }
  const existingWa = state.panes.find(p => p.startsWith('wa:'))
  if (existingWa) layoutMod.replacePane(existingWa, pane)
  else if (!layoutMod.addPane(pane)) {
    // No room (4 panes, none of them WhatsApp): swap the rightmost non-Cirqle pane.
    const victim = [...state.panes].reverse().find(p => p !== 'cirqle') || state.panes[state.panes.length - 1]
    layoutMod.replacePane(victim, pane)
  }
}

// ── Drive Cirqle's Quick Capture ──────────────────────────────────────────────
function ensureCirqleVisible() {
  if (state.expandedPane && state.expandedPane !== 'cirqle') { state.expandedPane = null; layout(); layoutMod.broadcast() }
  if (!state.panes.includes('cirqle') && !layoutMod.addPane('cirqle', { front: true })) {
    layoutMod.replacePane(state.panes[0], 'cirqle')
  }
}

function sendTextToCirqle(text) {
  ensureCirqleVisible()
  const target = CIRQLE_URL + '/dashboard/capture'
  const send = () => {
    if (text && text.trim()) {
      cirqle.webContents.send(CH.CIRQLE_CAPTURE, { text })
    }
  }
  if (!(cirqle.webContents.getURL() || '').includes('/dashboard/capture')) {
    cirqle.webContents.loadURL(target)
    cirqle.webContents.once('did-finish-load', () => setTimeout(send, 400)) // let React mount the listener
  } else {
    send()
  }
  cirqle.webContents.focus()
}
const sendClipboardToCirqle = () => sendTextToCirqle(clipboard.readText())

function navigate(route) {
  ensureCirqleVisible()
  cirqle.webContents.loadURL(CIRQLE_URL + route)
  cirqle.webContents.focus()
}

// Reload the Cirqle pane IN PLACE. Both reload paths (Cmd/Ctrl+R and the
// toolbar button) used to call loadURL(CIRQLE_URL), which is the site ROOT —
// and the web app redirects / to /dashboard. So reloading from any working
// page silently threw that page away and bounced you to the dashboard.
// reload() keeps the current URL. The guard matters: after a failed load the
// pane sits on the error.html file:// page, where reload() would just redraw
// the error — there we still want the home URL. Retry (CH.RETRY) keeps its own
// loadURL for the same reason.
function reloadCirqleView() {
  if (!cirqle) return
  const wc = cirqle.webContents
  if (wc.getURL().startsWith(CIRQLE_URL)) wc.reload()
  else wc.loadURL(CIRQLE_URL)
}

function createViews() {
  // The 2nd Cirqle (compare) is never restored across restarts.
  chrome = new WebContentsView({ webPreferences: { preload: path.join(__dirname, 'preload-ui.js') } })
  chrome.webContents.loadFile(path.join(__dirname, 'host.html'))
  chrome.webContents.once('did-finish-load', () => { chrome.webContents.send(CH.STATE, state); chrome.webContents.send(CH.UPDATE_STATUS, updates.currentStatus()) })

  dl.wireEscToCloseDownloads(chrome) // Esc from the toolbar view closes the panel too

  // See createCirqle2 for why backgroundThrottling is off.
  cirqle = new WebContentsView({ webPreferences: { preload: path.join(__dirname, 'preload-cirqle.js'), backgroundThrottling: false } })
  health.wire(cirqle, 'cirqle', CIRQLE_URL)
  cirqle.webContents.loadURL(CIRQLE_URL)
  dl.wireDownloads(cirqle.webContents.session, 'cirqle') // capture report / invoice / receipt downloads
  wireContextMenu(cirqle, true)                       // Chrome-style right-click menu
  dl.wireEscToCloseDownloads(cirqle)                     // Esc closes the downloads panel
  // Cirqle pane downloads report/invoice file links into the tray; WhatsApp
  // links keep opening in the system browser.
  security.protectNavigation(cirqle, shell)
  cirqle.webContents.setWindowOpenHandler(makeWindowOpenHandler(() => cirqle))

  // Ensure activeWa is valid
  if (!state.waAccounts.find(a => a.id === state.activeWa)) {
    if (state.waAccounts.length > 0) state.activeWa = state.waAccounts[0].id
  }
  // Drop panes whose backing account/tab no longer exists (or is paused).
  state.panes = state.panes.filter(p => {
    if (p.startsWith('wa:')) {
      const a = state.waAccounts.find(x => x.id === p.slice(3))
      return !!a && !a.paused
    }
    if (p.startsWith('web:')) return !!webTabFor(p.slice(4))
    // Offer Studio comes back. Unlike cirqle2, which is a transient
    // side-by-side comparison, this is somewhere work happens — laying it out
    // beside Cirqle and having it gone the next morning is the opposite of
    // what putting it in the toolbar was for. Its view is created lazily by
    // ensureView, like every other restored pane.
    if (p === 'studio' || p === 'studio2') return true
    return p === 'cirqle' // cirqle2 was already stripped by settings migration
  })
  if (state.panes.length === 0) state.panes = ['cirqle']
  layoutMod.syncLegacy()

  win.contentView.addChildView(cirqle)
  win.contentView.addChildView(chrome) // toolbar on top; raiseChrome() keeps it there

  // NOTE: WhatsApp/browser views are NOT created here. layout() → ensureView()
  // creates views only for panes actually on screen — accounts you aren't
  // looking at (and paused ones) cost nothing at startup.
}

// ── Hidden-toolbar hover peek ────────────────────────────────────────────────
// With the toolbar hidden, moving the cursor to the top of the window slides it
// in as an overlay (panes don't reflow); moving back down past it slides it
// away again. ⌘T still toggles it permanently.
//
// "Top of the window" includes the system title bar (the strip with the
// red/yellow/green buttons on a Mac). It used to count only the first 5px of
// the page *below* that strip, checked every 150ms: a cursor moving up crossed
// those 5px between two checks and landed in the title bar, where the toolbar
// either never came or, if it had started to come, was sent away again
// (cursor above the page = "left"). On a MacBook it looked as if the title
// bar was covering the toolbar.
const PEEK_POLL_MS = 80
const PEEK_BELOW_TOP = 8 // px of page under the title bar that also count as "top"
let toolbarPeek = false
let peekSlide = null
let peekY = -TOOLBAR_H // where the toolbar is now, so a reversed slide starts from there
function slideToolbar(show) {
  if (!win || !chrome) return
  if (peekSlide) { clearInterval(peekSlide); peekSlide = null }
  const width = win.getContentBounds().width
  const from = peekY
  const to = show ? 0 : -TOOLBAR_H
  let step = 0
  const STEPS = 4 // ~60ms of slide — visible motion without feeling laggy
  chrome.setVisible(true)
  peekSlide = setInterval(() => {
    step++
    peekY = Math.round(from + (to - from) * (step / STEPS))
    chrome.setBounds({ x: 0, y: peekY, width, height: TOOLBAR_H })
    if (step >= STEPS) {
      clearInterval(peekSlide); peekSlide = null
      if (!show) chrome.setVisible(false)
    }
  }, 15)
}
function pollToolbarPeek() {
  if (!win || !chrome || state.showToolbar) { toolbarPeek = false; peekY = -TOOLBAR_H; return }
  if (!win.isVisible() || win.isMinimized()) return
  let pt
  try { pt = screen.getCursorScreenPoint() } catch { return }
  const b = win.getContentBounds()
  const frameTop = Math.min(win.getBounds().y, b.y) // title bar top (= b.y in full screen)
  const inX = pt.x >= b.x && pt.x <= b.x + b.width
  const inTitleBar = pt.y >= frameTop && pt.y < b.y
  const dy = pt.y - b.y
  const atTop = inX && (inTitleBar || (dy >= 0 && dy <= PEEK_BELOW_TOP))
  const overToolbar = inX && (inTitleBar || (dy >= 0 && dy <= TOOLBAR_H + 12))
  if (!toolbarPeek && atTop) {
    toolbarPeek = true
    slideToolbar(true)
  } else if (toolbarPeek && !overToolbar) {
    toolbarPeek = false
    slideToolbar(false)
  }
}

notifications.init({
  getWin: () => win,
  getChrome: () => chrome,
  getCirqle: () => cirqle,
  ensureCirqleVisible: () => ensureCirqleVisible(),
  cirqleUrl: CIRQLE_URL,
})
notifications.register()
toolbarMenus.register({ getWin: () => win, getChrome: () => chrome, switchWa: ensureWaPane, reloadCirqle: reloadCirqleView, freeMemory: () => freeMemoryNow(), isLoaded: (id) => !!whatsapps[id] })
quick.init({
  showApp: () => showApp(),
  navigate: (r) => navigate(r),
  openBeside: (r) => openBeside(r),
  sendClipboardToCirqle: () => sendClipboardToCirqle(),
  openSearch: () => openSearch(),
})
// The toolbar's Quick button (a native menu: an HTML dropdown would be clipped
// by the 48px toolbar view) and its one-click buttons.
ipcMain.on(CH.QUICK_MENU, () => Menu.buildFromTemplate(quick.template()).popup())
ipcMain.on(CH.QUICK_RUN, (_e, id) => { if (typeof id === 'string') quick.run(id) })

// No init(): presence answers from the OS, not from any window or view.
presence.register()


// ── IPC from the toolbar / splitter / overlay / error page ────────────────────
ipcMain.on(CH.LAYOUT_PRESET, (_e, p) => applyPreset(p))
ipcMain.on(CH.RELOAD, (_e, which) => {
  if (which === 'cirqle') reloadCirqleView()
  if (which === 'studio' || which === 'studio2') reloadStudio(which)
  if (which === 'whatsapp' && whatsapps[state.activeWa]) whatsapps[state.activeWa].webContents.reload()
})
ipcMain.on(CH.GO_BACK, () => { if (cirqle && cirqle.webContents.canGoBack()) cirqle.webContents.goBack() })
ipcMain.on(CH.GO_FORWARD, () => { if (cirqle && cirqle.webContents.canGoForward()) cirqle.webContents.goForward() })
ipcMain.on(CH.TOGGLE_FULLSCREEN, () => { if (win) win.setFullScreen(!win.isFullScreen()) })
// ── Downloads panel ───────────────────────────────────────────────────────────
ipcMain.on(CH.DOWNLOADS_TOGGLE, dl.toggleDownloadsPanel)
ipcMain.on(CH.DOWNLOADS_CLOSE, dl.closeDownloadsPanel)
ipcMain.on(CH.DOWNLOADS_OPEN, (_e, id) => { const d = dl.findDownload(id); if (d) shell.openPath(d.path) })
ipcMain.on(CH.DOWNLOADS_REVEAL, (_e, id) => { const d = dl.findDownload(id); if (d) shell.showItemInFolder(d.path) })
ipcMain.on(CH.DOWNLOADS_REMOVE, (_e, id) => dl.removeDownload(id))
ipcMain.on(CH.DOWNLOADS_CLEAR, dl.clearDownloads)
ipcMain.on(CH.DOWNLOADS_OPEN_FOLDER, () => shell.openPath(dl.downloadsDir()))
ipcMain.on(CH.DOWNLOADS_COPY, (_e, id) => {
  const d = dl.findDownload(id)
  if (!d) return
  if (dl.isImageFile(d.path)) { const img = nativeImage.createFromPath(d.path); if (!img.isEmpty()) clipboard.writeImage(img); else clipboard.writeText(d.path) }
  else clipboard.writeText(d.path)
})
ipcMain.on(CH.DOWNLOADS_SHARE_WA, (_e, id) => { const d = dl.findDownload(id); if (d) shareFileToWhatsApp(d.path) })
ipcMain.on(CH.DOWNLOADS_QUICKLOOK, (_e, id) => { const d = dl.findDownload(id); if (d && fs.existsSync(d.path)) dl.quickLookFile(d.path) })
// Native OS file drag from a shelf item → drop onto WhatsApp, Finder, anywhere.
ipcMain.on(CH.DOWNLOADS_START_DRAG, async (e, id) => {
  const d = dl.findDownload(id)
  if (!d) { console.warn('[drag] startDrag: no download record for id', id); return }
  if (!fs.existsSync(d.path)) { console.warn('[drag] startDrag: file no longer exists at', d.path); return }
  // dlCatcher is a full-window transparent scrim that sits ABOVE the WhatsApp/
  // Cirqle views (so a click anywhere outside the panel dismisses it). During a
  // native OS drag, macOS hit-tests by z-order — the drop was landing on that
  // invisible catcher instead of passing through to WhatsApp, so the file
  // silently vanished. Hide it for the (synchronous, blocking) duration of the
  // drag so the view underneath can actually receive the drop.
  // dlCatcher is a full-window transparent scrim ABOVE the panes; while it's
  // visible, a native drop over the WhatsApp pane lands on IT (no drop
  // handler) and silently vanishes. startDrag() returns IMMEDIATELY on this
  // Electron version (verified: cursor still at the drag origin when it
  // returns), so a finally{ show() } re-covers the panes mid-drag and defeats
  // the fix. Instead: hide the catcher now and re-show it once the drag is
  // over — detected by polling the cursor from the drag origin (see below).
  dl.setCatcherVisible(false)
  try {
    e.sender.startDrag({ file: d.path, icon: await dl.dragIconFor(d.path) })
    console.log('[drag] startDrag issued for', d.name)
  } catch (err) {
    console.error('[drag] startDrag failed with resolved icon, retrying with fallback icon:', err)
    try {
      e.sender.startDrag({ file: d.path, icon: FALLBACK_DRAG_ICON })
    } catch (err2) {
      console.error('[drag] startDrag failed even with fallback icon — giving up:', err2)
      dl.setCatcherVisible(true)
      return
    }
  }

  // Watch the drag from main: sample the cursor until it stops moving for a
  // moment away from the origin (= the user dropped), then re-arm the catcher.
  // If the drop point is inside the active WhatsApp pane, also complete the
  // drop synthetically — Chromium won't deliver an own-app drag to an own-app
  // WebContentsView, so without this the release does nothing.
  const cb0 = win.getContentBounds()
  const start = screen.getCursorScreenPoint()
  let last = { x: start.x, y: start.y }
  let stillFor = 0
  let ticks = 0
  const timer = setInterval(async () => {
    ticks++
    const pt = screen.getCursorScreenPoint()
    const moved = Math.abs(pt.x - last.x) > 2 || Math.abs(pt.y - last.y) > 2
    const awayFromStart = Math.abs(pt.x - start.x) > 40 || Math.abs(pt.y - start.y) > 40
    last = { x: pt.x, y: pt.y }
    if (moved || !awayFromStart) { stillFor = 0 } else { stillFor++ }
    // 3 quiet samples (~450ms) away from the origin ≈ the drop happened.
    // 20s cap: give up and just restore the catcher.
    if (stillFor >= 3 || ticks > 130) {
      clearInterval(timer)
      dl.setCatcherVisible(true)
      if (ticks > 130) return
      try {
        const wa = whatsapps[state.activeWa]
        // Only hand off when the active WhatsApp pane is actually on screen.
        if (!wa || !state.panes.includes(`wa:${state.activeWa}`)) return
        const x = pt.x - cb0.x, y = pt.y - cb0.y
        const wb = wa.getBounds()
        const pb = dl.getPanelBounds()
        const inWa = x >= wb.x && x <= wb.x + wb.width && y >= wb.y && y <= wb.y + wb.height
        const inPanel = pb && x >= pb.x && x <= pb.x + pb.width && y >= pb.y && y <= pb.y + pb.height
        console.log('[drag] drop-end hit test:', JSON.stringify({ cursor: { x, y }, waBounds: wb, inWa, inPanel }))
        if (inWa && !inPanel) {
          const r = await dropFileIntoWhatsApp(wa, d.path)
          console.log('[drag] synthetic drop result:', JSON.stringify(r))
          if (r.ok) dl.closeDownloadsPanel() // get the shelf out of the way of WhatsApp's attach preview
        }
      } catch (err) {
        console.error('[drag] post-drag WhatsApp handoff failed:', err)
      }
    }
  }, 150)
})

// ── Download flying-animation callbacks ───────────────────────────────────────
ipcMain.on(CH.FX_REPORT_BTN, (_e, rect) => dl.setDlBtnRect(rect))
ipcMain.on(CH.FX_DONE, () => dl.fxDone())

// ── Duplicate / compare: toggle a 2nd Cirqle page as a split ─────────────────
ipcMain.on(CH.CIRQLE_COMPARE_TOGGLE, () => {
  if (state.panes.includes('cirqle2')) {
    layoutMod.removePane('cirqle2')
  } else if (layoutMod.addPane('cirqle2')) {
    // addPane → layout → ensureView created the view; duplicate the current page.
    if (cirqle2) cirqle2.webContents.loadURL(cirqle.webContents.getURL() || CIRQLE_URL)
  }
})

// ── Splits: native "+" menu (the toolbar view is 48px tall — an HTML dropdown
// would be clipped at its edge, so the menu must be a native popup) ──────────
function paneTitle(p) {
  if (p === 'cirqle') return 'Cirqle'
  if (p === 'cirqle2') return 'Cirqle (copy)'
  if (p === 'studio') return 'Offer Studio'
  if (p === 'studio2') return 'Offer Studio 2'
  if (p.startsWith('wa:')) return (state.waAccounts.find(a => a.id === p.slice(3)) || {}).label || 'WhatsApp'
  if (p.startsWith('web:')) return (webTabFor(p.slice(4)) || {}).label || 'Browser'
  return p
}
ipcMain.on(CH.SPLIT_MENU, () => {
  const full = state.panes.length >= MAX_PANES
  const add = []
  if (!state.panes.includes('cirqle'))
    add.push({ label: 'Cirqle', click: () => layoutMod.addPane('cirqle', { front: true }) })
  add.push({
    label: 'Duplicate Cirqle (compare)',
    enabled: !full && !state.panes.includes('cirqle2') && state.panes.includes('cirqle'),
    click: () => { if (layoutMod.addPane('cirqle2') && cirqle2) cirqle2.webContents.loadURL(cirqle.webContents.getURL() || CIRQLE_URL) },
  })
  if (!state.panes.includes('studio')) {
    add.push({ label: 'Offer Studio', enabled: !full, click: () => layoutMod.addPane('studio') })
  }
  if (!state.panes.includes('studio2')) {
    add.push({ label: 'Offer Studio 2 (split the flyer app)', enabled: !full, click: () => layoutMod.addPane('studio2') })
  }
  for (const a of state.waAccounts) {
    if (state.panes.includes(`wa:${a.id}`)) continue
    add.push({
      label: `WhatsApp — ${a.label}${a.paused ? ' (paused)' : ''}`,
      enabled: !full,
      click: () => { if (a.paused) a.paused = false; layoutMod.addPane(`wa:${a.id}`) },
    })
  }
  add.push({ label: 'New Browser', enabled: !full, click: () => addWebPane() })

  const template = [
    { label: `Add a split (${state.panes.length}/${MAX_PANES})`, enabled: false },
    ...add,
  ]
  if (state.panes.length > 1 || state.panes[0] !== 'cirqle') {
    template.push({ type: 'separator' }, { label: 'Close a split', enabled: false })
    for (const p of state.panes) {
      template.push({ label: `Close ${paneTitle(p)}`, click: () => ipcMain.emit(CH.SPLIT_CLOSE, null, p) })
    }
  }
  // Less-used arrangements live here rather than on the toolbar, which is kept
  // for what people reach for all day.
  template.push(
    { type: 'separator' },
    { label: 'Client workspace…', click: () => ipcMain.emit(CH.CLIENT_WORKSPACE_SELECT, null) },
    { label: 'Layouts', submenu: toolbarMenus.layoutItems({ getChrome: () => chrome }) },
  )
  // NOTE: no { window } option — win is a BaseWindow, and popup() only accepts
  // a BrowserWindow; passing it makes the popup silently fail on some versions.
  Menu.buildFromTemplate(template).popup()
})

// ── Splits: add / close panes; built-in browser navigation ───────────────────
ipcMain.on(CH.SPLIT_ADD, (_e, pane) => {
  if (!pane || typeof pane !== 'object') return
  if (pane.kind === 'cirqle2') {
    if (!state.panes.includes('cirqle2') && layoutMod.addPane('cirqle2') && cirqle2) {
      cirqle2.webContents.loadURL(cirqle.webContents.getURL() || CIRQLE_URL)
    }
  } else if (pane.kind === 'studio') {
    if (!state.panes.includes('studio')) layoutMod.addPane('studio')
  } else if (pane.kind === 'studio2') {
    if (!state.panes.includes('studio2')) layoutMod.addPane('studio2')
  } else if (pane.kind === 'cirqle') {
    layoutMod.addPane('cirqle', { front: true })
  } else if (pane.kind === 'wa' && pane.id) {
    const account = state.waAccounts.find(a => a.id === pane.id)
    if (!account) return
    if (account.paused) account.paused = false
    layoutMod.addPane(`wa:${pane.id}`)
  } else if (pane.kind === 'web') {
    addWebPane(pane.url)
  }
})

let closingPane = false
async function closePane(pane) {
  if (closingPane || typeof pane !== 'string') return
  closingPane = true
  try {
  if (!await health.confirmClose([pane])) return
  if (!layoutMod.removePane(pane)) return
  // Closing a browser split closes its tab too — a hidden loaded browser is
  // exactly the resource drain this feature exists to avoid.
  if (pane.startsWith('web:')) {
    const id = pane.slice(4)
    destroyWebView(id)
    state.webTabs = state.webTabs.filter(t => t.id !== id)
    if (state.activeWeb === id) state.activeWeb = state.webTabs[0]?.id ?? null
    saveSettings(); layoutMod.broadcast()
  }
  } finally { closingPane = false }
}
ipcMain.on(CH.SPLIT_CLOSE, (_e, pane) => closePane(pane))

ipcMain.on(CH.WEB_NAV, (_e, { id, op, url } = {}) => {
  const v = webs[id]
  if (!v) return
  const wc = v.webContents
  if (op === 'back' && wc.canGoBack()) wc.goBack()
  else if (op === 'forward' && wc.canGoForward()) wc.goForward()
  else if (op === 'reload') wc.reload()
  else if (op === 'url' && typeof url === 'string' && url.trim()) {
    let target = url.trim()
    // Bare words become a search; bare domains get https://.
    if (!/^[a-z]+:\/\//i.test(target)) {
      target = /^[\w-]+(\.[\w-]+)+(\/|$|\?)/.test(target)
        ? `https://${target}`
        : `https://www.google.com/search?q=${encodeURIComponent(target)}`
    }
    try { if (['https:', 'http:'].includes(new URL(target).protocol)) wc.loadURL(target) } catch {}
  }
  state.activeWeb = id
})

// ── Share (from the Cirqle pane → the linked WhatsApp pane) ────────────────────
// action: 'copy' (copy image + focus WA), 'paste' (auto-paste into open chat),
// 'download' (save into common downloads + reveal in Finder to drag in).
ipcMain.handle(CH.SHARE_RECEIPT, async (_e, { dataUrl, filename, action, caption } = {}) => {
  if (action === 'download') {
    const p = dl.saveDataUrlToDownloads(dataUrl, filename)
    if (p) { focusWhatsapp(); shell.showItemInFolder(p) }
    const result = { ok: !!p, action: 'download', path: p, message: p ? 'Receipt saved. Drag it into the correct WhatsApp chat and review before sending.' : 'Could not save the receipt image.' }
    chrome?.webContents.send(CH.SHARE_STATUS, result)
    return result
  }
  const img = dataUrlToImage(dataUrl)
  if (!img || img.isEmpty()) return { ok: false, reason: 'bad-image' }
  const r = await shareImageToWhatsApp(img, { autoPaste: action === 'paste', caption })
  return { ...r, action }
})
// The web app's clipboard helper falls back to this: navigator.clipboard
// rejects inside a WebContentsView that isn't the focused document, but the
// main process can always write to the OS clipboard.
ipcMain.handle(CH.CLIPBOARD_WRITE, (_e, text) => {
  try { clipboard.writeText(String(text ?? '')); return true }
  catch { return false }
})
ipcMain.on(CH.CAPTURE_CLIPBOARD, sendClipboardToCirqle)
ipcMain.on(CH.RETRY, (event, pane) => health.retry(pane, event?.sender))
ipcMain.on(CH.PANE_RETRY, (_e, pane) => health.retry(pane))
ipcMain.on(CH.PANE_SAVE_STATUS, (event, status) => health.report(event.sender, status))
ipcMain.on(CH.PANE_EXPAND, (_e, pane) => workspaces.expand(pane))
ipcMain.on(CH.CLIENT_WORKSPACE_SELECT, () => {
  navigate('/dashboard/clients?workspace=1')
  chrome?.webContents.send(CH.SHARE_STATUS,{ok:true,message:'Choose a client, then click Open client workspace.'})
})
ipcMain.handle(CH.CLIENT_WORKSPACE_OPEN, (_e, client) => clientWorkspace.open(client))
ipcMain.on(CH.CLIENT_WORKSPACE_CHAT, () => clientWorkspace.chat())
ipcMain.handle(CH.APP_VERSION, () => app.getVersion())
ipcMain.handle(CH.UPDATE_ACTION, (_e, action) => action === 'install' ? updates.installUpdate() : updates.checkForUpdates({ interactive: true }))

ipcMain.on(CH.WA_ADD, () => {
  const newId = Date.now().toString()
  state.waAccounts.push({ id: newId, label: `WA ${state.waAccounts.length + 1}` })
  ensureWaPane(newId) // swaps into the current WhatsApp slot (or adds a split)
})

// Clicking a WhatsApp tab brings that account on screen — into the existing
// WhatsApp slot if there is one, as a new split otherwise. Unpauses it.
ipcMain.on(CH.WA_SWITCH, (_e, id) => ensureWaPane(id))

ipcMain.on(CH.WA_REMOVE, (_e, id) => {
  if (state.waAccounts.length <= 1) return // Keep at least one
  state.waAccounts = state.waAccounts.filter(a => a.id !== id)
  if (state.activeWa === id) state.activeWa = state.waAccounts[0].id
  const pane = `wa:${id}`
  if (state.panes.includes(pane)) {
    if (!layoutMod.removePane(pane)) layoutMod.replacePane(pane, `wa:${state.activeWa}`)
  }
  wa.destroyWhatsappView(id)
  // Its chats, media and login go too; the folder itself is deleted at the next start.
  memory.eraseWhatsappAccount(id).catch(() => {})
  layout(); saveSettings()
  if (chrome) chrome.webContents.send(CH.STATE, state)
})

// Keep loaded for alerts: memory.js never frees this account while it is off
// screen, so its notifications keep coming. Off by default.
ipcMain.on(CH.WA_KEEP_ALIVE, (_e, { id, keepAlive } = {}) => {
  const account = state.waAccounts.find(a => a.id === id)
  if (!account) return
  account.keepAlive = !!keepAlive
  saveSettings()
  if (chrome) chrome.webContents.send(CH.STATE, state)
})

// Mute: silence every sound from that account's pane (message chimes included)
// so a message to a group you're in from 3 linked accounts dings once, not 3×.
ipcMain.on(CH.WA_MUTE, (_e, { id, muted } = {}) => {
  const account = state.waAccounts.find(a => a.id === id)
  if (!account) return
  account.muted = !!muted
  if (whatsapps[id]) whatsapps[id].webContents.setAudioMuted(!!muted)
  saveSettings()
  if (chrome) chrome.webContents.send(CH.STATE, state)
})

// Pause: fully unload the account — no network, no memory, no notifications —
// until its tab is clicked again. The login session survives in its partition.
ipcMain.on(CH.WA_PAUSE, (_e, { id, paused } = {}) => {
  const account = state.waAccounts.find(a => a.id === id)
  if (!account) return
  account.paused = !!paused
  if (paused) {
    const pane = `wa:${id}`
    if (state.panes.includes(pane) && !layoutMod.removePane(pane)) {
      // It was the only pane — fall back to Cirqle.
      layoutMod.replacePane(pane, 'cirqle')
    }
    wa.destroyWhatsappView(id)
  } else {
    ensureWaPane(id)
  }
  saveSettings()
  if (chrome) chrome.webContents.send(CH.STATE, state)
})

ipcMain.on(CH.WA_RENAME, (_e, { id, label }) => {
  const account = state.waAccounts.find(a => a.id === id)
  if (account) {
    account.label = label || account.label
    saveSettings()
    if (chrome) chrome.webContents.send(CH.STATE, state)
  }
})

ipcMain.on(CH.CIRQLE_LOGO, (_e, url) => {
  // Only absolute http(s)/data URLs can render in the file:// toolbar chrome;
  // anything else (relative path, junk) clears back to the bundled mark. The
  // result is persisted, so a dead URL from an old deploy is also flushed out
  // of layout.json the next time the page reports its logo.
  const clean = (typeof url === 'string' && /^(https?:|data:image\/)/i.test(url)) ? url : ''
  if (state.logoUrl !== clean) {
    state.logoUrl = clean
    saveSettings()
    if (chrome) chrome.webContents.send(CH.STATE, state)
  }
})

// Draggable splitters: on drag start we float a full-body overlay view that
// keeps receiving mouse events even as the pointer passes over the web views.
// The boundary index rides along in the overlay's query string.
ipcMain.on(CH.SPLITTER_START, (_e, i) => {
  dl.closeDownloadsPanel() // only one floating layer at a time
  if (overlay) return
  overlay = new WebContentsView({ webPreferences: { preload: path.join(__dirname, 'preload-ui.js') } })
  overlay.setBackgroundColor('#00000000')
  win.contentView.addChildView(overlay)
  layout()
  overlay.webContents.loadFile(path.join(__dirname, 'overlay.html'), { query: { i: String(i ?? 0) } })
})
ipcMain.on(CH.SPLITTER_DRAG, (_e, { i, screenX } = {}) => {
  const b = win.getContentBounds()
  layoutMod.dragBoundary(i ?? 0, (screenX - b.x) / b.width)
})
ipcMain.on(CH.SPLITTER_END, () => {
  if (overlay) { win.contentView.removeChildView(overlay); overlay = null }
  saveSettings()
  if (chrome) chrome.webContents.send(CH.STATE, state)
})

// macOS: closing the window should hide it (keep the app + all views alive in
// the dock) rather than destroy it. Destroying leaves no window for the dock
// click to reopen — the previous behavior forced a full quit + relaunch.
let quitting = false

deeplinks.init({
  ready: () => !!cirqle,
  navigate: (r) => navigate(r),
  showApp: () => {
    if (!win) return
    if (win.isMinimized && win.isMinimized()) win.restore?.()
    win.show?.(); win.focus?.()
  },
})
// Single-instance lock + protocol registration must precede ready — a
// cirqle:// link can be the reason this process was launched.
if (!deeplinks.register()) return

app.whenReady().then(() => {
  // ── Microphone for chat voice notes ──────────────────────────────────────
  // Nothing is asked when the app opens. macOS shows its microphone dialog the
  // first time someone actually records a voice note (see the handler below);
  // until then the app has never touched the microphone and has no access to it.
  // Requires NSMicrophoneUsageDescription in Info.plist (electron-builder.yml).
  // Chromium layer: grant getUserMedia to our own app, deny everyone else.
  //    (Without this handler Electron silently DENIES media requests — the
  //    reason voice recording showed "Microphone access is needed".)
  const { session } = require('electron')
  session.defaultSession.setPermissionRequestHandler((wc, permission, callback, details) => {
    const url = details?.requestingUrl || wc?.getURL() || ''
    let trusted = false
    try { trusted = [CIRQLE_URL, STUDIO_URL].some(base => new URL(url).origin === new URL(base).origin) } catch {}
    if ((permission === 'media' || permission === 'microphone' || permission === 'audioCapture') && trusted) {
      // The app records voice notes and nothing else: a request that includes
      // the camera is refused at this layer, whatever the page asks.
      const types = details?.mediaTypes
      if (Array.isArray(types) && types.some(t => t !== 'audio')) return callback(false)
      // The page is asking because the person pressed record. This is the
      // moment macOS is asked, and its answer is the answer.
      if (process.platform === 'darwin') {
        const { systemPreferences } = require('electron')
        if (systemPreferences.getMediaAccessStatus('microphone') !== 'granted') {
          systemPreferences.askForMediaAccess('microphone').then(ok => callback(ok), () => callback(false))
          return
        }
      }
      return callback(true)
    }
    if (permission === 'notifications' && trusted) return callback(true)
    callback(false)
  })

  // Removed WhatsApp accounts' folders, before any account's session opens.
  memory.removeOrphanPartitions()
  memory.init({
    listViews: livePaneViews,
    free: freePaneView,
    isDirty: (pane) => !!state.saveStatus[pane]?.dirty,
  })
  memory.start()
  dl.loadDownloads() // restore the downloads history (files that still exist on disk)
  // Started by the computer at login: open behind the scenes, connected, in
  // the tray, with no window jumping up (main/login.js).
  const quietStart = login.startedAtLogin()
  win = new BaseWindow({ width: 1440, height: 900, minWidth: 900, minHeight: 600, title: 'Cirqle Desktop', show: !quietStart })
  createViews()
  deeplinks.flushPending()
  buildMenu()
  layout()
  win.on('resize', layout)
  win.on('close', (e) => {
    // Windows: closing keeps Cirqle running in the tray, so chat alerts still
    // arrive (the tray menu's "Keep Running When Closed" turns this off).
    if (!quitting && login.closeHides()) {
      e.preventDefault()
      win.hide()
      tray.noteHiddenOnce()
      return
    }
    if (process.platform === 'darwin' && !quitting) {
      e.preventDefault()
      // Hiding a window that's in native fullscreen strands its (now empty)
      // fullscreen Space as a black screen. Leave fullscreen first and hide
      // only after the transition completes.
      if (win.isFullScreen()) {
        win.once('leave-full-screen', () => win.hide())
        win.setFullScreen(false)
      } else {
        win.hide()
      }
    }
  })
  globalShortcut.register('CommandOrControl+Shift+N', sendClipboardToCirqle)
  setInterval(pollToolbarPeek, PEEK_POLL_MS)
  updates.startPeriodicChecks()
  tray.init({ getWin: () => win })
  tray.create()
  login.applyOpenAtLogin()
  // Right-click (or press and hold) the Dock icon: the same quick actions.
  if (process.platform === 'darwin' && app.dock) app.dock.setMenu(Menu.buildFromTemplate(quick.template()))
})

app.on('activate', () => { if (win && !win.isDestroyed()) win.show() })
let quitApproved = false, quitChecking = false
app.on('before-quit', event => {
  if (quitApproved) { quitting = true; return }
  event.preventDefault()
  if (quitChecking) return
  quitChecking = true
  health.confirmClose([...new Set([...state.panes, 'studio', 'studio2'])]).then(ok => {
    quitChecking = false
    if (ok) { quitApproved = true; quitting = true; app.quit() }
  }).catch(() => { quitChecking = false })
})
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit() })
app.on('will-quit', () => { globalShortcut.unregisterAll(); dl.killQuickLook() })
