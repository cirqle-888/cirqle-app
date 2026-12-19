/**
 * WhatsApp listener — offer price lists (supermarket flyers). Pure rules.
 *
 * A supermarket client pastes tomorrow's offers into its WhatsApp group as a
 * price list ("Tomato-26", "FEBI DISH WASH 500ML 44.90"). Each list is one
 * flyer, so it goes onto that client's social calendar as an "Untitled" flyer
 * on the offer date, with the list in its notes.
 *
 * The offer date: the client sometimes writes it ("DATE 14/15", "29/30",
 * "നാളെ"), often in a short message of its own. When nothing says, the offer
 * is for the next day.
 */

import { changeKind, changeMark } from './corrections'

export const OFFER_ITEM_TITLE = 'Untitled'
/** Fewest priced lines that make a message a price list. */
export const MIN_PRICE_LINES = 4
/** A date sent on its own counts for a list received this recently. */
export const DATE_FOLLOW_UP_MINUTES = 180
/** A message delivered this late (the listener was off) is not planned from: its offer has likely passed. */
export const STALE_HOURS = 24
/** Written in the notes while the date is our guess; a later date message looks for it. */
export const DATE_ASSUMED_LINE = 'Offer date: not given, so it is set to the next day.'

const LETTERS = /[A-Za-zഀ-ൿ]{2}/
// "... 44.90", "Tomato-26", "APPLE 149/-", "Rice Rs 55": a name, then a price that ends the line.
const PRICE_AT_END = /[\s\-:=.₹]\s*(?:rs\.?\s*)?\d{1,5}(?:\.\d{1,2})?\s*(?:\/-|rs\.?|₹)?\s*$/i
// "DATE 14/15", "Offer date 11 to 13", and "Date2 to 10" typed without a space.
const DATE_LINE = /^\s*(?:offer\s*)?dates?(?![a-z])[\s:.\-]*(.*)$/i

const lines = (text: string): string[] => String(text || '').split(/\r?\n/).map(l => l.trim()).filter(Boolean)

export function isPriceLine(line: string): boolean {
  return !DATE_LINE.test(line) && LETTERS.test(line) && PRICE_AT_END.test(line)
}

/** How many priced products the message lists; 0 when it is not a price list. */
export function priceListSize(text: string): number {
  const all = lines(text).filter(l => !DATE_LINE.test(l))
  const priced = all.filter(isPriceLine).length
  // Mostly prices: a paragraph that happens to end four lines with a number is not a list.
  return priced >= MIN_PRICE_LINES && priced >= all.length * 0.6 ? priced : 0
}

/** Fewest lines that make a message a product list with no prices. */
export const MIN_NAME_LINES = 8
/** Product lists sent one after another this close together are one flyer. */
export const SAME_FLYER_MINUTES = 20
/** Written in the notes of a list that came without prices. */
export const NO_PRICES_LINE = 'Prices are not in the list: listen to the voice note in the chat or ask the client.'

