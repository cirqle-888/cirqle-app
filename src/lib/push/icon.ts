/**
 * The picture a chat notification carries: the sender's own picture (or the
 * room's tile) with the Cirqle mark in the corner, instead of the plain app
 * icon on every alert.
 *
 * A phone or browser draws a notification with no sign-in, so the picture has
 * to be reachable without one. The address therefore carries everything needed
 * to draw it — which picture, which two characters, which colour — and a
 * signature, so the route draws only what this server asked for and cannot be
 * used to fetch or draw anything else. Nothing in it is a name: a person's
 * tile shows the end of their CQID, as their avatar does everywhere in the app.
 */

import 'server-only'
import { createHmac, timingSafeEqual } from 'crypto'
import { shownAvatar } from '@/lib/avatars/rules'

/** What the route draws. Kept to short keys: the address travels inside a 4 KB push. */
export interface PushIconSpec {
  /** `preset:N`, an uploaded photo's address, or null for a lettered tile. */
  a: string | null
  /** The one or two characters on a lettered tile. */
  l: string
  /** Which of the eight tile colours. */
  c: number
}

export const PUSH_ICON_COLORS = 8
const SIG_BYTES = 16
const MAX_TOKEN = 700

function secret(): string | null {
  return process.env.PUSH_ICON_SECRET || process.env.SUPABASE_SERVICE_ROLE_KEY || null
}

function sign(body: string, key: string): Buffer {
  // The prefix keeps this signature from ever being valid for another purpose
  // that signs with the same key.
  return createHmac('sha256', key).update(`push-icon:${body}`).digest().subarray(0, SIG_BYTES)
}

/** The signed token for a picture, or null when the server has no key to sign with. */
export function signPushIcon(spec: PushIconSpec): string | null {
  const key = secret()
  if (!key) return null
  const body = Buffer.from(JSON.stringify({ a: spec.a, l: spec.l, c: spec.c })).toString('base64url')
  return `${body}.${sign(body, key).toString('base64url')}`
}

/** What a token asks for, or null when it was not signed here or is malformed. */
export function readPushIcon(token: string | null | undefined): PushIconSpec | null {
  const key = secret()
  if (!key || !token || token.length > MAX_TOKEN) return null
  const dot = token.lastIndexOf('.')
  if (dot <= 0) return null
  const body = token.slice(0, dot)
  const given = Buffer.from(token.slice(dot + 1), 'base64url')
  const expected = sign(body, key)
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null
  try {
    const raw = JSON.parse(Buffer.from(body, 'base64url').toString('utf-8')) as Record<string, unknown>
    const a = typeof raw.a === 'string' ? raw.a : null
    const l = typeof raw.l === 'string' ? Array.from(raw.l).slice(0, 2).join('') : ''
    const c = typeof raw.c === 'number' && Number.isInteger(raw.c) ? ((raw.c % PUSH_ICON_COLORS) + PUSH_ICON_COLORS) % PUSH_ICON_COLORS : 0
    return { a, l: l || '?', c }
  } catch {
    return null
  }
}

/**
 * Where the picture is served, as a path on this app. It ends in `.png` on
 * purpose: the sign-in proxy leaves image addresses alone, and whatever draws
 * the notification has no session to show it.
 */
export function pushIconPath(spec: PushIconSpec): string | null {
  const token = signPushIcon(spec)
  return token ? `/api/push-icon/${token}.png` : null
}

/** A person's tile: their picture, else the end of their CQID on their colour (as EmployeeAvatar draws it). */
export function personIconSpec(cqid: string | null | undefined, avatar: unknown): PushIconSpec {
  const digits = (cqid ?? '').replace(/\D/g, '')
  const num = parseInt(digits, 10)
  return {
    a: shownAvatar(avatar, process.env.NEXT_PUBLIC_SUPABASE_URL),
    l: digits ? digits.slice(-2).padStart(2, '0') : '?',
    c: Number.isNaN(num) ? 0 : num % PUSH_ICON_COLORS,
  }
}

/**
 * A room's tile. Rooms have no picture of their own, so a channel shows "#"
 * and any other room the first character of its name, on a colour that stays
 * the same for that room.
 */
export function roomIconSpec(conversationId: string, type: string | null | undefined, name: string | null | undefined): PushIconSpec {
  const first = Array.from((name ?? '').trim())[0]
  let sum = 0
  for (const ch of conversationId) sum = (sum + ch.charCodeAt(0)) % 9973
  return {
    a: null,
    l: type === 'channel' || !first ? '#' : first.toUpperCase(),
    c: sum % PUSH_ICON_COLORS,
  }
}
