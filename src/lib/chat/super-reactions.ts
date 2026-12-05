/**
 * Super reactions: a rare, special way to react to one outstanding message.
 *
 * Shared rules for the browser and the server. Each person can give a message
 * at most ONE super reaction (giving another kind replaces theirs; giving the
 * same kind again takes it back), and never to their own message.
 *
 * Storage: the source of truth is a row in message_reactions whose value is
 * `super:<kind>` (so two people reacting at once can never overwrite each
 * other). After every change the server re-reads those rows and mirrors the
 * list into messages.metadata.superReactions, the way poll votes are mirrored,
 * so every open chat hears about it through the realtime UPDATE it already
 * listens to. The ordinary reaction chips skip `super:` values.
 *
 * Which theme a message wears: the kind given most often; on a tie, the one
 * given most recently. The badge lists every kind and who gave it.
 */

export const SUPER_REACTION_PREFIX = 'super:'

export const SUPER_KINDS = ['celebrate', 'applause', 'fire', 'love', 'legend', 'rocket'] as const
export type SuperKind = (typeof SUPER_KINDS)[number]

/** How the one-time burst moves. Each is drawn by the same particle keyframe. */
export type SuperMotion = 'confetti' | 'pop' | 'rise' | 'float' | 'sparkle' | 'launch'

export interface SuperTheme {
  kind: SuperKind
  emoji: string
  label: string
  /** One line in the picker: when to use it. */
  blurb: string
  motion: SuperMotion
  /** Glyphs that fly in the burst. Confetti also adds plain coloured pieces. */
  glyphs: string[]
}

export const SUPER_THEMES: Record<SuperKind, SuperTheme> = {
  celebrate: { kind: 'celebrate', emoji: '🎉', label: 'Celebrate', blurb: 'Big news, a win to party over', motion: 'confetti', glyphs: ['🎉', '🎊'] },
  applause: { kind: 'applause', emoji: '👏', label: 'Applause', blurb: 'Brilliant work, well done', motion: 'pop', glyphs: ['👏', '👏', '🙌'] },
  fire: { kind: 'fire', emoji: '🔥', label: 'On fire', blurb: 'Outstanding numbers or results', motion: 'rise', glyphs: ['🔥', '🔥', '✨'] },
  love: { kind: 'love', emoji: '❤️', label: 'Love it', blurb: 'Heartfelt, beautiful, touching', motion: 'float', glyphs: ['❤️', '💖', '💕'] },
  legend: { kind: 'legend', emoji: '🏆', label: 'Legend', blurb: 'A personal best, a true champion', motion: 'sparkle', glyphs: ['✨', '⭐', '🌟'] },
  rocket: { kind: 'rocket', emoji: '🚀', label: 'Next level', blurb: 'Raising the bar, taking us higher', motion: 'launch', glyphs: ['✨', '⭐'] },
}

export function isSuperKind(value: unknown): value is SuperKind {
  return typeof value === 'string' && (SUPER_KINDS as readonly string[]).includes(value)
}

/** The message_reactions value for a kind. */
export function superReactionKey(kind: SuperKind): string {
  return `${SUPER_REACTION_PREFIX}${kind}`
}

/** True for any `super:` value, valid kind or not: such values never show as ordinary chips. */
export function isSuperKey(value: string): boolean {
  return value.startsWith(SUPER_REACTION_PREFIX)
}

/** The kind inside a reaction value, or null for an ordinary emoji or sticker. */
export function superKindOf(value: string): SuperKind | null {
  if (!isSuperKey(value)) return null
  const kind = value.slice(SUPER_REACTION_PREFIX.length)
  return isSuperKind(kind) ? kind : null
}

/** One super reaction on a message. `cqid` is kept so it can be shown with no lookup. */
export interface SuperReaction {
  kind: SuperKind
  by: string
  cqid: string | null
  at: string
}

/** The list in message metadata, oldest first; anything malformed is dropped. */
export function readSuperReactions(metadata: Record<string, unknown> | null | undefined): SuperReaction[] {
  const raw = (metadata as { superReactions?: unknown } | null | undefined)?.superReactions
  if (!Array.isArray(raw)) return []
  const out: SuperReaction[] = []
  for (const r of raw) {
    if (!r || typeof r !== 'object') continue
    const { kind, by, cqid, at } = r as Record<string, unknown>
    if (!isSuperKind(kind) || typeof by !== 'string' || !by || typeof at !== 'string') continue
    out.push({ kind, by, cqid: typeof cqid === 'string' ? cqid : null, at })
  }
  return out
}

/**
 * The list to store, from the message_reactions rows: super values only, one
 * per person (their latest), oldest first.
 */
