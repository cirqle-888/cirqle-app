/**
 * Memoura hampers and how each gift is made (pure, no I/O).
 *
 * One list for three jobs: what can go in a hamper when an order is typed in,
 * the checklist the team works through for that order, and the names stock
 * items are matched on. The ids are the website's own (js/hampers.js), so the
 * website, an order and a stock item all mean the same thing by "parda".
 *
 * No item prices here on purpose: this repository is public, and a hamper's
 * price is typed on the order or kept by the website.
 */

import type { OrderExtra, OrderItem } from './orders'

export interface KitItem { name: string; max?: number; unit?: string; sizes?: string[]; /** Sold as a shop gift too: its price and on/off live under Gifts. */ gift?: true }
export interface KitPlan { id: string; name: string; price: number; has: Record<string, number>; boxes: number }
export interface Kit { id: string; name: string; /** The website hampers this covers. */ sites: string[]; plans: KitPlan[]; items: string[] }

/** What is inside one hamper on an order. */
export interface OrderKit { kit: string; plan: string; has: Record<string, number>; box: string; ribbon: string; boxes: number }

export const KIT_ITEMS: Record<string, KitItem> = {
  polaroids: { name: 'Mini polaroids, 20', gift: true },
  song: { name: 'Song frame', gift: true },
  strip: { name: 'Photo strip frame', gift: true },
  magazine: { name: 'Memory magazine', gift: true },
  collage: { name: 'Collage frame', gift: true },
  standee: { name: 'Standee cut-out', gift: true },
  lamp: { name: 'Photo lamp frame', gift: true },
  chocolates: { name: 'Chocolates' },
  flowers: { name: 'Flowers' },
  note: { name: 'Handwritten note' },
  dress: { name: 'Maxi dress' },
  jars: { name: 'Uppilittathu jar', max: 6, unit: 'jars' },
  sweets: { name: 'Sweets', sizes: ['small pack', 'full pack'] },
  dates: { name: 'Dates and nuts' },
  cards: { name: 'Photo cards, set of 8' },
  frame: { name: 'Framed photo' },
  parda: { name: 'Parda' },
  utasbih: { name: 'Tasbih for Umma' },
  ucounter: { name: 'Dhikr counter for Umma' },
  mundu: { name: 'Mundu' },
  cap: { name: 'Cap' },
  ptasbih: { name: 'Tasbih for Uppa' },
  pcounter: { name: 'Dhikr counter for Uppa' },
  card: { name: 'Name card' },
  notes: { name: '30 notes for 30 days' },
  attar: { name: 'Attar' },
  quran: { name: 'Quran' },
  musalla: { name: 'Musalla' },
  lantern: { name: 'Lantern' },
}

const PHOTO = ['polaroids', 'song', 'strip', 'magazine', 'collage', 'standee', 'lamp']
const RAMADAN = { parda: 1, utasbih: 1, ucounter: 1, mundu: 1, cap: 1, ptasbih: 1, pcounter: 1, flowers: 1, card: 1 }

/** Ready hampers with the prices Farooq has confirmed. */
export const KITS: readonly Kit[] = [
  { id: 'photo', name: 'Birthday or anniversary hamper', sites: ['birthday', 'anniversary'], items: [...PHOTO, 'chocolates', 'flowers', 'note'], plans: [
    { id: 'mini', name: 'Mini surprise', price: 1499, boxes: 1, has: { polaroids: 1, song: 1, chocolates: 1, note: 1 } },
    { id: 'grand', name: 'Grand memory box', price: 2999, boxes: 1, has: { magazine: 1, lamp: 1, polaroids: 1, flowers: 1 } },
  ] },
  { id: 'mom', name: 'Mom-to-be hamper', sites: ['mom'], items: ['dress', 'jars', 'sweets', 'dates', 'cards', 'frame', 'polaroids'], plans: [
    { id: 'classic', name: 'Classic', price: 1499, boxes: 1, has: { dress: 1, jars: 4, sweets: 1, cards: 1 } },
    { id: 'full', name: 'Full', price: 1899, boxes: 1, has: { dress: 1, jars: 6, sweets: 2, cards: 1 } },
  ] },
  { id: 'ramadan', name: 'Ramadan hamper', sites: ['ramadan'], items: [...Object.keys(RAMADAN), 'notes', 'frame', 'polaroids', 'dates', 'attar', 'quran', 'musalla', 'lantern'], plans: [
    { id: 'one', name: 'One big box', price: 4999, boxes: 1, has: RAMADAN },
    { id: 'two', name: 'Two boxes', price: 5299, boxes: 2, has: RAMADAN },
  ] },
]
export const kitOf = (id: string) => KITS.find(k => k.id === id)

