/**
 * How the chat list column looks. Kept on this device (localStorage).
 *
 * Two families:
 *  - Glass looks ("Cirqle Liquid UI"): the list floats as a translucent glass
 *    panel over soft atmospheric colour, and on the chat page the app rail
 *    picks up the same atmosphere. Plain is the default. Every glass
 *    look is drawn by CSS from tokens (src/app/chat-glass.css) — the code only
 *    sets data-glass="<mode>" on the column. In dark mode the light glass
 *    looks become Smoked Glass, so a bright panel never sits beside a dark chat.
 *  - Classic looks: 'match' follows the app theme; 'lavender' and 'indigo' are
 *    the older fixed tints.
 *
 * This is a web approximation of optical glass (gradients, rims and inner
 * reflections), not Apple's native Liquid Glass.
 */
import { useCallback, useSyncExternalStore } from 'react'

export type GlassMode = 'liquid' | 'aurora' | 'crystal' | 'dream' | 'smoked' | 'iridescent'
export type ClassicLook = 'match' | 'indigo' | 'lavender'
export type ListLook = ClassicLook | `glass-${GlassMode}`

export interface GlassModeMeta {
  id: GlassMode
  label: string
  hint: string
  /** Ambient colours (primary, secondary, tertiary) and the accent — for the picker's preview cards. */
  ambient: [string, string, string]
  accent: string
  dark?: boolean
}

export const GLASS_MODES: GlassModeMeta[] = [
  { id: 'liquid', label: 'Liquid Glass', hint: 'Lavender, ice blue and pink', ambient: ['#C7BEFF', '#BDEAF8', '#F9C7EC'], accent: '#7254E9' },
  { id: 'aurora', label: 'Aurora Frost', hint: 'Mint, violet and pink frost', ambient: ['#A8E9DE', '#BDB7FF', '#FFD4F2'], accent: '#7654D9' },
  { id: 'crystal', label: 'Crystal Glass', hint: 'Clean, cool and crisp', ambient: ['#D4E3FA', '#D5CEFF', '#FFFFFF'], accent: '#6364DD' },
  { id: 'dream', label: 'Dream Blur', hint: 'Creamy pink and lavender', ambient: ['#FFC4DD', '#C0ACFA', '#B8DCFF'], accent: '#9253D2' },
  { id: 'smoked', label: 'Smoked Glass', hint: 'Dark violet glass', ambient: ['#30224F', '#18283F', '#7556A9'], accent: '#BBA0FF', dark: true },
  { id: 'iridescent', label: 'Iridescent Glass', hint: 'Pearly rainbow sheen', ambient: ['#AEE8FF', '#E9C2FA', '#E9F8BB'], accent: '#7060E5' },
]

export const CLASSIC_LOOKS: { id: ClassicLook; label: string; hint: string }[] = [
  { id: 'match', label: 'Plain', hint: 'Light or dark with the app' },
  { id: 'lavender', label: 'Lavender', hint: 'Soft light violet' },
  { id: 'indigo', label: 'Indigo night', hint: 'Deep purple-blue' },
]

/** Every look with its label, for menus. */
export const LIST_LOOKS: { id: ListLook; label: string; hint: string }[] = [
  ...GLASS_MODES.map(m => ({ id: `glass-${m.id}` as ListLook, label: m.label, hint: m.hint })),
  ...CLASSIC_LOOKS,
]

// Plain white (or dark, with the app) is the standard; the glass looks are a choice in Chat list style.
export const DEFAULT_LIST_LOOK: ListLook = 'match'
// v2: everyone starts on Plain once, even if a glass look was the old default.
export const LIST_LOOK_KEY = 'chat-list-look-v2'

const ALL = new Set<string>(LIST_LOOKS.map(l => l.id))

export function parseListLook(raw: string | null | undefined): ListLook {
  return raw && ALL.has(raw) ? (raw as ListLook) : DEFAULT_LIST_LOOK
}

/** The glass mode of a look, or null for a classic look. */
export function glassModeOf(look: ListLook): GlassMode | null {
  return look.startsWith('glass-') ? (look.slice(6) as GlassMode) : null
}

