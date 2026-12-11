/**
 * Shared notification sound for the whole app (browser + the Cirqle Desktop
 * shell, which loads this same web app and allows audio without a gesture).
 *
 * One module owns the sound so every surface (comms widget, chat page, bell)
 * plays the exact same tone, respects the same on/off + sound-choice
 * preference, and a burst of realtime events can't machine-gun the speaker
 * (min 1.5s between plays).
 *
 * Sounds: four built-in WebAudio presets (no asset files needed), nine
 * recorded ones shipped in public/sounds/cirqle/, plus a
 * "custom" option that plays /sounds/notification.mp3 when the workspace ships
 * one (see public/sounds/README.md) and falls back to the default chime when
 * the file is missing or fails to decode. That is the ordinary message sound.
 * Each other kind of alert (lib/notifications/alert-kinds.ts) has its own
 * louder tone — playAlert — and a reminder rings like a telephone until
 * someone taps the screen. A Normal/Loud volume setting scales them all.
 *
 * Browsers block audio until the first user gesture — installChimeUnlock
 * resumes the AudioContext on every gesture-qualifying event (on iPhone/iPad
 * that is a touch *ending* — pointerup/touchend/click — never pointerdown) so
 * sounds that arrive later actually play. A sound asked for while the context
 * is still waking up is played once it is running, not dropped.
 *
 * iOS/iPadOS Silent mode mutes web audio. A preview the user tapped, an urgent
 * message and a reminder switch the page's audio session to "playback" while
 * they sound (Safari 16.4+), so they are heard like an alarm; ordinary message
 * chimes keep respecting Silent mode.
 */

import { type AlertKind } from './alert-kinds'

const PREF_KEY = 'cirqle.notifySound'
const SOUND_KEY = 'cirqle.notifySoundName'
const VOLUME_KEY = 'cirqle.notifyVolume'
/** Fired on window whenever any sound preference changes — listeners re-read the getters. */
export const CHIME_PREF_EVENT = 'cirqle:notifySound'
/** Where the optional workspace-provided sound lives (public/sounds/). */
export const CUSTOM_SOUND_URL = '/sounds/notification.mp3'

/** What plays for someone who has never chosen a sound. */
export const DEFAULT_SOUND = 'done'

/** Recorded sounds shipped with the app, in public/sounds/cirqle/<name>.mp3. */
export const FILE_SOUNDS = ['glass', 'ting', 'hello', 'done', 'tap', 'blip', 'roll', 'morse', 'heartbeat'] as const
export type FileSoundName = (typeof FILE_SOUNDS)[number]
export const fileSoundUrl = (name: FileSoundName) => `/sounds/cirqle/${name}.mp3`
const isFileSound = (name: string): name is FileSoundName => (FILE_SOUNDS as readonly string[]).includes(name)

type PresetName = 'chime' | 'ding' | 'bell' | 'pop'
export type SoundName = PresetName | FileSoundName | 'custom'

export const SOUND_OPTIONS: Array<{ value: SoundName; label: string }> = [
  { value: 'chime', label: 'Chime' },
  { value: 'ding', label: 'Ding' },
  { value: 'bell', label: 'Bell' },
  { value: 'pop', label: 'Pop' },
  { value: 'glass', label: 'Glass' },
  { value: 'ting', label: 'Ting' },
  { value: 'hello', label: 'Hello' },
  { value: 'done', label: 'Done' },
  { value: 'tap', label: 'Tap' },
  { value: 'blip', label: 'Blip' },
  { value: 'roll', label: 'Roll' },
  { value: 'morse', label: 'Morse' },
  { value: 'heartbeat', label: 'Heartbeat' },
  { value: 'custom', label: 'Custom' },
]

/** One oscillator within a preset: frequency, start offset, stop time, shape, peak gain. */
interface Tone { freq: number; at: number; stop: number; type?: OscillatorType; peak?: number }

const PRESETS: Record<PresetName, Tone[]> = {
  // Soft E6→A6 double note — reads as "message", not "error".
  chime: [
    { freq: 1318.5, at: 0, stop: 0.5, peak: 0.12 },
    { freq: 1760, at: 0.11, stop: 0.5, peak: 0.12 },
  ],
  // Single clear G6.
  ding: [{ freq: 1567.98, at: 0, stop: 0.7, peak: 0.14 }],
  // A5 with quiet harmonics for a bell-ish ring.
  bell: [
    { freq: 880, at: 0, stop: 0.9, peak: 0.15 },
    { freq: 1760, at: 0, stop: 0.9, peak: 0.05 },
    { freq: 2637, at: 0, stop: 0.9, peak: 0.02 },
  ],
  // Two short low blips — the most discreet option.
  pop: [
    { freq: 523.25, at: 0, stop: 0.12, type: 'triangle', peak: 0.2 },
    { freq: 783.99, at: 0.06, stop: 0.2, type: 'triangle', peak: 0.15 },
  ],
}