// "Butter Cake", "Sp Mixture", "Rusk Nrml": a few words, no digits, no sentence punctuation.
const NAME_LINE = /^[A-Za-z\u0D00-\u0D7F][A-Za-z\u0D00-\u0D7F\s.&'()\/-]{1,38}$/

/**
 * How many products a message names when it gives no prices at all: the client
 * lists what goes on the flyer and says the price in a voice note, or it is one
 * price for everything. 0 when it is not such a list. Deliberately strict (many
 * short lines, nothing else), because ordinary chat must never become a flyer.
 */
export function productListSize(text: string): number {
  const all = lines(text)
  if (all.length < MIN_NAME_LINES) return 0
  const names = all.filter(l => NAME_LINE.test(l) && l.split(/\s+/).length <= 4).length
  return names === all.length ? names : 0
}

/** What the client said in a voice note right after a list, added to that list's notes. */
export const voiceMarker = (messageId: string) => `[voice:${messageId}]`
export function notesWithVoice(notes: string, said: string | null, messageId: string): string {
  const text = (said || '').trim()
  return `${notes}\n\nVoice note from the client after the list${text ? ' (as heard by AI, may be wrong)' : ''}:\n${text ? text.slice(0, 1500) : 'Could not be turned into text. Listen to it in the chat.'}\n${voiceMarker(messageId)}`
}

/**
 * One to three priced lines with nothing else ("Ador price 289", "BANANA MYSORE 39"):
 * some clients send a flyer's products a few at a time, or add one after the list.
 */
export function isSmallAddition(text: string): boolean {
  const all = lines(text)
  return all.length >= 1 && all.length < MIN_PRICE_LINES && all.every(isPriceLine)
}

/** Finds a message already added to an item's notes. */
export const additionMarker = (messageId: string) => `[added:${messageId}]`
export function notesWithAddition(notes: string, text: string, messageId: string): string {
  return `${notes}\n\nAdded by the client afterwards:\n${text.trim().slice(0, 1000)}\n${additionMarker(messageId)}`
}

// ─── Dates (all on the India calendar, as 'YYYY-MM-DD') ───────────────────────

const iso = (y: number, m: number, d: number): string | null => {
  const t = new Date(Date.UTC(y, m - 1, d))
  return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d ? t.toISOString().slice(0, 10) : null
}
export const addDays = (day: string, by: number): string =>
  new Date(Date.parse(`${day}T00:00:00Z`) + by * 86_400_000).toISOString().slice(0, 10)

/** The next date, from `from` onwards, that falls on this day of the month. */
function nextDayOfMonth(dayOfMonth: number, from: string): string | null {
  let y = Number(from.slice(0, 4)), m = Number(from.slice(5, 7))
  for (let i = 0; i < 3; i++) {
    const d = iso(y, m, dayOfMonth)
    if (d && d >= from) return d
    m += 1; if (m > 12) { m = 1; y += 1 }
  }
  return null
}

const WEEKDAYS: [RegExp, number][] = [
  [/\bsun(day)?\b|ഞായർ|ഞായറാഴ്ച/i, 0], [/\bmon(day)?\b|തിങ്കൾ|തിങ്കളാഴ്ച/i, 1], [/\btue(s|sday)?\b|ചൊവ്വ/i, 2],
  [/\bwed(nesday)?\b|ബുധൻ|ബുധനാഴ്ച/i, 3], [/\bthu(r|rs|rsday)?\b|വ്യാഴം|വ്യാഴാഴ്ച/i, 4], [/\bfri(day)?\b|വെള്ളി/i, 5],
  [/\bsat(urday)?\b|ശനി/i, 6],
]

const DATE_FILLER = new Set(['offer', 'offers', 'date', 'dates', 'valid', 'on', 'and', 'to', 'page', 'pages', 'only', 'from', 'for'])
const DATE_WORD = new RegExp(`^(?:നാളെ|naa?ley?|tomorrow|tmrw|ഇന്ന്|innu?|today|മറ്റന്നാൾ|mattannal|${WEEKDAYS.map(([re]) => re.source.replace(/\\b/g, '')).join('|')})$`, 'i')

export interface OfferDates { start: string; end: string | null }

/**
 * Reads a date out of a few words: "14/15", "29/30/31", "12-11-2026", "നാളെ",
 * "tomorrow", "sat sun". Numbers are days of the month (that is how the clients
 * write them), unless they plainly read as day/month. Null when it says no date.
 */
export function parseDateHint(text: string, today: string): OfferDates | null {
  const t = String(text || '').trim().toLowerCase()
  if (!t || t.length > 60) return null

  if (/മറ്റന്നാൾ|mattannal|day after tomorrow/.test(t)) return { start: addDays(today, 2), end: null }
  if (/നാളെ|\bnaa?le[y]?\b|\btomorrow\b|\btmrw\b/.test(t)) return { start: addDays(today, 1), end: null }
  if (/ഇന്ന്|\binnu?\b|\btoday\b/.test(t)) return { start: today, end: null }

  const full = t.match(/\b(\d{1,2})[\/.\-](\d{1,2})[\/.\-](\d{4}|\d{2})\b/)
  if (full) {
    const year = full[3].length === 2 ? 2000 + Number(full[3]) : Number(full[3])
    const exact = Math.abs(year - Number(today.slice(0, 4))) <= 1 ? iso(year, Number(full[2]), Number(full[1])) : null
    if (exact) return { start: exact, end: null }
  }

  const nums = (t.match(/\d+/g) || []).map(Number)
  if (nums.length >= 1 && nums.length <= 4 && nums.every(n => n >= 1 && n <= 31) && /^[\d\s\/,&.\-]+$/.test(t.replace(/\b(and|to)\b/g, ' '))) {
    const month = Number(today.slice(5, 7)), nextMonth = month === 12 ? 1 : month + 1
    // "14/11" in November: day/month. "14/15": two days.
    if (nums.length === 2 && nums[1] < nums[0] && nums[1] <= 12 && (nums[1] === month || nums[1] === nextMonth) && nums[1] !== 1) {
      const year = Number(today.slice(0, 4)) + (nums[1] < month ? 1 : 0)
      const d = iso(year, nums[1], nums[0])
      if (d && d >= today) return { start: d, end: null }
    }
    const start = nextDayOfMonth(nums[0], today)
    if (!start) return null
    const last = nums.length > 1 ? nextDayOfMonth(nums[nums.length - 1], start) : null
    // A run of days is short; anything longer is a misread.
    const end = last && last > start && Date.parse(last) - Date.parse(start) <= 10 * 86_400_000 ? last : null
    return { start, end }
  }

  const todayDow = new Date(`${today}T00:00:00Z`).getUTCDay()
  const ahead = WEEKDAYS.filter(([re]) => re.test(t)).map(([, dow]) => ((dow - todayDow + 7) % 7) || 7).sort((a, b) => a - b)
  if (ahead.length) {
    const end = ahead.length > 1 && ahead[ahead.length - 1] - ahead[0] <= 3 ? addDays(today, ahead[ahead.length - 1]) : null
    return { start: addDays(today, ahead[0]), end }
  }
  return null
}

/** The offer date for a price list: what its "DATE" line says, else the next day. */
export function offerDates(text: string, today: string): OfferDates & { given: boolean } {
  for (const l of lines(text)) {
    const m = l.match(DATE_LINE)
    const hint = m ? parseDateHint(m[1], today) : null
    if (hint) return { ...hint, given: true }
  }
  // A bare "14/15" as the first line, above the products.
  const first = lines(text)[0] || ''
  // ...or a day on its own ("Sunday", "നാളെ"), as Sea Star heads its lists.
  const top = isPriceLine(first) ? null : /^[\d\s\/,&.\-]+$/.test(first) ? parseDateHint(first, today) : dateOnlyMessage(first, today)
  if (top) return { ...top, given: true }
  return { start: addDays(today, 1), end: null, given: false }
}

/**
 * The day the flyer is worked on, which is the date on the plan and on its task:
 * the day before the offer starts (tomorrow's offer is today's work), and never
 * before the day the list arrived.
 */
export function workDate(received: string, offerStart: string): string {
  const before = addDays(offerStart, -1)
  return before > received ? before : received
}

/** The offer's own dates, kept in the notes because the plan's date is the work day. */
export const offerTag = (d: OfferDates) => `[offer:${d.start}..${d.end ?? ''}]`
export function offerTagDates(notes: string | null | undefined): OfferDates | null {
  const m = String(notes || '').match(/\[offer:(\d{4}-\d{2}-\d{2})\.\.(\d{4}-\d{2}-\d{2})?\]/)
  return m ? { start: m[1], end: m[2] ?? null } : null
}

/** A short message that only gives a date ("29/30", "നാളെ", "Date 14/15"). */
export function dateOnlyMessage(text: string, today: string): OfferDates | null {
  const t = String(text || '').trim()
  if (!t || t.length > 40 || t.includes('\n') || priceListSize(t)) return null
  const m = t.match(DATE_LINE)
  // A lone number ("19") is more often a price or a count than a date.
  if (!m && /^\d+$/.test(t)) return null
  // Only when the message is nothing but the date: "Before Thursday night kittiya" is talk, not an offer date.
  const words = t.toLowerCase().split(/[^a-z\u0D00-\u0D7F]+/).filter(Boolean)
  if (!words.every(w => DATE_FILLER.has(w) || DATE_WORD.test(w))) return null
  return parseDateHint(m ? m[1] : t, today)
}

// ─── Notes on the calendar item ───────────────────────────────────────────────

const sourceTag = (messageId: string, chatId: string) => `[whatsapp:${messageId} chat:${chatId}]`
/** Finds the item a message already became (a redelivery must not add a second one). */
export const messageMarker = (messageId: string) => `[whatsapp:${messageId} `
/** Finds the items that came from one chat. */
export const chatMarker = (chatId: string) => ` chat:${chatId}]`

const pretty = (day: string) => new Date(`${day}T12:00:00Z`).toLocaleDateString('en-IN', { timeZone: 'UTC', day: 'numeric', month: 'short' })
export function dateLabel(d: OfferDates): string {
  return d.end ? `${pretty(d.start)} to ${pretty(d.end)}` : pretty(d.start)
}

export function offerNotes(input: {
  list: string; client: string; sender: string; products: number
  dates: OfferDates & { given: boolean }; messageId: string; chatId: string
  /** The list was read off a photo by AI rather than typed. */
  fromPhoto?: boolean
  /** The list names products but gives no prices. */
  noPrices?: boolean
}): string {
  return [
    ...(input.fromPhoto ? ['Read by AI from a photo: check every price against the photo in the WhatsApp chat.'] : []),
    `Offer list from WhatsApp (${input.client}${input.sender ? `, sent by ${input.sender}` : ''}): ${input.products} products.`,
    input.dates.given ? `Offer date: ${dateLabel(input.dates)} (given by the client).` : DATE_ASSUMED_LINE,
    ...(input.noPrices ? [NO_PRICES_LINE] : []),
    '',
    input.list.trim().slice(0, 6000),
    '',
    `${offerTag(input.dates)} ${sourceTag(input.messageId, input.chatId)}`,
  ].join('\n')
}

/** The notes once the client has sent the date the list did not carry. */
export function notesWithDate(notes: string, dates: OfferDates): string {
  return notes.replace(DATE_ASSUMED_LINE, `Offer date: ${dateLabel(dates)} (given by the client in a later message).`)
    .replace(/\[offer:[^\]]*\]/, offerTag(dates))
}