export interface Colour { id: string; name: string; hex: string }
export const BOX_COLOURS: readonly Colour[] = [
  { id: 'lilac', name: 'Lilac', hex: '#B9A3E3' }, { id: 'blush', name: 'Blush pink', hex: '#F4C6D0' },
  { id: 'mint', name: 'Mint', hex: '#A8E0C8' }, { id: 'sky', name: 'Sky blue', hex: '#B4D4F0' },
  { id: 'ivory', name: 'Ivory', hex: '#F1E8D8' }, { id: 'navy', name: 'Navy', hex: '#1E2A4A' },
  { id: 'emerald', name: 'Emerald', hex: '#1F6B55' }, { id: 'maroon', name: 'Maroon', hex: '#7B2336' },
]
export const RIBBON_COLOURS: readonly Colour[] = [
  { id: 'white', name: 'White', hex: '#FFFFFF' }, { id: 'gold', name: 'Gold', hex: '#D9B45B' },
  { id: 'lilac', name: 'Lilac', hex: '#B9A3E3' }, { id: 'mint', name: 'Mint', hex: '#A8E0C8' },
  { id: 'blush', name: 'Blush pink', hex: '#F4C6D0' }, { id: 'navy', name: 'Navy', hex: '#1E2A4A' },
  { id: 'maroon', name: 'Maroon', hex: '#7B2336' },
]

/** Keys a stock item can be used by, besides the gifts above and the colours. */
export const PACKING_KEYS: Record<string, string> = { order: 'Every order', hamper: 'Every hamper box', wrap: 'Gift wrap' }

const ID = /^[a-z0-9]{1,30}$/
const count = (v: unknown, max: number) => { const n = Math.floor(Number(v)); return Number.isFinite(n) && n > 0 ? Math.min(n, max) : 0 }
export const kitMax = (key: string) => KIT_ITEMS[key]?.sizes?.length ?? KIT_ITEMS[key]?.max ?? 1

/** A hamper from a form or a JSON column → clean, or null when it is not one. */
export function cleanKit(raw: unknown): OrderKit | null {
  if (!raw || typeof raw !== 'object') return null
  const o = raw as Record<string, unknown>
  const kit = kitOf(String(o.kit)), plan = kit?.plans.find(p => p.id === o.plan)
  if (!kit || !plan) return null
  const src = (o.has && typeof o.has === 'object' ? o.has : {}) as Record<string, unknown>
  const has: Record<string, number> = {}
  for (const k of kit.items) { const n = Object.hasOwn(src, k) ? count(src[k], kitMax(k)) : 0; if (n) has[k] = n }
  return {
    kit: kit.id, plan: plan.id, has,
    box: typeof o.box === 'string' && ID.test(o.box) ? o.box : 'lilac',
    ribbon: typeof o.ribbon === 'string' && ID.test(o.ribbon) ? o.ribbon : 'white',
    boxes: count(o.boxes, 5) || plan.boxes,
  }
}