/**
 * The louder tones, one per kind of alert. A mention is a quick rising
 * three-note call; urgent is an alarm; a reminder is a long telephone ring
 * (two bursts a second, repeated until stopped or REMINDER_RING_MS is up);
 * an alert is a clear bell.
 */
const KIND_PRESETS: Record<Exclude<AlertKind, 'message' | 'reminder'>, Tone[]> = {
  mention: [
    { freq: 1046.5, at: 0, stop: 0.16, peak: 0.3 },
    { freq: 1318.5, at: 0.14, stop: 0.3, peak: 0.3 },
    { freq: 1568, at: 0.28, stop: 0.7, peak: 0.34 },
    { freq: 1568, at: 0.8, stop: 1.2, peak: 0.3 },
  ],
  urgent: [
    { freq: 1760, at: 0, stop: 0.25, type: 'square', peak: 0.16 },
    { freq: 1174.7, at: 0.25, stop: 0.5, type: 'square', peak: 0.16 },
    { freq: 1760, at: 0.5, stop: 0.75, type: 'square', peak: 0.16 },
    { freq: 1174.7, at: 0.75, stop: 1.0, type: 'square', peak: 0.16 },
    { freq: 1760, at: 1.0, stop: 1.25, type: 'square', peak: 0.16 },
    { freq: 1174.7, at: 1.25, stop: 1.6, type: 'square', peak: 0.16 },
  ],
  alert: [
    { freq: 987.77, at: 0, stop: 1.1, peak: 0.26 },
    { freq: 1975.5, at: 0, stop: 0.8, peak: 0.08 },
    { freq: 1479.98, at: 0.3, stop: 1.1, peak: 0.2 },
  ],
}

/** How long a reminder rings when nobody touches the screen. */
export const REMINDER_RING_MS = 12_000
/** One ring: two bursts of a dual tone, then a pause — the classic telephone bell. */
const RING_PERIOD_S = 2.4
const RING_BURST: Tone[] = [
  { freq: 880, at: 0, stop: 0.42, peak: 0.3 },
  { freq: 1320, at: 0, stop: 0.42, peak: 0.16 },
  { freq: 880, at: 0.5, stop: 0.92, peak: 0.3 },
  { freq: 1320, at: 0.5, stop: 0.92, peak: 0.16 },
]

export type NotifyVolume = 'normal' | 'loud'
const VOLUME_GAIN: Record<NotifyVolume, number> = { normal: 1, loud: 2.6 }

let ctx: AudioContext | null = null
const audioFiles = new Map<string, HTMLAudioElement>()
/** Last play per kind: a mention right after a message still rings, the same kind twice does not. */
const lastPlayAt = new Map<string, number>()
let ringing: { gain: GainNode; timer: ReturnType<typeof setTimeout> } | null = null
/** Bumped by every start/stop, so a ring still waiting for audio to wake up can tell it was cancelled. */
let ringSeq = 0

export function getVolume(): NotifyVolume {
  try { return localStorage.getItem(VOLUME_KEY) === 'loud' ? 'loud' : 'normal' } catch { return 'normal' }
}

export function setVolume(v: NotifyVolume): void {
  try { localStorage.setItem(VOLUME_KEY, v) } catch { /* private mode — session-only */ }
  window.dispatchEvent(new CustomEvent(CHIME_PREF_EVENT))
}

export function isChimeEnabled(): boolean {
  try { return localStorage.getItem(PREF_KEY) !== 'off' } catch { return true }
}

export function setChimeEnabled(on: boolean): void {
  try { localStorage.setItem(PREF_KEY, on ? 'on' : 'off') } catch { /* private mode — session-only */ }
  window.dispatchEvent(new CustomEvent(CHIME_PREF_EVENT))
}

export function getSoundName(): SoundName {
  try {
    const v = localStorage.getItem(SOUND_KEY)
    if (v && SOUND_OPTIONS.some(o => o.value === v)) return v as SoundName
  } catch { /* private mode */ }
  return DEFAULT_SOUND
}

export function setSoundName(name: SoundName): void {
  try { localStorage.setItem(SOUND_KEY, name) } catch { /* private mode — session-only */ }
  window.dispatchEvent(new CustomEvent(CHIME_PREF_EVENT))
}

