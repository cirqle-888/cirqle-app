import { describe, expect, it } from 'vitest'
import {
  ANCHOR_MAX, ANCHOR_RE, COMMENT_MAX, FRAME_MARK, NEAR_MAX, VIEWER_MARK, cleanNear, commentNotice, framePin, isPagePath, parseComment,
  parseFrameMessage, pinFromRow, pinSchema, publicComment, viewLabel,
} from './comments'

const token = 'elara-luxe-website-k7q2m9xvt4bdrzbh8pwn'
const pin = { page: 'index.html', x: 0.42, y: 1280.4, width: 1440, anchor: 'body>main:nth-child(2)>h2:nth-child(1)', ax: 0.5, ay: 0.25, near: 'Our menu' }
const good = { token, version: 3, name: 'Anita', body: 'Make this bigger.', pin }

describe('isPagePath: a page of the design', () => {
  it('takes an HTML file at a safe path inside the version', () => {
    for (const page of ['index.html', 'about/index.html', 'pages/Our Story (2026).html', 'a/b/c/d.HTML']) expect(isPagePath(page), page).toBe(true)
  })

  it('refuses anything that is not one', () => {
    for (const page of [
      '', 'index', 'style.css', 'app.js', 'photo.jpg', '/index.html', 'about/', '../index.html', 'a/../b.html', 'a//b.html', './index.html',
      '%2e%2e/index.html', 'index.html%00', 'a\\b.html', 'index.html?x=1', 'index.html#top', 'https://evil.example/index.html',
      `${'a'.repeat(600)}.html`, null, undefined, 7, {},
    ]) expect(isPagePath(page), String(page)).toBe(false)
  })
})

describe('ANCHOR_RE: the element a pin is attached to', () => {
  it('takes a path of tags and positions from <body> or from an id', () => {
    for (const anchor of [
      'body', 'body>div:nth-child(1)', 'body>main:nth-child(2)>section:nth-child(14)>h2:nth-child(1)', '#hero', '#pricing-table_2>div:nth-child(3)',
      '#app>my-card:nth-child(9999)', 'body>svg:nth-child(1)>linearGradient:nth-child(2)',
    ]) expect(ANCHOR_RE.test(anchor), anchor).toBe(true)
  })

  it('refuses every other selector, so nothing but structure can be asked of the page', () => {
    for (const anchor of [
      '', 'div', 'html', '*', 'body *', 'body>div', 'body>div:nth-child(0)', 'body>div:nth-child(10000)', 'body>div:nth-child(1n+1)', 'body > div:nth-child(1)',
      'body>div:nth-child(1),a', 'body>div:nth-child(1)>a[href^="https://"]', 'body>div:nth-child(1):has(a)', 'body>div:nth-child(1)::after',
      '#1abc', '#a b', '#a.b', '#a>div.b:nth-child(1)', 'body>div:nth-child(1)>', 'body>input[value]:nth-child(1)', 'body>div:nth-child(1)>:nth-child(2)',
      'body>div:not(.x):nth-child(1)', "body>div:nth-child(1)>a[href='x']",
      `body${'>div:nth-child(1)'.repeat(41)}`,
    ]) expect(ANCHOR_RE.test(anchor), anchor).toBe(false)
  })

  it('answers quickly whatever it is given', () => {
    const started = performance.now()
    for (const anchor of [`body${'>div:nth-child(1)'.repeat(5000)}`, `#${'a'.repeat(100_000)}`, `body>${'a'.repeat(100_000)}`, '>'.repeat(100_000)]) ANCHOR_RE.test(anchor)
    expect(performance.now() - started).toBeLessThan(200)
  })
})

