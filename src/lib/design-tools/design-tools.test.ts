import { describe, it, expect } from 'vitest'
import { qrPayload, phoneDigits, normaliseUrl, qrFileName } from './qr'
import { dominantColours, harmonies, toHex, fromHex, textOn, rgbToHsl, hslToRgb } from './palette'
import { placeImage, SIZE_PRESETS, outName, formatBytes } from './sizes'
import { checkCaption, HOOK_LIMIT } from './caption-check'

describe('QR codes', () => {
  it('reads Indian numbers with or without 0 and +91', () => {
    expect(phoneDigits('98470 12345')).toBe('919847012345')
    expect(phoneDigits('09847012345')).toBe('919847012345')
    expect(phoneDigits('+91 98470-12345')).toBe('919847012345')
    expect(phoneDigits('+971 50 123 4567')).toBe('971501234567')
  })

  it('adds https:// to a bare link and keeps other schemes', () => {
    expect(normaliseUrl('cirqle.work')).toBe('https://cirqle.work')
    expect(normaliseUrl('http://x.in')).toBe('http://x.in')
    expect(normaliseUrl('mailto:a@b.c')).toBe('mailto:a@b.c')
  })

  it('opens a WhatsApp chat with the message typed in', () => {
    expect(qrPayload('whatsapp', { phone: '9847012345', message: 'Hi, I saw the Onam offer' }))
      .toEqual({ ok: true, data: 'https://wa.me/919847012345?text=Hi%2C%20I%20saw%20the%20Onam%20offer' })
    expect(qrPayload('whatsapp', { phone: '12345' }).ok).toBe(false)
  })

  it('makes a UPI payment link with the amount to two decimals and %20 for spaces', () => {
    const p = qrPayload('upi', { upiId: 'seastar@okaxis', payee: 'Sea Star Mart', amount: '499', note: 'Order 12' })
    expect(p).toEqual({ ok: true, data: 'upi://pay?pa=seastar%40okaxis&pn=Sea%20Star%20Mart&am=499.00&cu=INR&tn=Order%2012' })
    expect(qrPayload('upi', { upiId: 'not an id' }).ok).toBe(false)
    expect(qrPayload('upi', { upiId: 'a@okaxis', amount: '-5' }).ok).toBe(false)
  })

  it('escapes Wi-Fi names and passwords', () => {
    expect(qrPayload('wifi', { ssid: 'Shop;Wifi', password: 'a:b', security: 'WPA' }))
      .toEqual({ ok: true, data: 'WIFI:T:WPA;S:Shop\\;Wifi;P:a\\:b;;' })
    expect(qrPayload('wifi', { ssid: 'Guest', security: 'nopass' })).toEqual({ ok: true, data: 'WIFI:T:nopass;S:Guest;;' })
    expect(qrPayload('wifi', { ssid: 'Guest', security: 'WPA' }).ok).toBe(false)
  })

  it('names the download after what it holds', () => {
    expect(qrFileName('link', { url: 'https://cirqle.work/flyers' })).toBe('qr-link-cirqle-work-flyers')
  })
})

