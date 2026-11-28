/**
 * Ready-to-post design: one prompt that makes the finished post, straight in
 * ChatGPT (images) or Gemini. What matters is what reaches the image tool:
 * only words that were given, the brand from the card without its planning
 * lines, and the logo handled as an attached file.
 */
import { describe, it, expect } from 'vitest'
import { templateByKey } from './templates'
import { logoKind, missingRequired, renderClientCard, renderPrompt } from './render'
import { COLOR_USE_OPTIONS } from './colors'

const t = templateByKey('social-ready-post')!
const LOGO = 'https://example.supabase.co/storage/v1/object/public/prompt-studio/logos/c1/logo.png'
const card = {
  brand: 'Acme Bakes', business: 'Home bakery', location: 'Kondotty', contact: '+91 00000 00000',
  offer: 'Standing offer: 10% off every Monday', goal: 'Calls', links: 'https://example.com/acme',
  platforms: 'Instagram; Facebook', postsPerWeek: '3 posters', competitors: '@rival',
  look: 'Warm and homely', colors: 'Brown #6B3E26, cream', colorUse: COLOR_USE_OPTIONS[0],
  history: 'Logo bottom right, cream band at the top', logo: LOGO,
}

describe('Ready-to-post design', () => {
  it('is a Social Media template that goes straight into the image tool with the card', () => {
    expect(t).toMatchObject({ category: 'social', direct: true, usesClientCard: true })
    expect(missingRequired(t, {})).toEqual(['What the post is about'])
  })

  it('takes only the design lines from the card, so no planning line is printed on the post', () => {
    const out = renderPrompt(t, { need: 'Christmas cake orders' }, card)
    for (const kept of ['Brand: Acme Bakes', 'Look and feel: Warm and homely', 'Brown #6B3E26', 'Existing designs: Logo bottom right', `Logo: ${LOGO}`])
      expect(out).toContain(kept)
    for (const left of ['Standing offer', 'Main goal', 'Page links', 'Platforms', 'Posts per week', '@rival'])
      expect(out).not.toContain(left)
  })

  it('every other template still gets the whole card', () => {
    const out = renderPrompt(templateByKey('social-post-brief')!, { need: 'x' }, card)
    expect(out).toContain('Main goal: Calls')
    expect(out).toContain('Offer: Standing offer')
  })

  it('quotes a given headline exactly; with none, the AI is told to write a short one', () => {
    expect(renderPrompt(t, { need: 'x', headline: 'Weekend Fish Fest' }, card)).toContain('- Headline: "Weekend Fish Fest"')
    const none = renderPrompt(t, { need: 'x' }, card)
    expect(none).not.toContain('- Headline:')
    expect(none).toContain('With no headline given, write one of 6 words at most')
  })

  it('prints only the lines that were filled in, and nothing from the card unless ticked', () => {
    const plain = renderPrompt(t, { need: 'x' }, card)
    for (const absent of ['- Second line:', '- Offer:', '- Call to action:', 'From the CLIENT CARD, exactly', 'AVOID:', 'REFERENCE DESIGN'])
      expect(plain).not.toContain(absent)
    const full = renderPrompt(t, { need: 'x', offer: '20% OFF', footer: 'Phone number; Location', avoid: 'No red' }, card)
    expect(full).toContain('- Offer: "20% OFF"')
    expect(full).toContain('- From the CLIENT CARD, exactly as written there: Phone number; Location')
    expect(full).toContain('AVOID: No red')
  })

  it('defaults to a feed post that follows the client, with the logo where it usually goes', () => {
    const out = renderPrompt(t, { need: 'x' }, card)
    expect(out).toContain('SIZE: Feed post 4:5, 1080 × 1350 px (Instagram, Facebook)')
    expect(out).toContain('STYLE: Follow their existing designs on the CLIENT CARD')
    expect(out).toContain('LOGO: Where their existing designs put it, otherwise bottom right')
    expect(out).toContain('WORDS: Put all the words on the design')
  })

  it('a choice cleared to "Choose…" still prints its general words', () => {
    expect(renderPrompt(t, { need: 'x', size: '', words: '' }, card)).toContain('SIZE: Feed post 4:5')
  })

  it('never invents a logo, a price or "[ask client]" on the design', () => {
    const out = renderPrompt(t, { need: 'x' }, card)
    expect(out).toContain('never invent one')
    expect(out).toContain('no price, offer, date, phone number or address that is not listed there')
    expect(out).not.toContain('[ask client]')
    expect(out).toContain('Skip politics')
    expect(out.trimEnd().endsWith('Output only the finished design. No explanation.')).toBe(true)
  })

  it('without a card it still reads as one complete prompt', () => {
    const out = renderPrompt(t, { need: 'Grand opening' }, null)
    expect(out.startsWith('Design one finished social media post')).toBe(true)
    expect(out).not.toContain('Use the CLIENT CARD above')
    expect(out).not.toContain('{{')
  })

  it('its quick looks use real options and fields', () => {
    for (const p of t.presets!) {
      for (const [key, value] of Object.entries(p.values)) {
        const f = t.fields.find(x => x.key === key)
        expect(f, `${p.name}: ${key}`).toBeTruthy()
        if (f!.options) for (const v of value.split('; ')) expect(f!.options, `${p.name}: ${key}`).toContain(v)
      }
    }
    for (const [key, value] of Object.entries(t.defaults!)) expect(t.fields.find(x => x.key === key)!.options).toContain(value)
  })
})

describe('the card, narrowed to some lines', () => {
  it('prints only those lines; logo and colour rule only when asked for', () => {
    expect(renderClientCard(card, ['brand'])).toBe('CLIENT CARD\nBrand: Acme Bakes')
    expect(renderClientCard(card, [])).toBe('')
    expect(renderClientCard(card, ['logo'])).toContain('Logo:')
    expect(renderClientCard(card, ['brand'])).not.toMatch(/colour/i)
  })
})

describe('logoKind', () => {
  it('tells a picture link from a page link', () => {
    expect(logoKind(LOGO)).toBe('image')
    expect(logoKind('https://example.com/files/logo.webp?v=2')).toBe('image')
    expect(logoKind('https://drive.google.com/file/d/abc/view')).toBe('page')
    expect(logoKind('http://example.com/logo')).toBe('page')
    expect(logoKind('')).toBeNull()
    expect(logoKind('our logo is on the website')).toBeNull()
  })
})