/** "Uppilittathu jar × 4", "Sweets (full pack)", "Parda". */
export function kitItemText(key: string, n: number): string {
  const it = KIT_ITEMS[key]
  if (!it) return key
  if (it.sizes) return `${it.name} (${it.sizes[n - 1] ?? it.sizes[0]})`
  return n > 1 ? `${it.name} × ${n}` : it.name
}
export const kitInside = (k: OrderKit) => Object.entries(k.has).map(([key, n]) => kitItemText(key, n))

// ── What an order is made of ─────────────────────────────────────────────────

type Sold = { items: OrderItem[]; extras: OrderExtra[] }
/** Old single-gift ids that are really hampers or go by another name. */
const GIFT_KEYS: Record<string, string> = { polaroid: 'polaroids' }

/** Everything an order uses, by key: { parda: 1, hamper: 2, 'box:lilac': 2, order: 1 }. */
export function orderContents(o: Sold): Record<string, number> {
  const out: Record<string, number> = { order: 1 }
  const add = (k: string, n: number) => { out[k] = (out[k] ?? 0) + n }
  const box = (n: number, colour: string, ribbon: string) => { add('hamper', n); add(`box:${colour}`, n); add(`ribbon:${ribbon}`, n) }
  for (const i of o.items) {
    if (i.kit) {
      for (const [k, n] of Object.entries(i.kit.has)) add(k, n * i.qty)
      box(i.kit.boxes * i.qty, i.kit.box, i.kit.ribbon)
      continue
    }
    const old = KITS[0].plans.find(p => p.id === (i.id === 'hamper' ? 'mini' : i.id))
    if (old) for (const [k, n] of Object.entries(old.has)) add(k, n * i.qty)
    if (old || i.id === 'abroad') box(i.qty, 'lilac', 'white')
    else if (i.id) { const k = GIFT_KEYS[i.id] ?? i.id; if (Object.hasOwn(KIT_ITEMS, k)) add(k, i.qty) }
  }
  for (const e of o.extras) if (e.key === 'wrap' || e.key === 'note') add(e.key, 1)
  return out
}

// ── The checklist ────────────────────────────────────────────────────────────

/** `lines` = how many short texts belong to this step (30 notes, the words on a card). */
export interface TaskSeed { section: string; title: string; lines?: number }

const bought = (what = 'Bought and checked') => [{ title: what }]
const framed = [{ title: 'Design approved by the customer' }, { title: 'Printed and checked' }, { title: 'Framed and cleaned' }]
const STEPS: Record<string, { title: string; lines?: number }[]> = {
  polaroids: [{ title: '20 photos chosen and edited' }, { title: 'Printed' }, { title: 'Cut and counted' }],
  song: framed, strip: framed, collage: framed, frame: framed, lamp: [...framed.slice(0, 2), { title: 'Fitted in the lamp, light tested' }],
  magazine: [{ title: 'Pages and words approved by the customer' }, { title: 'Printed and bound' }, { title: 'Every page checked' }],
  standee: [{ title: 'Cut-out design approved by the customer' }, { title: 'Printed and cut' }, { title: 'Stands straight on its base' }],
  cards: [{ title: '8 cards designed and approved' }, { title: 'Printed and cut' }],
  note: [{ title: 'Words for the note', lines: 1 }, { title: 'Written by hand' }],
  card: [{ title: 'Words for the card', lines: 1 }, { title: 'Printed and cut' }],
  notes: [{ title: 'The 30 notes written', lines: 30 }, { title: 'Customer has read and approved them' }, { title: 'Printed' }, { title: 'Cut, and numbered 1 to 30' }, { title: 'Packed in order' }],
  dress: [{ title: 'Size confirmed with the customer' }, ...bought()],
  parda: [{ title: 'Size confirmed with the customer' }, ...bought()],
  cap: [{ title: 'Size confirmed with the customer' }, ...bought()],
  jars: [{ title: 'Jars washed and dried' }, { title: 'Filled, closed tight and labelled' }],
  sweets: bought('Bought fresh, date checked'), chocolates: bought('Bought fresh, date checked'), dates: bought('Bought fresh, date checked'),
  flowers: bought('Bought and arranged'), ucounter: bought('Bought and tested'), pcounter: bought('Bought and tested'),
}