describe('cleanNear: a few words of the design', () => {
  it('is one line of plain text, cut short', () => {
    expect(cleanNear('  Book \n\t a   table ')).toBe('Book a table')
    expect(cleanNear('x'.repeat(500))).toHaveLength(NEAR_MAX)
    expect(cleanNear('x'.repeat(500))!.endsWith('…')).toBe(true)
  })

  it('drops characters that draw nothing or turn text around', () => {
    const rlo = String.fromCharCode(0x202e), zero = String.fromCharCode(0x200b), nul = String.fromCharCode(0)
    expect(cleanNear(`pay${rlo}gnp.exe${zero}${nul}`)).toBe('pay gnp.exe')
  })

  it('is null for nothing, and for anything that is not text', () => {
    for (const value of ['', '   ', '\n', null, undefined, 4, {}, ['a']]) expect(cleanNear(value)).toBeNull()
  })
})

describe('pinSchema: where a comment was placed', () => {
  it('keeps a whole pin, with whole pixels', () => {
    expect(pinSchema.parse(pin)).toEqual({ ...pin, y: 1280 })
  })

  it('takes a pin with no element to hold on to', () => {
    expect(pinSchema.parse({ page: 'index.html', x: 0, y: 0, width: 390 })).toEqual({ page: 'index.html', x: 0, y: 0, width: 390, anchor: null, ax: null, ay: null, near: null })
  })

  it('drops an anchor that came without its spot, or a spot without its anchor', () => {
    expect(pinSchema.parse({ ...pin, ax: null })).toMatchObject({ anchor: null, ax: null, ay: null })
    expect(pinSchema.parse({ ...pin, anchor: null })).toMatchObject({ anchor: null, ax: null, ay: null })
  })

  it.each([
    ['a page outside the design', { page: '../secret.html' }],
    ['a page that is not HTML', { page: 'app.js' }],
    ['x past the right edge', { x: 1.01 }],
    ['a negative x', { x: -0.1 }],
    ['x that is not a number', { x: '0.5' }],
    ['x that is not finite', { x: Number.NaN }],
    ['y that is not finite', { y: Number.POSITIVE_INFINITY }],
    ['a negative y', { y: -1 }],
    ['y past any page', { y: 1_000_001 }],
    ['a width no screen has', { width: 20 }],
    ['a width past any screen', { width: 100_000 }],
    ['an anchor that is some other selector', { anchor: 'body *' }],
    ['an anchor that is too long', { anchor: `#a${'>div:nth-child(1)'.repeat(40)}${'x'.repeat(ANCHOR_MAX)}` }],
    ['a spot outside its element', { ax: 1.5 }],
  ])('refuses %s', (_label, over) => {
    expect(pinSchema.safeParse({ ...pin, ...over }).success).toBe(false)
  })

  it('cleans the nearby words rather than refusing them', () => {
    expect(pinSchema.parse({ ...pin, near: '<script>alert(1)</script>\n  hi' }).near).toBe('<script>alert(1)</script> hi')
    expect(pinSchema.parse({ ...pin, near: { toString: () => 'x' } }).near).toBeNull()
  })
})