export function buildSuperReactions(
  rows: { emoji: string; employee_id: string; created_at: string }[],
  cqidOf: Map<string, string | null>,
): SuperReaction[] {
  const latest = new Map<string, SuperReaction>()
  for (const row of rows) {
    const kind = superKindOf(row.emoji)
    if (!kind) continue
    const prev = latest.get(row.employee_id)
    if (prev && Date.parse(prev.at) > Date.parse(row.created_at)) continue
    latest.set(row.employee_id, { kind, by: row.employee_id, cqid: cqidOf.get(row.employee_id) ?? null, at: row.created_at })
  }
  return [...latest.values()].sort((a, b) => Date.parse(a.at) - Date.parse(b.at))
}

/** My super reaction on a message, if I gave one. */
export function mySuperKind(list: SuperReaction[], me: string): SuperKind | null {
  return list.find(r => r.by === me)?.kind ?? null
}

/**
 * The list after I tap a kind, for the optimistic update: the same kind again
 * takes mine back; another kind replaces mine.
 */
export function applySuperToggle(list: SuperReaction[], me: { employeeId: string; cqid: string | null }, kind: SuperKind, at: string): SuperReaction[] {
  const had = mySuperKind(list, me.employeeId)
  const rest = list.filter(r => r.by !== me.employeeId)
  return had === kind ? rest : [...rest, { kind, by: me.employeeId, cqid: me.cqid, at }]
}

export interface SuperGroup {
  kind: SuperKind
  people: SuperReaction[]
  /** When the latest of this kind was given (ms). */
  lastAt: number
}

export interface SuperSummary {
  /** The theme the message wears. */
  theme: SuperKind
  /** Every kind given, the leading one first. */
  groups: SuperGroup[]
  total: number
}

/** The theme rule and the badge's groups. Null when nothing was given. */
export function summarizeSuper(list: SuperReaction[]): SuperSummary | null {
  if (!list.length) return null
  const byKind = new Map<SuperKind, SuperGroup>()
  for (const r of list) {
    const g = byKind.get(r.kind) ?? { kind: r.kind, people: [], lastAt: 0 }
    g.people.push(r)
    g.lastAt = Math.max(g.lastAt, Date.parse(r.at) || 0)
    byKind.set(r.kind, g)
  }
  const groups = [...byKind.values()].sort((a, b) =>
    b.people.length - a.people.length || b.lastAt - a.lastAt || SUPER_KINDS.indexOf(a.kind) - SUPER_KINDS.indexOf(b.kind))
  return { theme: groups[0].kind, groups, total: list.length }
}

// ── "Seen" — the burst plays once per person ─────────────────────────────────

/** One entry in this device's seen list. Not the time: a giver's optimistic copy and the server's must match. */
export function superSeenKey(messageId: string, r: Pick<SuperReaction, 'kind' | 'by'>): string {
  return `${messageId}:${r.kind}:${r.by}`
}

/** The reactions on a message this device has not shown a burst for yet. */
export function unseenSuper(messageId: string, list: SuperReaction[], seen: ReadonlySet<string>): SuperReaction[] {
  return list.filter(r => !seen.has(superSeenKey(messageId, r)))
}

/** Add keys to the stored list, newest last, keeping at most `cap`. */
export function rememberSeen(prev: readonly string[], keys: readonly string[], cap = 400): string[] {
  const add = keys.filter(k => !prev.includes(k))
  if (!add.length) return [...prev]
  return [...prev, ...add].slice(-cap)
}

/** The burst to play for a set of unseen reactions: the latest one's kind. */
export function burstKindFor(unseen: SuperReaction[]): SuperKind | null {
  if (!unseen.length) return null
  return unseen.reduce((a, b) => (Date.parse(b.at) >= Date.parse(a.at) ? b : a)).kind
}

// ── The burst's pieces ────────────────────────────────────────────────────────

export interface BurstParticle {
  /** An emoji, or null for a plain coloured confetti piece. */
  glyph: string | null
  color: string | null
  /** Start point, % of the bubble. */
  x: number
  y: number
  /** Where it is at the middle of the flight and at the end, px from the start. */
  mx: number
  my: number
  dx: number
  dy: number
  /** Turn at the end, degrees. */
  rot: number
  /** Peak size multiplier. */
  scale: number
  /** px: font size for a glyph, width for a confetti piece. */
  size: number
  delay: number
  duration: number
}

const CONFETTI_COLORS = ['#f472b6', '#facc15', '#a78bfa', '#34d399', '#60a5fa', '#fb923c']