// ─── One flyer, many messages ─────────────────────────────────────────────────
//
// A flyer rarely arrives as one tidy message. The client sends the product names,
// then the prices, then one page again with a correction, then a voice note and a
// photo of a product. All of it belongs to the one flyer for that offer, so it all
// goes into the one calendar item: lists are merged line by line, and everything
// else is kept under the list as what the client said about it.

/** A flyer still takes more lists and remarks this long after its first list arrived. */
export const OPEN_FLYER_HOURS = 36
/** Longest the notes may grow before further remarks are left to the chat view. */
export const MAX_NOTES_CHARS = 12_000
export const SOME_PRICES_LINE = 'Some products have no price yet: check the list.'
export const FOLLOW_UP_HEADING = 'From the client about this flyer (voice and photos as read by AI, may be wrong):'
/** Finds a remark already kept with a flyer. */
export const followUpMarker = (messageId: string) => `[note:${messageId}]`

const TRAILING_PRICE = /[\s\-:=.₹]\s*(?:rs\.?\s*)?\d{1,5}(?:\.\d{1,2})?\s*(?:\/-|rs\.?|₹)?\s*$/i
/** What a list line is about, whatever its price: "Laddu", "Laddu 69" and "LADDU - 69/-" are one product. */
export function productKey(line: string): string {
  const l = line.trim()
  const name = isPriceLine(l) ? l.replace(TRAILING_PRICE, '') : l
  return name.toLowerCase().replace(/[^a-z0-9\u0D00-\u0D7F]+/g, '')
}

