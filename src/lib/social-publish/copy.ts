/**
 * Caption text rules shared by the sheet, the server and the dispatcher.
 *
 * Hashtags live in ONE place (the hashtag line) and are appended once at
 * publish. Any hashtag already written in the caption is not repeated, and
 * duplicates are removed case-insensitively after Unicode normalisation, so a
 * Malayalam or Arabic tag typed two ways still counts once.
 */

import type { Platform } from './capabilities'

export const IG_CAPTION_LIMIT = 2200
export const IG_HASHTAG_LIMIT = 30
export const FB_CAPTION_LIMIT = 63206

const TAG = /#[\p{L}\p{M}\p{N}_]+/gu

/** Characters as a person sees them (Malayalam conjuncts and emoji count once). */
export function graphemeLength(text: string): number {
  if (!text) return 0
  const Seg = (Intl as unknown as { Segmenter?: new (l?: string, o?: { granularity: string }) => { segment(s: string): Iterable<unknown> } }).Segmenter
  if (!Seg) return [...text].length
  let n = 0
  for (const _ of new Seg(undefined, { granularity: 'grapheme' }).segment(text)) n++  // eslint-disable-line @typescript-eslint/no-unused-vars
  return n
}

/** Characters as Meta counts them (Unicode code points): the limit is enforced on this. */
export function codePointLength(text: string): number {
  return [...(text ?? '')].length
}

function tagKey(tag: string): string {
  return tag.normalize('NFC').toLocaleLowerCase()
}

export function extractHashtags(text: string | null | undefined): string[] {
  return ((text ?? '').normalize('NFC').match(TAG) ?? [])
}

/** One clean hashtag line: each tag once, in the order written, # added where missing. */
export function normalizeHashtags(line: string | null | undefined): string {
  const words = (line ?? '').normalize('NFC').split(/[\s,]+/).map(w => w.trim()).filter(Boolean)
  const seen = new Set<string>()
  const out: string[] = []
  for (const w of words) {
    const tag = w.startsWith('#') ? w : `#${w}`
    if (!/^#[\p{L}\p{M}\p{N}_]+$/u.test(tag)) continue
    const k = tagKey(tag)
    if (seen.has(k)) continue
    seen.add(k)
    out.push(tag)
  }
  return out.join(' ')
}

/** The exact text Meta receives: caption, then the hashtags not already in it. */
export function composeCaption(caption: string | null | undefined, hashtags: string | null | undefined): string {
  const body = (caption ?? '').normalize('NFC').trim()
  const inBody = new Set(extractHashtags(body).map(tagKey))
  const extra = normalizeHashtags(hashtags).split(' ').filter(t => t && !inBody.has(tagKey(t)))
  return [body, extra.join(' ')].filter(Boolean).join('\n\n')
}

/**
 * The text of a post made on the Social calendar (not from chat): the caption,
 * a blank line, and the hashtag field exactly as it was typed. That is what
 * the calendar's own form checks and what its publisher has always sent
 * (lib/integrations/meta/publish). The field is free text there, so the
 * tidying of composeCaption, which keeps clean tags only, would drop whatever
 * else a person wrote in it without saying so.
 */
export function plainCaption(caption: string | null | undefined, hashtags: string | null | undefined): string {
  return [caption ?? '', hashtags ?? ''].map(s => s.trim()).filter(Boolean).join('\n\n')
}

const PLACEHOLDER = /(\[[^\]\n]{1,40}\]|\{\{[^}]*\}\}|\bTODO\b|\bTBD\b|\bconfidence\b|\binternal note\b|lorem ipsum)/i

export interface CopyCheck { errors: string[]; warnings: string[]; length: number; hashtags: number }

/** Checks the composed text for one platform. Runs after every edit. */
export function checkCopy(platform: Platform, caption: string | null | undefined, hashtags: string | null | undefined, opts?: { captionPublished?: boolean }): CopyCheck {
  const text = composeCaption(caption, hashtags)
  const errors: string[] = []
  const warnings: string[] = []
  const length = codePointLength(text)
  const tags = extractHashtags(text)
  const dupes = tags.length - new Set(tags.map(tagKey)).size
  if (platform === 'instagram') {
    if (length > IG_CAPTION_LIMIT) errors.push(`Instagram allows ${IG_CAPTION_LIMIT} characters. This is ${length}.`)
    if (tags.length > IG_HASHTAG_LIMIT) errors.push(`Instagram allows ${IG_HASHTAG_LIMIT} hashtags. This has ${tags.length}.`)
  } else if (length > FB_CAPTION_LIMIT) {
    errors.push(`Facebook allows ${FB_CAPTION_LIMIT} characters.`)
  }
  if (dupes > 0) warnings.push('A hashtag in the caption repeats. It is sent once.')
  if (PLACEHOLDER.test(text)) errors.push('Remove the placeholder or note text before publishing (for example [price] or TODO).')
  if (opts?.captionPublished === false && (caption ?? '').trim()) {
    warnings.push('This format does not publish a caption. The text is kept for your notes only.')
  }
  return { errors, warnings, length, hashtags: tags.length }
}