function ensureCtx(): AudioContext | null {
  if (typeof window === 'undefined') return null
  try {
    if (!ctx || ctx.state === 'closed') ctx = new AudioContext()
  } catch { return null }
  return ctx
}

/** Safari's AudioSession API (navigator.audioSession), where it exists. */
function audioSession(): { type: string } | null {
  if (typeof navigator === 'undefined') return null
  const s = (navigator as unknown as { audioSession?: { type?: unknown } }).audioSession
  return s && typeof s.type === 'string' ? (s as { type: string }) : null
}

let sessionTimer: ReturnType<typeof setTimeout> | null = null
/**
 * Play through iOS Silent mode for the next `ms`, then hand the session back
 * to the browser ("auto") so ordinary chimes respect Silent mode again.
 */
function holdPlayback(ms: number): void {
  const s = audioSession()
  if (!s) return
  try { s.type = 'playback' } catch { return }
  if (sessionTimer) clearTimeout(sessionTimer)
  sessionTimer = setTimeout(() => {
    sessionTimer = null
    if (ringing) return // a ring still sounding releases it when it stops
    try { s.type = 'auto' } catch { /* fine */ }
  }, ms)
}

/** iOS only opens the audio route after a sound actually starts inside a gesture. */
function primeOutput(c: AudioContext): void {
  try {
    const src = c.createBufferSource()
    src.buffer = c.createBuffer(1, 1, 22050)
    src.connect(c.destination)
    src.start(0)
  } catch { /* fine */ }
}

/**
 * Resume the shared AudioContext on the first user gesture (autoplay policy).
 * Mount once from an app-wide client component; returns a cleanup.
 */
export function installChimeUnlock(): () => void {
  const unlock = () => {
    const c = ensureCtx()
    // 'interrupted' is iOS after a call, Siri or the app being backgrounded.
    if (!c || c.state === 'running') return
    primeOutput(c)
    void c.resume().catch(() => {})
  }
  // Touch counts as a user gesture only when it ends (pointerup/touchend/click);
  // pointerdown covers a mouse. All are cheap no-ops once audio is running.
  const events = ['pointerdown', 'pointerup', 'touchend', 'click', 'keydown'] as const
  for (const e of events) window.addEventListener(e, unlock, { passive: true, capture: true })
  return () => {
    for (const e of events) window.removeEventListener(e, unlock, { capture: true })
  }
}

/**
 * Run `play` on a context that can make sound. A context still waking up
 * (gesture-locked, or interrupted on iOS) is resumed and `play` runs once it
 * is — so the first tap is heard instead of silently dropped.
 */
function withLiveCtx(play: (c: AudioContext) => void): void {
  const c = ensureCtx()
  if (!c) return
  if (c.state === 'running') { play(c); return }
  primeOutput(c)
  void c.resume()
    .then(() => { if (c.state === 'running') play(c) })
    .catch(() => { /* still locked — nothing to play into */ })
}

/** Schedule a set of tones from `t0`, into `out` (the destination unless a ring's master gain). */
function scheduleTones(c: AudioContext, tones: Tone[], t0: number, loud: number, out: AudioNode = c.destination): void {
  for (const tone of tones) {
    const gain = c.createGain()
    gain.connect(out)
    gain.gain.setValueAtTime(0.0001, t0 + tone.at)
    gain.gain.exponentialRampToValueAtTime(Math.min(0.9, (tone.peak ?? 0.12) * loud), t0 + tone.at + 0.02)
    gain.gain.exponentialRampToValueAtTime(0.0001, t0 + tone.stop)
    const osc = c.createOscillator()
    osc.type = tone.type ?? 'sine'
    osc.frequency.value = tone.freq
    osc.connect(gain)
    osc.start(t0 + tone.at)
    osc.stop(t0 + tone.stop)
  }
}

/** How long a set of tones sounds, in ms. */
const lengthMs = (tones: Tone[]) => Math.max(...tones.map(t => t.stop)) * 1000

function playTones(tones: Tone[], throughSilent: boolean): void {
  if (throughSilent) holdPlayback(lengthMs(tones) + 600)
  withLiveCtx(c => {
    try { scheduleTones(c, tones, c.currentTime, VOLUME_GAIN[getVolume()]) } catch { /* audio unavailable — fine */ }
  })
}

function playPreset(name: PresetName, throughSilent = false): void {
  playTones(PRESETS[name], throughSilent)
}