describe('parseComment: what a client may send', () => {
  it('takes a comment with a pin, and one about the whole design', () => {
    expect(parseComment(good)).toEqual({ ok: true, data: { token, version: 3, name: 'Anita', body: 'Make this bigger.', pin: { ...pin, y: 1280 } } })
    expect(parseComment({ ...good, pin: null })).toMatchObject({ ok: true, data: { pin: null } })
    const { pin: _pin, ...rest } = good
    expect(parseComment(rest)).toMatchObject({ ok: true, data: { pin: null } })
  })

  it('takes a link made before the readable shape', () => {
    expect(parseComment({ ...good, token: 'a'.repeat(64) })).toMatchObject({ ok: true })
  })

  it('tidies the name and the words', () => {
    const parsed = parseComment({ ...good, name: '  Anita \n Varghese ', body: '  line one\r\nline two\r\n\r\n ' })
    expect(parsed).toMatchObject({ ok: true, data: { name: 'Anita Varghese', body: 'line one\nline two' } })
  })

  it('keeps line breaks in a comment and drops other control characters', () => {
    const bell = String.fromCharCode(7), nul = String.fromCharCode(0)
    expect(parseComment({ ...good, body: `a${bell}b${nul}\n\tc` })).toMatchObject({ ok: true, data: { body: 'ab\n\tc' } })
  })

  it.each([
    ['no name', { name: ' ' }, 'Please enter your name.'],
    ['a one-letter name', { name: 'A' }, 'Please enter your name.'],
    ['a name that is too long', { name: 'x'.repeat(121) }, 'That name is too long.'],
    ['no words', { body: '  \n ' }, 'Please write your comment.'],
    ['too many words', { body: 'x'.repeat(COMMENT_MAX + 1) }, `Please keep a comment under ${COMMENT_MAX} characters.`],
    ['a token of the wrong shape', { token: 'nope' }, 'This link is not valid.'],
  ])('refuses %s, in words the client can act on', (_label, over, error) => {
    expect(parseComment({ ...good, ...over })).toEqual({ ok: false, error })
  })

  it.each([
    ['a version that is not a number', { version: '3' }],
    ['version zero', { version: 0 }],
    ['a pin that does not parse', { pin: { ...pin, x: 7 } }],
    ['a pin that is not an object', { pin: 'top left' }],
    ['a body that is not text', { body: { toString: () => 'x' } }],
    ['a name that is not text', { name: ['Anita'] }],
  ])('refuses %s without saying how', (_label, over) => {
    expect(parseComment({ ...good, ...over })).toEqual({ ok: false, error: 'That could not be sent. Reload the page and try again.' })
  })

  it('refuses nothing at all', () => {
    for (const input of [null, undefined, 'x', 4, []]) expect(parseComment(input).ok).toBe(false)
  })
})

describe('parseFrameMessage: what the design\'s frame may say', () => {
  const from = (message: Record<string, unknown>) => parseFrameMessage({ cirqle: FRAME_MARK, ...message })

  it('reads the four things the frame script says', () => {
    expect(from({ type: 'ready', page: 'about/index.html', width: 1439.6 })).toEqual({ type: 'ready', page: 'about/index.html', width: 1440 })
    expect(from({ type: 'place', pin })).toEqual({ type: 'place', pin: { ...pin, y: 1280 } })
    expect(from({ type: 'open', n: 4 })).toEqual({ type: 'open', n: 4 })
    expect(from({ type: 'cancel', extra: 'ignored' })).toEqual({ type: 'cancel' })
  })

  it('is null for anything else, however it is dressed', () => {
    for (const data of [
      null, undefined, 'ready', 7, [], {}, { type: 'ready', page: 'index.html', width: 1000 }, { cirqle: VIEWER_MARK, type: 'cancel' },
      { cirqle: FRAME_MARK }, { cirqle: FRAME_MARK, type: 'navigate', url: 'https://evil.example' }, { cirqle: FRAME_MARK, type: 'state', mode: true },
    ]) expect(parseFrameMessage(data), JSON.stringify(data)).toBeNull()
    expect(from({ type: 'ready', page: '../x.html', width: 1000 })).toBeNull()
    expect(from({ type: 'ready', page: 'index.html', width: 'wide' })).toBeNull()
    expect(from({ type: 'ready', page: 'index.html', width: Number.NaN })).toBeNull()
    expect(from({ type: 'ready', page: 'index.html', width: 0 })).toBeNull()
    expect(from({ type: 'open', n: 1.5 })).toBeNull()
    expect(from({ type: 'open', n: 0 })).toBeNull()
    expect(from({ type: 'open', n: '1' })).toBeNull()
    expect(from({ type: 'open', n: 1e9 })).toBeNull()
    expect(from({ type: 'place' })).toBeNull()
    expect(from({ type: 'place', pin: { ...pin, anchor: 'a[href]' } })).toBeNull()
    expect(from({ type: 'place', pin: { ...pin, page: 'https://evil.example/' } })).toBeNull()
  })

  it('never hands back a field it did not check', () => {
    const out = from({ type: 'place', pin: { ...pin, body: 'injected words', name: 'Mallory', html: '<b>x</b>', __proto__: { admin: true } }, body: 'x' })
    expect(out).toEqual({ type: 'place', pin: { ...pin, y: 1280 } })
    expect(Object.keys((out as { pin: object }).pin).sort()).toEqual(['anchor', 'ax', 'ay', 'near', 'page', 'width', 'x', 'y'])
  })
})