export interface OfferNotesParts {
  /** The lines above the list: where it came from, the offer date, warnings. */
  header: string[]
  list: string[]
  /** `[offer:…] [whatsapp:…]` and every `[added:…]`: how the item is found again. */
  tags: string[]
  /** Older style: a voice note kept as its own block. */
  voice: string[]
  followUps: string[]
  approval: string | null
}

/** Takes an item's notes apart. Understands every shape these notes have had. */
export function parseOfferNotes(notes: string | null | undefined): OfferNotesParts {
  const out: OfferNotesParts = { header: [], list: [], tags: [], voice: [], followUps: [], approval: null }
  const all = String(notes || '').split('\n')
  let i = 0
  for (; i < all.length && all[i].trim(); i++) out.header.push(all[i].trim())
  let inVoice = false
  for (; i < all.length; i++) {
    const l = all[i].trim()
    if (!l) continue
    if (inVoice) { out.voice.push(l); if (l.startsWith('[voice:')) inVoice = false; continue }
    if (l.startsWith('Voice note from the client')) { inVoice = true; out.voice.push(l); continue }
    if (l.startsWith('Approved by the client')) { out.approval = l; continue }
    if (l === FOLLOW_UP_HEADING || l.startsWith('Added by the client afterwards')) continue
    if (l.includes('[note:')) { out.followUps.push(l); continue }
    if (/^(\[(offer|whatsapp|added|approved):[^\]]*\]\s*)+$/.test(l)) { out.tags.push(...(l.match(/\[[^\]]*\]/g) || [])); continue }
    out.list.push(l)
  }
  return out
}

