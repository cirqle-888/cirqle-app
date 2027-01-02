import { describe, expect, it } from 'vitest'
import { KITS, KIT_ITEMS, READY_NOTES, buildChecklist, cleanKit, orderContents } from './kits'
import { cleanItems } from './orders'
import { orderChannel, orderChatText } from './chat'
import { inStock, cleanStock, orderLines, stockState } from '@/lib/shop/stock'
import { cleanOption, optionId, publicHampers, resolveOptions } from '@/lib/shop/hamper-options'

const ramadan = (over = {}) => ({ name: 'Ramadan hamper', qty: 1, price: 5598, kit: { kit: 'ramadan', plan: 'two', has: { parda: 1, utasbih: 1, ptasbih: 1, notes: 1 }, box: 'navy', ribbon: 'gold', boxes: 2, ...over } })
const order = (items: unknown[], extras: { key: string; name: string; price: number }[] = []) => ({ items: cleanItems(items), extras })
const stock = (over: Record<string, unknown>) => cleanStock({ id: 's', name: 'S', on_hand: 5, counted_at: '2027-01-02', ...over })

describe('hampers on an order', () => {
  it('every ready hamper uses only known items', () => {
    for (const k of KITS) for (const i of [...k.items, ...k.plans.flatMap(p => Object.keys(p.has))]) { expect(KIT_ITEMS[i], i).toBeDefined(); expect(k.items).toContain(i) }
  })
  it('keeps a hamper through cleaning and drops what does not belong', () => {
    expect(cleanKit({ kit: 'mom', plan: 'full', has: { jars: 99, parda: 1, dress: 1, constructor: 1 }, box: 'x y' })).toEqual({ kit: 'mom', plan: 'full', has: { dress: 1, jars: 6 }, box: 'lilac', ribbon: 'white', boxes: 1 })
    expect(cleanKit({ kit: 'nope', plan: 'x' })).toBeNull()
  })
  it('counts contents, boxes and ribbons, also for two of the same and old orders', () => {
    expect(orderContents(order([{ ...ramadan(), qty: 2 }]))).toEqual({ order: 1, parda: 2, utasbih: 2, ptasbih: 2, notes: 2, hamper: 4, 'box:navy': 4, 'ribbon:gold': 4 })
    expect(orderContents(order([{ id: 'hamper', name: 'Mini surprise hamper', qty: 1, price: 1499 }, { id: 'polaroid', name: 'P', qty: 1, price: 1 }], [{ key: 'note', name: 'Note', price: 29 }])))
      .toEqual({ order: 1, polaroids: 2, song: 1, chocolates: 1, note: 2, hamper: 1, 'box:lilac': 1, 'ribbon:white': 1 })
  })
})

describe('checklist', () => {
  it('gives the 30 notes their own steps with room for 30 texts', () => {
    const notes = buildChecklist(order([ramadan()])).filter(t => t.section === '30 notes for 30 days')
    expect(notes[0]).toMatchObject({ lines: 30 })
    expect(notes.length).toBeGreaterThan(3)
    expect(READY_NOTES).toHaveLength(30)
  })
  it('has no box steps for a single frame, and never forgets an unknown gift', () => {
    const t = buildChecklist(order([{ id: 'song', name: 'Song frame', qty: 1, price: 249 }, { id: 'keyring', name: 'Key ring', qty: 2, price: 99 }]))
    expect(t.some(x => /ribbon|Bow/.test(x.title))).toBe(false)
    expect(t.map(x => x.section)).toContain('Key ring × 2')
  })
})

describe('stock', () => {
  it('works out what an order takes and what to buy', () => {
    const tasbih = stock({ uses: { utasbih: 1, ptasbih: 1 }, on_hand: 3, low_at: 2 })
    const c = orderContents(order([ramadan()]))
    expect(orderLines([tasbih, stock({ uses: { dress: 1 } })], c)).toEqual([{ item: tasbih, qty: 2 }])
    expect(stockState(tasbih, c)).toEqual({ needed: 2, free: 1, buy: 2, tone: 'low' })
    expect(stockState({ ...tasbih, on_hand: 1 }, c).tone).toBe('short')
    expect(stockState({ ...tasbih, counted_at: null }, c)).toMatchObject({ tone: 'uncounted', buy: 0 })
  })
  it('only counted stock can say something has run out', () => {
    const box = stock({ uses: { 'box:navy': 1 }, on_hand: 2 })
    expect(inStock('box:navy', [box], {})).toBe(true)
    expect(inStock('box:navy', [box], { 'box:navy': 2 })).toBe(false)
    expect(inStock('box:navy', [{ ...box, counted_at: null }], { 'box:navy': 2 })).toBeNull()
    expect(inStock('box:mint', [box], {})).toBeNull()
  })
})