describe('what the frame is told about a pin', () => {
  it('is a number, a place and a colour, and nothing that could carry words', () => {
    const told = framePin(7, { x: 0.4, y: 900, width: 390, anchor: '#wa', ax: 0.5, ay: 0.5 }, 'done')
    expect(told).toEqual({ n: 7, x: 0.4, y: 900, w: 390, a: '#wa', ax: 0.5, ay: 0.5, s: 'done' })
    for (const value of Object.values(told)) expect(typeof value === 'number' || value === '#wa' || value === 'done').toBe(true)
  })
})

describe('reading a stored comment back', () => {
  const row = {
    number: 4, author_name: 'Anita', body: 'Bigger', created_at: '2026-12-03T10:00:00Z', resolved_at: null,
    page: 'index.html', pin_x: 0.25, pin_y: 640, frame_width: 390, anchor: '#wa', anchor_x: 0.5, anchor_y: 0.5,
  }

  it('gives the viewer a number, the words, and the pin', () => {
    expect(publicComment(row)).toEqual({
      n: 4, name: 'Anita', body: 'Bigger', at: '2026-12-03T10:00:00Z', done: false,
      pin: { page: 'index.html', x: 0.25, y: 640, width: 390, anchor: '#wa', ax: 0.5, ay: 0.5 },
    })
    expect(publicComment({ ...row, resolved_at: '2026-12-04T00:00:00Z' }).done).toBe(true)
  })

  it('has no pin for a comment about the whole design', () => {
    expect(pinFromRow({ ...row, page: null, pin_x: null, pin_y: null, frame_width: null, anchor: null, anchor_x: null, anchor_y: null })).toBeNull()
  })

  it('shows no pin, rather than a wrong one, for a row that does not read as one', () => {
    expect(pinFromRow({ ...row, page: '../x.html' })).toBeNull()
    expect(pinFromRow({ ...row, pin_x: 4 })).toBeNull()
    expect(pinFromRow({ ...row, frame_width: null })).toBeNull()
    // A stored anchor of another shape is dropped; the spot on the page is kept.
    expect(pinFromRow({ ...row, anchor: 'body *' })).toBeNull()
  })

  it('reads numbers the database sent as text', () => {
    expect(pinFromRow({ ...row, pin_x: '0.25', pin_y: '640', frame_width: '390', anchor_x: '0.5', anchor_y: '0.5' })).toMatchObject({ x: 0.25, y: 640, width: 390, ax: 0.5 })
  })
})

describe('small things', () => {
  it('names the kind of screen a width belongs to', () => {
    expect([320, 390, 599].map(viewLabel)).toEqual(['Phone', 'Phone', 'Phone'])
    expect([600, 820, 1023].map(viewLabel)).toEqual(['Tablet', 'Tablet', 'Tablet'])
    expect([1024, 1440, 2560].map(viewLabel)).toEqual(['Desktop', 'Desktop', 'Desktop'])
  })

  it('writes the notification staff get', () => {
    expect(commentNotice({ clientName: 'Sea Star', title: 'Website', version: 2, who: 'Anita', body: 'Make it\n  green' })).toEqual({
      title: 'New comment · Sea Star', message: 'Website · Version 2 · Anita: Make it green',
    })
    const long = commentNotice({ clientName: 'C'.repeat(300), title: 'T', version: 1, who: 'A', body: 'x'.repeat(3000) })
    expect(long.title.length).toBeLessThanOrEqual(120)
    expect(long.message.length).toBeLessThanOrEqual(400)
  })
})