export function buildOfferNotes(p: OfferNotesParts): string {
  return [
    ...p.header, '', ...p.list, '', p.tags.join(' '),
    ...(p.voice.length ? ['', ...p.voice] : []),
    ...(p.followUps.length ? ['', FOLLOW_UP_HEADING, ...p.followUps] : []),
    ...(p.approval ? ['', p.approval] : []),
  ].join('\n')
}

/**
 * Adds another list to a flyer's notes. A product already on the list is replaced by
 * the new line (that is how prices arrive for a names-only list, and how a corrected
 * page replaces the first one); a new product is added at the end.
 */
export function notesWithList(notes: string, text: string, messageId: string): { notes: string; added: number; replaced: number; products: number } {
  const p = parseOfferNotes(notes)
  const at = new Map<string, number>()
  p.list.forEach((l, i) => { const k = productKey(l); if (k && !at.has(k)) at.set(k, i) })
  let added = 0, replaced = 0
  for (const l of lines(text)) {
    if (DATE_LINE.test(l)) continue
    const k = productKey(l)
    const i = k ? at.get(k) : undefined
    if (i === undefined) { p.list.push(l); if (k) at.set(k, p.list.length - 1); added++ }
    else if (p.list[i] !== l && (isPriceLine(l) || !isPriceLine(p.list[i]))) { p.list[i] = l; replaced++ }
  }
  const priced = p.list.filter(isPriceLine).length
  p.header = p.header
    .filter(h => h !== NO_PRICES_LINE && h !== SOME_PRICES_LINE)
    .map(h => h.replace(/: \d+ products\.$/, `: ${p.list.length} products.`))
  if (priced === 0) p.header.push(NO_PRICES_LINE)
  else if (priced < p.list.length * 0.8) p.header.push(SOME_PRICES_LINE)
  p.tags.push(additionMarker(messageId))
  return { notes: buildOfferNotes(p), added, replaced, products: p.list.length }
}

/** Keeps something the client said about the flyer (a remark, a voice note, a photo) under its list. */
export function notesWithFollowUp(notes: string, o: { kind: 'text' | 'voice' | 'photo'; text: string | null; time: string; messageId: string }): string {
  const p = parseOfferNotes(notes)
  const said = (o.text || '').replace(/\s*\n\s*/g, ' / ').trim().slice(0, 400)
  const what = o.kind === 'text' ? said
    : o.kind === 'voice' ? (said ? `voice note, in English: ${said}` : 'voice note: listen to it in the chat')
      : (said ? `photo, it reads: ${said}` : 'photo: see it in the chat')
  const change = changeKind(o.kind === 'text' ? o.text : (o.text || '').split(' / ')[0])
  p.followUps.push(`- ${o.time} ${change ? changeMark(change) + ' ' : ''}${what} ${followUpMarker(o.messageId)}`)
  return buildOfferNotes(p)
}
