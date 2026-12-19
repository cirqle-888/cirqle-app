'use strict'

/**
 * Start at login and keep running in the tray (native apps, phase 3).
 *
 * A messenger is only useful if it is running: Slack and Teams start with the
 * computer and keep their connection open from the tray, so a message shows
 * as an alert the moment it is sent, not when someone next opens the app.
 * Cirqle Desktop now does the same:
 *   · it starts when the person signs in to the computer, behind the scenes
 *     (no window jumps up), with Chat connected and its alerts on;
 *   · closing the window on Windows keeps it running in the tray, as on Mac
 *     it already kept running in the Dock. Quit from the tray menu ends it.
 * Both are switches in the tray menu, on by default, remembered in the
 * layout file. A development run (`npm start` from source) never registers
 * itself to start at login.
 */
const { app } = require('electron')
const { state, saveSettings } = require('./settings')

const HIDDEN_ARG = '--hidden'

/** Defaults for people upgrading from a version without these switches. */
if (typeof state.openAtLogin !== 'boolean') state.openAtLogin = true
if (typeof state.keepInTray !== 'boolean') state.keepInTray = true

/**
 * Only a packaged app registers itself: a dev run would register the bare
 * Electron binary. A Microsoft Store copy cannot (the Store manages startup).
 */
const canRegister = () => app.isPackaged && !process.windowsStore && (process.platform === 'darwin' || process.platform === 'win32')

/** Tell the system whether to start the app at login, matching the switch. */
function applyOpenAtLogin() {
  if (!canRegister()) return
  try {
    app.setLoginItemSettings({
      openAtLogin: state.openAtLogin,
      // macOS before 13 honours this; later versions start it normally and
      // startedAtLogin() hides the window instead.
      openAsHidden: true,
      // Windows: the argument tells this process it was started by login.
      args: [HIDDEN_ARG],
    })
  } catch (err) { console.error('[login] Could not change the login item:', err.message) }
}

/** Was this launch the computer starting the app at login (so: stay out of sight)? */
function startedAtLogin() {
  if (process.argv.includes(HIDDEN_ARG)) return true
  if (process.platform === 'darwin') {
    try {
      const s = app.getLoginItemSettings()
      return !!(s.wasOpenedAtLogin || s.wasOpenedAsHidden)
    } catch { return false }
  }
  return false
}

function setOpenAtLogin(on) {
  state.openAtLogin = !!on
  saveSettings()
  applyOpenAtLogin()
}

function setKeepInTray(on) {
  state.keepInTray = !!on
  saveSettings()
}

/** Closing the window: hide it instead of quitting (Windows/Linux, when the switch is on). */
function closeHides() {
  return process.platform !== 'darwin' && state.keepInTray
}

module.exports = { canRegister, applyOpenAtLogin, startedAtLogin, setOpenAtLogin, setKeepInTray, closeHides, HIDDEN_ARG }
