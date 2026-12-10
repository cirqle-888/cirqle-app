/**
 * Client logins — what the card and its actions agree on. No secrets and no
 * database access here, so the browser may import it.
 */

export const LOGIN_PLATFORMS = [
  ['instagram', 'Instagram'], ['facebook', 'Facebook'], ['meta_business', 'Meta Business'],
  ['google_account', 'Google account'], ['google_business', 'Google Business'], ['youtube', 'YouTube'],
  ['tiktok', 'TikTok'], ['linkedin', 'LinkedIn'], ['x', 'X'], ['snapchat', 'Snapchat'],
  ['whatsapp_business', 'WhatsApp Business'], ['website_admin', 'Website admin'], ['hosting', 'Hosting'],
  ['domain', 'Domain'], ['email', 'Email'], ['github', 'GitHub'], ['vercel', 'Vercel'], ['other', 'Other'],
] as const

export type LoginPlatform = typeof LOGIN_PLATFORMS[number][0]
export const PLATFORM_KEYS = LOGIN_PLATFORMS.map(p => p[0]) as [LoginPlatform, ...LoginPlatform[]]
export const platformLabel = (key: string) => LOGIN_PLATFORMS.find(p => p[0] === key)?.[1] ?? 'Other'

export type LoginOwner = 'client' | 'cirqle'
export const OWNER_LABEL: Record<LoginOwner, string> = { client: "Client's account", cirqle: "Cirqle's account" }

export const LABEL_MAX = 120
export const USERNAME_MAX = 200
export const TWOFA_MAX = 200
export const URL_MAX = 500
export const PASSWORD_MAX = 500
export const NOTES_MAX = 4000

/** How long a revealed password stays on screen, and how long a copied one stays on the clipboard. */
export const REVEAL_SECONDS = 20
export const CLIPBOARD_SECONDS = 30
/** Reveals and copies one person may make in a window. */
export const REVEAL_LIMIT = 30
export const REVEAL_WINDOW_MINUTES = 10
/** A deleted login can be brought back for this long. */
export const RESTORE_DAYS = 30

/** What the card shows for one login. Never the password or the notes. */
export interface LoginView {
  id: string
  platform: LoginPlatform
  label: string | null
  loginUrl: string | null
  username: string
  twofaNote: string | null
  ownedBy: LoginOwner
  hasPassword: boolean
  hasNotes: boolean
  passwordUpdatedAt: string | null
  deletedAt: string | null
}

/** What the Add / Edit form sends. `password` and `notes` are write-only: empty means "leave as it is". */
export interface LoginInput {
  platform: string
  label: string
  loginUrl: string
  username: string
  password: string
  twofaNote: string
  notes: string
  ownedBy: string
}

export type LoginEventAction =
  | 'created' | 'updated' | 'password_revealed' | 'password_copied' | 'notes_revealed' | 'deleted' | 'restored'

export const EVENT_LABEL: Record<LoginEventAction, string> = {
  created: 'added', updated: 'edited', password_revealed: 'revealed the password of', password_copied: 'copied the password of',
  notes_revealed: 'opened the secret notes of', deleted: 'deleted', restored: 'restored',
}

export interface LoginEventView { id: string; action: LoginEventAction; at: string; who: string; what: string }

export const isHttpUrl = (value: string) => {
  try { const u = new URL(value); return u.protocol === 'http:' || u.protocol === 'https:' } catch { return false }
}

/** A 2FA note says where the code comes from. Anything that looks like a code or a setup key is refused. */
export const looksLikeCode = (value: string) =>
  /\d{6,}/.test(value.replace(/[\s-]/g, '')) || /otpauth:|secret\s*[:=]/i.test(value) || /\b[A-Z2-7]{16,}\b/.test(value)

/** A whole number below `n`, every one equally likely (rejection sampling). */
function randomBelow(n: number): number {
  const limit = 256 - (256 % n)
  const one = new Uint8Array(1)
  do { crypto.getRandomValues(one) } while (one[0] >= limit)
  return one[0] % n
}

/** A strong password from the system's random source: at least one of each kind of character. */
export function generatePassword(length = 20): string {
  const sets = ['abcdefghijkmnopqrstuvwxyz', 'ABCDEFGHJKLMNPQRSTUVWXYZ', '23456789', '!@#$%^&*-_=+']
  const all = sets.join('')
  const out = sets.map(chars => chars[randomBelow(chars.length)])
  while (out.length < length) out.push(all[randomBelow(all.length)])
  for (let i = out.length - 1; i > 0; i--) {
    const j = randomBelow(i + 1)
    ;[out[i], out[j]] = [out[j], out[i]]
  }
  return out.join('')
}