describe('what the website is told', () => {
  const row = (r: Record<string, unknown>) => cleanOption(r)!
  const gone = [stock({ uses: { 'box:navy': 1 }, on_hand: 0 }), stock({ uses: { flowers: 1 }, on_hand: 0 })]
  it('says nothing when nothing differs', () => {
    expect(publicHampers(resolveOptions([], [], {}))).toEqual({ boxes: [], ribbons: [], themes: [], scenes: [], items: [], plans: [], occasions: [] })
  })
  it('hides what ran out, with its theme, and never a count', () => {
    const f = publicHampers(resolveOptions([], gone, {}))
    expect(f.boxes).toEqual([{ id: 'navy', name: 'Navy', hex: '#1E2A4A', on: false }])
    expect(f.themes.map(t => [t.id, t.on])).toEqual([['royal', false]])
    expect(f.items).toEqual(['birthday', 'anniversary', 'ramadan'].map(hamper => ({ hamper, id: 'flowers', on: false })))
  })
  it('hides a picture theme by hand only, apart from the colour themes', () => {
    const f = publicHampers(resolveOptions([row({ kind: 'theme', kit: 'scene', ref: 'snow', mode: 'off' })], gone, {}))
    expect(f.scenes).toEqual([{ id: 'snow', on: false }])
    expect(f.themes.map(t => t.id)).toEqual(['royal'])
  })
  it('lets a manual choice win over stock, both ways', () => {
    const f = publicHampers(resolveOptions([row({ kind: 'box', ref: 'navy', mode: 'on' }), row({ kind: 'ribbon', ref: 'gold', mode: 'off' })], gone, {}))
    expect(f.boxes).toEqual([])
    expect(f.ribbons.map(r => r.id)).toEqual(['gold'])
    expect(f.themes.map(t => t.id)).toEqual(['royal', 'eid', 'ivory', 'rose'])
  })
  it('keeps an added colour in the feed for good, and sends changed prices', () => {
    const f = publicHampers(resolveOptions([
      row({ kind: 'box', ref: optionId('Rose gold'), name: 'Rose gold', hex: '#d8b4a0' }),
      row({ kind: 'item', kit: 'mom', ref: 'sweets', prices: [160, 360] }), row({ kind: 'item', kit: 'mom', ref: 'dress', prices: [0] }),
      row({ kind: 'plan', kit: 'ramadan', ref: 'one', prices: [4899] }),
    ], [], {}))
    expect(f.boxes).toEqual([{ id: 'rosegold', name: 'Rose gold', hex: '#D8B4A0', on: true }])
    expect(f.items).toEqual([{ hamper: 'mom', id: 'sweets', prices: [160, 360], on: true }])
    expect(f.plans).toEqual([{ hamper: 'ramadan', id: 'one', price: 4899, on: true }])
  })
})

describe('order chat', () => {
  const o = (items: unknown[]) => cleanItems(items)
  it('picks one channel for an order', () => {
    expect(orderChannel(o([{ id: 'polaroid', name: 'P', qty: 1, price: 1 }]))).toBe('polaroids')
    expect(orderChannel(o([{ id: 'song', name: 'S', qty: 1, price: 1 }, { id: 'polaroid', name: 'P', qty: 1, price: 1 }]))).toBe('gifts')
    expect(orderChannel(o([{ id: 'service', name: 'Album design', qty: 1, price: 1 }]))).toBe('services')
    expect(orderChannel(o([{ id: 'polaroid', name: 'P', qty: 1, price: 1 }, ramadan()]))).toBe('hampers')
  })
  it('starts the thread without phone, address or money', () => {
    const t = orderChatText({ order_no: 'MEM-0001', customer_name: 'Example', items: o([ramadan({}), { id: 'song', name: 'Song frame', qty: 1, price: 249 }]), needed_by: '2027-02-05', occasion_note: null })
    expect(t).toContain('MEM-0001: Example'); expect(t).toContain('5 Feb 2027'); expect(t).not.toMatch(/₹|249|5598/)
  })
})