describe('colours', () => {
  it('round-trips hex and picks readable text', () => {
    expect(toHex([215, 38, 30])).toBe('#D7261E')
    expect(fromHex('#d7261e')).toEqual([215, 38, 30])
    expect(fromHex('fff')).toEqual([255, 255, 255])
    expect(fromHex('zzz')).toBeNull()
    expect(textOn([255, 255, 255])).toBe('#000000')
    expect(textOn([11, 31, 75])).toBe('#FFFFFF')
  })

  it('HSL conversion is reversible', () => {
    for (const c of [[215, 38, 30], [12, 200, 90], [128, 128, 128]] as [number, number, number][]) {
      expect(hslToRgb(rgbToHsl(c)).map((v, i) => Math.abs(v - c[i]) <= 1)).toEqual([true, true, true])
    }
  })

  it('finds the two colours of a half-red, half-blue picture, biggest first, skipping transparent pixels', () => {
    const px: number[] = []
    for (let i = 0; i < 600; i++) px.push(220, 20, 30, 255)
    for (let i = 0; i < 300; i++) px.push(20, 40, 200, 255)
    for (let i = 0; i < 500; i++) px.push(0, 255, 0, 0) // transparent green: ignored
    const sw = dominantColours(px, 4)
    expect(sw.length).toBe(2)
    expect(sw[0].hex).toBe('#DC141E')
    expect(sw[1].hex).toBe('#1428C8')
    expect(sw[0].share).toBeCloseTo(2 / 3, 2)
  })

  it('gives the same answer every time', () => {
    const px: number[] = []
    for (let i = 0; i < 2000; i++) px.push((i * 37) % 256, (i * 91) % 256, (i * 13) % 256, 255)
    expect(dominantColours(px, 5)).toEqual(dominantColours(px, 5))
  })

  it('builds colour-wheel sets from one colour', () => {
    const h = harmonies('#D7261E')
    expect(h.map(x => x.name)).toContain('Opposite (complementary)')
    expect(h.find(x => x.name.startsWith('Opposite'))!.colours[0]).toBe('#D7261E')
    expect(h.every(x => x.colours.every(c => /^#[0-9A-F]{6}$/.test(c)))).toBe(true)
    expect(harmonies('nope')).toEqual([])
  })
})

describe('sizes', () => {
  it('has unique preset ids', () => {
    const ids = SIZE_PRESETS.map(p => p.id)
    expect(new Set(ids).size).toBe(ids.length)
  })

  it('fill covers the whole target and is centred', () => {
    const r = placeImage(2000, 1000, 1080, 1080, 'fill')
    expect(r.h).toBe(1080)
    expect(r.w).toBe(2160)
    expect(r.x).toBe(-540)
    expect(r.y).toBe(0)
  })

  it('fill never leaves a gap, even with the focus at an edge', () => {
    const r = placeImage(2000, 1000, 1080, 1080, 'fill', 0, 0.5)
    expect(r.x).toBe(0)
    const s = placeImage(2000, 1000, 1080, 1080, 'fill', 1, 0.5)
    expect(s.x + s.w).toBe(1080)
  })

  it('fit shows the whole picture, centred', () => {
    const r = placeImage(2000, 1000, 1080, 1920, 'fit')
    expect(r.w).toBe(1080)
    expect(r.h).toBe(540)
    expect(r.y).toBe(690)
  })

  it('names files and sizes plainly', () => {
    expect(outName('Onam Poster.final.png', 'ig-story', 'jpg')).toBe('Onam-Poster-final-ig-story.jpg')
    expect(formatBytes(512)).toBe('512 B')
    expect(formatBytes(2048)).toBe('2 KB')
    expect(formatBytes(3 * 1024 * 1024)).toBe('3.0 MB')
  })
})

describe('caption check', () => {
  it('passes a good local caption', () => {
    const r = checkCaption('Onam offer: 1 kg basmati at ₹99 till Sunday 🎉\n\nOrder on WhatsApp 98470 12345 or visit us in Kondotty.\n#kondotty #onamoffer #supermarket')
    expect(r.score).toBeGreaterThanOrEqual(90)
    expect(r.checks.find(c => c.id === 'cta')!.level).toBe('good')
    expect(r.hashtags.length).toBe(3)
  })

  it('flags a hook that gets cut off, no call to action and AI words', () => {
    const long = 'Elevate your shopping experience and unlock amazing savings as we dive into the most vibrant festive season of the year with our curated collection'
    expect(long.length).toBeGreaterThan(HOOK_LIMIT)
    const r = checkCaption(long)
    const ids = Object.fromEntries(r.checks.map(c => [c.id, c.level]))
    expect(ids.hook).toBe('bad')
    expect(ids.cta).toBe('bad')
    expect(ids.ai).toBe('bad')
    expect(r.aiPhrases).toEqual(expect.arrayContaining(['elevate', 'unlock', 'dive into', 'vibrant', 'curated']))
    expect(r.score).toBeLessThan(40)
  })

  it('does not count a word that only contains an AI word', () => {
    expect(checkCaption('Our unlocked phones are in stock. Call 9847012345.').aiPhrases).toEqual([])
  })

  it('counts Malayalam words and reads Malayalam calls to action', () => {
    const r = checkCaption('ഓണം ഓഫർ ഇന്ന് മുതൽ. ഇപ്പോൾ തന്നെ ഓർഡർ ചെയ്യൂ')
    expect(r.words).toBe(8)
    expect(r.checks.find(c => c.id === 'cta')!.level).toBe('good')
  })

  it('warns on too many and repeated hashtags', () => {
    const r = checkCaption('New stock is here. DM us. ' + Array.from({ length: 10 }, (_, i) => `#tag${i % 8}`).join(' '))
    expect(r.checks.find(c => c.id === 'tags')!.level).toBe('warn')
    expect(r.checks.find(c => c.id === 'dup-tags')).toBeTruthy()
  })

  it('handles an empty caption', () => {
    expect(checkCaption('   ').score).toBe(0)
  })
})