export function buildChecklist(o: Sold & { occasion_note?: string | null }): TaskSeed[] {
  const c = orderContents(o)
  const out: TaskSeed[] = []
  const add = (section: string, steps: { title: string; lines?: number }[]) => { for (const s of steps) out.push({ section, ...s }) }
  const made = Object.keys(KIT_ITEMS).filter(k => c[k])

  add('Before we start', [{ title: 'Photos, names and dates received' }, { title: 'Address and phone number checked' }])
  if (o.occasion_note) add('Before we start', [{ title: 'Customer’s message or special request read' }])
  for (const k of made) add(kitItemText(k, c[k]), STEPS[k] ?? bought())
  // A gift we have no steps for still gets one line, so it cannot be forgotten.
  for (const i of o.items) {
    const known = i.kit || i.id === 'hamper' || i.id === 'grand' || (i.id && Object.hasOwn(KIT_ITEMS, GIFT_KEYS[i.id] ?? i.id))
    if (!known) add(i.qty > 1 ? `${i.name} × ${i.qty}` : i.name, [{ title: 'Made and checked' }])
  }
  if (c.hamper) add('Packing', [{ title: c.hamper > 1 ? `${c.hamper} boxes and ribbons in the right colours` : 'Box and ribbon in the right colour' }])
  if (c.wrap) add('Packing', [{ title: 'Gift wrapped' }])
  add('Packing', [
    { title: 'Everything counted against the order' }, { title: 'Thank-you card inside' },
    ...(c.hamper ? [{ title: 'Bow tied, seal sticker on' }] : []),
    { title: 'Photo of the finished gift taken' },
  ])
  add('Sending', [{ title: 'Balance received' }, { title: 'Packed safely for travel' }, { title: 'Sent, and tracking shared with the customer' }])
  return out
}

/**
 * Ready words for "30 notes for 30 days", from a son or daughter to Umma and
 * Uppa. Personal wishes only: no verses or hadith, so nothing can be misquoted.
 */
export const READY_NOTES: readonly string[] = [
  'Ramadan Mubarak. This year, one small note from me every day.',
  'Your dua has carried me further than I ever told you.',
  'I still remember waking up for suhoor to the smell of your cooking.',
  'Please rest a little today. You have done enough for all of us.',
  'Everything good in me started at home, with you.',
  'Thank you for the fasts you kept while still feeding everyone.',
  'Drink plenty of water tonight. That is an order, with love.',
  'I hope I make you as proud as you make me.',
  'The iftar table is never the same without you two.',
  'One week done. I am thinking of you today.',
  'Thank you for teaching me to pray, and for waiting until I learned.',
  'You gave us the bigger piece every time. We noticed.',
  'Today, call me after iftar. I want to hear your voice.',
  'Sorry for every time I made you worry.',
  'Halfway there. May the rest be easy and full of peace.',
  'Your hands have worked so hard. I pray for them too.',
  'I learned patience by watching you.',
  'Whenever I am lost, I ask what you would do.',
  'Thank you for every sacrifice you never mentioned.',
  'Twenty days. I am so grateful to still have you both.',
  'In these last nights, please keep me in your dua.',
  'You are always in mine.',
  'I miss sitting next to you after prayer.',
  'May your health be good and your heart be light.',
  'The best gift I was ever given is being your child.',
  'Forgive me for the calls I missed. I will do better.',
  'May every dua you made quietly be answered.',
  'Almost Eid. I hope your new clothes are ready.',
  'Thank you for a home that always felt safe.',
  'Eid Mubarak in advance. I love you, today and every day.',
]