function playKindPreset(kind: keyof typeof KIND_PRESETS, throughSilent = false): void {
  playTones(KIND_PRESETS[kind], throughSilent)
}

/** Is a reminder ringing right now? */
export const isRinging = (): boolean => ringing !== null

/** Silence a ringing reminder (a tap anywhere, or its toast being dismissed). */
export function stopRinging(): void {
  ringSeq++
  if (!ringing) return
  const { gain, timer } = ringing
  ringing = null
  clearTimeout(timer)
  holdPlayback(400) // hand Silent mode back shortly after the ring fades
  try {
    const c = ensureCtx()
    if (c) {
      gain.gain.cancelScheduledValues(c.currentTime)
      gain.gain.setValueAtTime(gain.gain.value, c.currentTime)
      gain.gain.linearRampToValueAtTime(0.0001, c.currentTime + 0.15)
    }
    setTimeout(() => { try { gain.disconnect() } catch { /* already gone */ } }, 200)
  } catch { /* fine */ }
}

/**
 * Ring like a telephone for up to `ms` (REMINDER_RING_MS by default). A second
 * reminder while one rings restarts the ring. Returns the stop function.
 */
export function startRinging(ms = REMINDER_RING_MS): () => void {
  stopRinging()
  // A reminder is an alarm: it rings through iOS Silent mode.
  holdPlayback(ms + 600)
  const startedAt = Date.now()
  const seq = ++ringSeq
  withLiveCtx(c => {
    const left = ms - (Date.now() - startedAt)
    if (left <= 0 || seq !== ringSeq) return
    try {
      const master = c.createGain()
      master.gain.value = 1
      master.connect(c.destination)
      const loud = VOLUME_GAIN[getVolume()]
      const t0 = c.currentTime
      const rings = Math.max(1, Math.ceil(left / 1000 / RING_PERIOD_S))
      for (let i = 0; i < rings; i++) scheduleTones(c, RING_BURST, t0 + i * RING_PERIOD_S, loud, master)
      const timer = setTimeout(stopRinging, left)
      ringing = { gain: master, timer }
    } catch { /* audio unavailable — fine */ }
  })
  return stopRinging
}

/** How loud a recorded sound plays: the files are mastered near full scale. */
const FILE_VOLUME: Record<NotifyVolume, number> = { normal: 0.6, loud: 1 }

/**
 * Play a recorded sound. A missing or undecodable file (or blocked autoplay)
 * plays the default chime instead, so choosing one never mutes the app.
 */
function playFile(url: string, throughSilent = false): void {
  if (throughSilent) holdPlayback(4000)
  try {
    let audio = audioFiles.get(url)
    if (!audio) { audio = new Audio(url); audioFiles.set(url, audio) }
    audio.volume = FILE_VOLUME[getVolume()]
    audio.currentTime = 0
    void audio.play().catch(() => playPreset('chime', throughSilent))
  } catch { playPreset('chime', throughSilent) }
}

function throttled(key: string, ms: number): boolean {
  const now = Date.now()
  if (now - (lastPlayAt.get(key) ?? 0) < ms) return true
  lastPlayAt.set(key, now)
  return false
}

/** Play the selected notification sound. No-op when muted, throttled, or audio is still gesture-locked. */
export function playChime(opts?: { force?: boolean; sound?: SoundName }): void {
  if (!opts?.force && !isChimeEnabled()) return
  if (!opts?.force && throttled('message', 1500)) return
  const name = opts?.sound ?? getSoundName()
  // A forced play is the user tapping to hear it — let them hear it even in Silent mode.
  const throughSilent = !!opts?.force
  if (name === 'custom') playFile(CUSTOM_SOUND_URL, throughSilent)
  else if (isFileSound(name)) playFile(fileSoundUrl(name), throughSilent)
  else playPreset(name, throughSilent)
}

/**
 * Play the tone for one kind of alert: an ordinary message plays the chosen
 * chime; a mention, an urgent message and an alert each have their own louder
 * tone; a reminder rings until stopped. Muted stays silent for everything but
 * a reminder and an urgent message, which were asked for by name.
 */
export function playAlert(kind: AlertKind, opts?: { force?: boolean }): void {
  if (kind === 'message') { playChime(opts); return }
  const mustSound = kind === 'reminder' || kind === 'urgent'
  if (!opts?.force && !mustSound && !isChimeEnabled()) return
  if (!opts?.force && throttled(kind, kind === 'reminder' ? 5000 : 1500)) return
  if (kind === 'reminder') { startRinging(); return }
  playKindPreset(kind, !!opts?.force || kind === 'urgent')
}