/** A small, seeded random source: the same message draws the same burst everywhere. */
function seeded(seed: string): () => number {
  let h = 2166136261
  for (let i = 0; i < seed.length; i++) { h ^= seed.charCodeAt(i); h = Math.imul(h, 16777619) }
  let a = h >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/**
 * The pieces of one burst. Every piece moves by transform and fades by
 * opacity only, and the whole burst is over in well under two seconds.
 */
export function burstParticles(kind: SuperKind, seed: string, count = 14): BurstParticle[] {
  const theme = SUPER_THEMES[kind]
  const rand = seeded(`${seed}:${kind}`)
  const between = (lo: number, hi: number) => lo + (hi - lo) * rand()
  const pick = <T,>(xs: readonly T[]) => xs[Math.floor(rand() * xs.length) % xs.length]
  const n = Math.max(1, Math.min(24, Math.round(count)))
  const out: BurstParticle[] = []
  for (let i = 0; i < n; i++) {
    const base = { glyph: pick(theme.glyphs) as string | null, color: null as string | null, delay: Math.round(between(0, 220)), duration: Math.round(between(1000, 1350)), rot: 0, scale: 1, size: 18 }
    switch (theme.motion) {
      case 'confetti': {
        // Thrown up and out from the middle, then falling with a spin.
        const plain = i % 4 !== 0
        const side = between(-1, 1)
        out.push({ ...base, glyph: plain ? null : base.glyph, color: plain ? pick(CONFETTI_COLORS) : null,
          x: between(35, 65), y: between(30, 60), mx: side * between(40, 90), my: -between(40, 80),
          dx: side * between(70, 140), dy: between(30, 90), rot: between(-540, 540), size: plain ? Math.round(between(6, 9)) : 20 })
        break
      }
      case 'pop': {
        // Hands burst out around the bubble's edge and settle a little further out.
        const a = (i / n) * Math.PI * 2 + between(-0.3, 0.3)
        const r = between(30, 55)
        out.push({ ...base, x: 50 + Math.cos(a) * 42, y: 50 + Math.sin(a) * 40, mx: Math.cos(a) * r * 0.6, my: Math.sin(a) * r * 0.6,
          dx: Math.cos(a) * r, dy: Math.sin(a) * r - 12, rot: between(-25, 25), scale: between(1.1, 1.4), size: 20 })
        break
      }
      case 'rise': {
        // Flames climb from the bottom edge, swaying.
        const sway = between(-14, 14)
        out.push({ ...base, x: between(8, 92), y: between(80, 100), mx: sway, my: -between(35, 60), dx: -sway * 0.6, dy: -between(80, 130),
          rot: between(-15, 15), scale: between(0.9, 1.3), size: Math.round(between(16, 24)) })
        break
      }
      case 'float': {
        // Hearts drift up, out of the bubble, side to side.
        const sway = between(18, 32) * (rand() < 0.5 ? -1 : 1)
        out.push({ ...base, x: between(10, 90), y: between(55, 95), mx: sway, my: -between(40, 60), dx: -sway * 0.5, dy: -between(90, 140),
          rot: between(-20, 20), scale: between(0.9, 1.25), size: Math.round(between(15, 22)), duration: Math.round(between(1150, 1400)) })
        break
      }
      case 'sparkle': {
        // One trophy rises in the middle; sparkles burst out around it.
        if (i === 0) {
          out.push({ ...base, glyph: '🏆', x: 50, y: 55, mx: 0, my: -28, dx: 0, dy: -44, rot: 0, scale: 1.6, size: 30, delay: 0, duration: 1350 })
          break
        }
        const a = between(0, Math.PI * 2)
        const r = between(45, 95)
        out.push({ ...base, x: between(35, 65), y: between(35, 65), mx: Math.cos(a) * r * 0.55, my: Math.sin(a) * r * 0.55,
          dx: Math.cos(a) * r, dy: Math.sin(a) * r, rot: between(-90, 90), scale: between(0.8, 1.3), size: Math.round(between(12, 18)) })
        break
      }
      case 'launch': {
        // A rocket crosses from the lower left to the upper right; stars trail behind it.
        if (i === 0) {
          out.push({ ...base, glyph: '🚀', x: 12, y: 88, mx: 70, my: -50, dx: 170, dy: -120, rot: 0, scale: 1.3, size: 26, delay: 0, duration: 1100 })
          break
        }
        const along = between(0.1, 0.9)
        out.push({ ...base, x: 12 + along * 60, y: 88 - along * 55, mx: between(-10, 10), my: between(-10, 10), dx: between(-28, 28), dy: between(-22, 34),
          rot: between(-120, 120), scale: between(0.7, 1.2), size: Math.round(between(11, 16)), delay: Math.round(80 + along * 380) })
        break
      }
    }
  }
  return out
}
