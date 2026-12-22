'use strict'

/**
 * Keep Cirqle Desktop's memory and disk use in check.
 *
 * Every pane is a whole web page with its own Chromium process. A WhatsApp
 * account alone is 300–600 MB. Closing a split, or switching the WhatsApp slot
 * to another account, only HIDES the old view, so before this module a day of
 * switching left every account and every Studio / compare pane you had opened
 * loaded behind the visible ones (a Mac reported 1.9 GB for two panes on show).
 *
 * The sweep below frees a view once it has been off screen for a while. Its
 * login survives (persist: partitions, the shared default session), so coming
 * back to it is a reload of a few seconds, not a sign-in:
 *   cirqle2 (compare)   2 minutes   — a quick look beside, rebuilt from pane one
 *   studio / studio2   10 minutes   — and only once its sheet says Saved; it
 *                                     reopens on the page it was showing
 *   wa:<id>            30 minutes   — unless the account is set to "Keep
 *                                     loaded for alerts": a freed account
 *                                     sends no notifications until reopened
 * Panes still in state.panes are never touched, even when another pane is
 * expanded over them or the window is hidden in the Dock / tray.
 *
 * Disk: Chromium's HTTP cache is capped per session (main.js sets the switch
 * before ready), "Free memory and clear cache" empties those caches without
 * touching logins, and a removed WhatsApp account's data is deleted rather
 * than left behind on disk forever.
 */
const { app, session } = require('electron')
const fs = require('fs')
const path = require('path')
const { state } = require('./settings')

const MINUTE = 60 * 1000
const GRACE_MS = { cirqle2: 2 * MINUTE, studio: 10 * MINUTE, studio2: 10 * MINUTE, wa: 30 * MINUTE }
/** Chromium's HTTP cache ceiling, per session. Its own default can run to hundreds of MB each. */
const DISK_CACHE_BYTES = 100 * 1024 * 1024

const deps = {
  /** Pane ids that currently have a live web view. */
  listViews: () => [],
  /** Close the view behind a pane id (its login is kept). */
  free: () => {},
  /** True while a pane has changes that are not saved yet. */
  isDirty: () => false,
  now: () => Date.now(),
}
function init(d) { Object.assign(deps, d) }

const hiddenSince = new Map()
let timer = null

function graceFor(pane) {
  if (pane.startsWith('wa:')) return GRACE_MS.wa
  return Object.prototype.hasOwnProperty.call(GRACE_MS, pane) ? GRACE_MS[pane] : null
}

function keptForAlerts(pane) {
  if (!pane.startsWith('wa:')) return false
  const account = state.waAccounts.find(a => a.id === pane.slice(3))
  return !!(account && account.keepAlive)
}

/**
 * Free the views that have been off screen past their grace period.
 * force: free every hidden one now (the menu item) — still never a pane on
 * screen, one with unsaved changes, or an account kept loaded for alerts.
 * Returns the pane ids it freed.
 */
function sweep({ force = false } = {}) {
  const now = deps.now()
  const live = new Set(deps.listViews())
  for (const pane of [...hiddenSince.keys()]) if (!live.has(pane)) hiddenSince.delete(pane)
  const freed = []
  for (const pane of live) {
    const grace = graceFor(pane)
    if (grace === null || state.panes.includes(pane) || keptForAlerts(pane)) { hiddenSince.delete(pane); continue }
    if (!hiddenSince.has(pane)) hiddenSince.set(pane, now)
    if (deps.isDirty(pane)) continue
    if (force || now - hiddenSince.get(pane) >= grace) {
      hiddenSince.delete(pane)
      try { deps.free(pane); freed.push(pane) } catch (err) { console.error('[memory] Could not free', pane, err.message) }
    }
  }
  return freed
}

function start() {
  if (timer) return
  timer = setInterval(() => sweep(), MINUTE)
  if (timer.unref) timer.unref()
}

// ── Disk ─────────────────────────────────────────────────────────────────────
function partitionFor(id) { return `persist:whatsapp:${id}` }

/** Every session the app writes to: Cirqle + Studio, the browser panes, each WhatsApp account. */
function sessionsInUse() {
  return [
    session.defaultSession,
    session.fromPartition('persist:web'),
    ...state.waAccounts.map(a => session.fromPartition(partitionFor(a.id))),
  ]
}

/** Empty the caches. Logins, cookies, chats and saved pages are not touched. */
async function clearCaches() {
  await Promise.allSettled(sessionsInUse().flatMap(s => [
    s.clearCache(),
    s.clearCodeCaches({}),
    s.clearStorageData({ storages: ['shadercache'] }),
  ]))
}

/** Delete everything a removed WhatsApp account stored (its login included). */
async function eraseWhatsappAccount(id) {
  const s = session.fromPartition(partitionFor(id))
  await Promise.allSettled([s.clearStorageData(), s.clearCache(), s.clearCodeCaches({})])
}

/**
 * At startup, before any WhatsApp session is opened: delete the folders of
 * accounts that are no longer in the list. Earlier versions kept them forever
 * after "Remove account". Electron names the folder after the partition,
 * lower-cased and URL-escaped, so both forms are matched.
 */
function removeOrphanPartitions(root = app.getPath('userData')) {
  const dir = path.join(root, 'Partitions')
  let names
  try { names = fs.readdirSync(dir) } catch { return [] }
  const keep = new Set(state.waAccounts.map(a => `whatsapp:${a.id}`.toLowerCase()))
  const removed = []
  for (const name of names) {
    let decoded
    try { decoded = decodeURIComponent(name).toLowerCase() } catch { continue }
    if (!decoded.startsWith('whatsapp:') || keep.has(decoded)) continue
    try { fs.rmSync(path.join(dir, name), { recursive: true, force: true }); removed.push(name) } catch { /* in use or gone */ }
  }
  return removed
}

/** Bytes used by a folder, counted without blocking the app. */
async function folderSize(dir) {
  let total = 0
  let entries
  try { entries = await fs.promises.readdir(dir, { withFileTypes: true }) } catch { return 0 }
  for (const e of entries) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) total += await folderSize(p)
    else if (e.isFile()) { try { total += (await fs.promises.stat(p)).size } catch { /* gone */ } }
  }
  return total
}

function formatBytes(n) {
  if (n >= 1024 ** 3) return `${(n / 1024 ** 3).toFixed(1)} GB`
  if (n >= 1024 ** 2) return `${Math.round(n / 1024 ** 2)} MB`
  return `${Math.round(n / 1024)} KB`
}

module.exports = {
  init, start, sweep, GRACE_MS, DISK_CACHE_BYTES,
  clearCaches, eraseWhatsappAccount, removeOrphanPartitions, folderSize, formatBytes,
}