export function loadListLook(): ListLook {
  if (typeof window === 'undefined') return DEFAULT_LIST_LOOK
  try { return parseListLook(localStorage.getItem(LIST_LOOK_KEY)) } catch { return DEFAULT_LIST_LOOK }
}

export function saveListLook(look: ListLook) {
  try { localStorage.setItem(LIST_LOOK_KEY, look) } catch { /* private mode */ }
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(LOOK_EVENT))
}

/** Fired on window when the look or the glass settings change on this tab. */
const LOOK_EVENT = 'cirqle:chat-list-look'
function subscribe(onChange: () => void) {
  window.addEventListener(LOOK_EVENT, onChange)
  window.addEventListener('storage', onChange) // another tab changed it
  return () => {
    window.removeEventListener(LOOK_EVENT, onChange)
    window.removeEventListener('storage', onChange)
  }
}

/**
 * The chat list look, read from this device. The server (and the first
 * hydration pass) render the default; the saved look follows straight after —
 * reading localStorage in a useState initialiser instead would leave the
 * server's attributes in place, as React does not patch them on hydration.
 */
export function useListLook(): [ListLook, (look: ListLook) => void] {
  const look = useSyncExternalStore(subscribe, loadListLook, () => DEFAULT_LIST_LOOK)
  return [look, useCallback((next: ListLook) => saveListLook(next), [])]
}

/** Fine-tuning for the glass looks. */
export interface GlassPrefs {
  /** How much white is in the glass panel, 10–90 (%). */
  opacity: number
  /** Reduced transparency: an almost solid panel and no see-through surfaces. */
  solid: boolean
}

export const GLASS_OPACITY_MIN = 10
export const GLASS_OPACITY_MAX = 90
export const GLASS_OPACITY_STEP = 2
export const DEFAULT_GLASS_PREFS: GlassPrefs = { opacity: 42, solid: false }
export const GLASS_PREFS_KEY = 'chat-glass-prefs'

export function parseGlassPrefs(raw: string | null | undefined): GlassPrefs {
  try {
    const v = raw ? JSON.parse(raw) : null
    const n = Number(v?.opacity)
    const opacity = Number.isFinite(n)
      ? Math.min(GLASS_OPACITY_MAX, Math.max(GLASS_OPACITY_MIN, Math.round(n / GLASS_OPACITY_STEP) * GLASS_OPACITY_STEP))
      : DEFAULT_GLASS_PREFS.opacity
    return { opacity, solid: v?.solid === true }
  } catch {
    return DEFAULT_GLASS_PREFS
  }
}

export function loadGlassPrefs(): GlassPrefs {
  if (typeof window === 'undefined') return DEFAULT_GLASS_PREFS
  try { return parseGlassPrefs(localStorage.getItem(GLASS_PREFS_KEY)) } catch { return DEFAULT_GLASS_PREFS }
}

export function saveGlassPrefs(prefs: GlassPrefs) {
  try { localStorage.setItem(GLASS_PREFS_KEY, JSON.stringify(prefs)) } catch { /* private mode */ }
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(LOOK_EVENT))
}

/** The same object for the same stored text, so useSyncExternalStore sees no change between renders. */
let prefsCache: { raw: string | null; prefs: GlassPrefs } = { raw: null, prefs: DEFAULT_GLASS_PREFS }
function glassPrefsSnapshot(): GlassPrefs {
  let raw: string | null = null
  try { raw = localStorage.getItem(GLASS_PREFS_KEY) } catch { /* private mode */ }
  if (raw !== prefsCache.raw) prefsCache = { raw, prefs: parseGlassPrefs(raw) }
  return prefsCache.prefs
}

/** The glass fine-tuning, read from this device (default on the server and first paint). */
export function useGlassPrefs(): [GlassPrefs, (prefs: GlassPrefs) => void] {
  const prefs = useSyncExternalStore(subscribe, glassPrefsSnapshot, () => DEFAULT_GLASS_PREFS)
  return [prefs, useCallback((next: GlassPrefs) => saveGlassPrefs(next), [])]
}
