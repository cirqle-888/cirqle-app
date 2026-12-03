/**
 * One fixed colour per person in chat.
 *
 * A group chat is read faster when each person keeps the same colour — on
 * their bubble, their name and their picture — in every chat and on every
 * device. The colour comes from the CQID number, so CQID004 and CQID005 never
 * share one, and a team smaller than the palette has no repeats at all.
 *
 * Violet is left out: it is the colour of my own messages.
 *
 * The class names are written out in full so Tailwind keeps them.
 */

export interface PersonTone {
  key: string
  /** Bubble background. */
  bubble: string
  /** The sender's name above the bubble. */
  name: string
  /** The round picture when the person has not chosen one. */
  avatar: string
}

export const PERSON_TONES: readonly PersonTone[] = [
  { key: 'blue',    bubble: 'bg-blue-500/15',    name: 'text-blue-700 dark:text-blue-300',       avatar: 'bg-blue-600' },
  { key: 'emerald', bubble: 'bg-emerald-500/15', name: 'text-emerald-700 dark:text-emerald-300', avatar: 'bg-emerald-600' },
  { key: 'amber',   bubble: 'bg-amber-500/20',   name: 'text-amber-700 dark:text-amber-300',     avatar: 'bg-amber-600' },
  { key: 'rose',    bubble: 'bg-rose-500/15',    name: 'text-rose-700 dark:text-rose-300',       avatar: 'bg-rose-600' },
  { key: 'cyan',    bubble: 'bg-cyan-500/15',    name: 'text-cyan-700 dark:text-cyan-300',       avatar: 'bg-cyan-600' },
  { key: 'fuchsia', bubble: 'bg-fuchsia-500/15', name: 'text-fuchsia-700 dark:text-fuchsia-300', avatar: 'bg-fuchsia-600' },
  { key: 'lime',    bubble: 'bg-lime-500/20',    name: 'text-lime-700 dark:text-lime-300',       avatar: 'bg-lime-600' },
  { key: 'orange',  bubble: 'bg-orange-500/15',  name: 'text-orange-700 dark:text-orange-300',   avatar: 'bg-orange-600' },
]

/** Which palette slot a person gets. The CQID number decides; without one, the id does. */
export function personToneIndex(cqid?: string | null, fallbackId?: string | null): number {
  const digits = (cqid ?? '').replace(/\D/g, '')
  if (digits) return Number(digits.slice(-6)) % PERSON_TONES.length
  const key = cqid || fallbackId || ''
  let hash = 0
  for (let i = 0; i < key.length; i++) hash = (hash * 31 + key.charCodeAt(i)) >>> 0
  return hash % PERSON_TONES.length
}

export function personTone(cqid?: string | null, fallbackId?: string | null): PersonTone {
  return PERSON_TONES[personToneIndex(cqid, fallbackId)]
}

/** What the round picture says when there is no picture: the last two digits of the CQID. */
export function personBadge(cqid?: string | null): string {
  const digits = (cqid ?? '').replace(/\D/g, '')
  if (digits) return digits.slice(-2).padStart(2, '0')
  return (cqid ?? '').trim().slice(0, 2).toUpperCase() || '?'
}

/**
 * The picture a person may show in chat. Only the built-in illustrations:
 * people are known by CQID here, and a photograph would say who they are.
 */
export function chatAvatar(value: unknown): string | null {
  return typeof value === 'string' && /^preset:\d+$/.test(value) ? value : null
}
