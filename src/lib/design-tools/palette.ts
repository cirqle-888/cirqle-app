/**
 * Design Tools → Colours: the main colours of a picture, and colours that go
 * with one colour. Pure functions over plain pixel arrays, so they run the same
 * in the browser (on canvas pixels) and in tests.
 */

export type Rgb = [number, number, number]

export const toHex = ([r, g, b]: Rgb) =>
  '#' + [r, g, b].map(v => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join('').toUpperCase()

export function fromHex(hex: string): Rgb | null {
  const m = hex.trim().replace(/^#/, '')
  const full = m.length === 3 ? m.split('').map(c => c + c).join('') : m
  if (!/^[0-9a-f]{6}$/i.test(full)) return null
  return [parseInt(full.slice(0, 2), 16), parseInt(full.slice(2, 4), 16), parseInt(full.slice(4, 6), 16)]
}

/** WCAG relative luminance, 0 (black) to 1 (white). */
export function luminance([r, g, b]: Rgb): number {
  const ch = (v: number) => {
    const s = v / 255
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * ch(r) + 0.7152 * ch(g) + 0.0722 * ch(b)
}

/** Black or white, whichever reads better on this colour. */
export const textOn = (c: Rgb) => (luminance(c) > 0.4 ? '#000000' : '#FFFFFF')

export function rgbToHsl([r, g, b]: Rgb): [number, number, number] {
  const R = r / 255, G = g / 255, B = b / 255
  const max = Math.max(R, G, B), min = Math.min(R, G, B)
  const l = (max + min) / 2
  if (max === min) return [0, 0, l]
  const d = max - min
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min)
  let h = max === R ? (G - B) / d + (G < B ? 6 : 0) : max === G ? (B - R) / d + 2 : (R - G) / d + 4
  h *= 60
  return [h, s, l]
}

export function hslToRgb([h, s, l]: [number, number, number]): Rgb {
  const hh = ((h % 360) + 360) % 360 / 360
  if (s === 0) return [l * 255, l * 255, l * 255].map(Math.round) as Rgb
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s
  const p = 2 * l - q
  const f = (t: number) => {
    if (t < 0) t += 1
    if (t > 1) t -= 1
    if (t < 1 / 6) return p + (q - p) * 6 * t
    if (t < 1 / 2) return q
    if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6
    return p
  }
  return [Math.round(f(hh + 1 / 3) * 255), Math.round(f(hh) * 255), Math.round(f(hh - 1 / 3) * 255)]
}

const dist2 = (a: Rgb, b: Rgb) => (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2

export interface Swatch { hex: string; rgb: Rgb; share: number }

/**
 * The main colours of a picture: k-means over its pixels (RGBA, as canvas
 * gives them). Nearly transparent pixels are skipped, so a logo on a
 * transparent background gives the logo's colours. Seeds are spread by
 * k-means++ with a fixed pseudo-random sequence, so the same picture always
 * gives the same answer. Largest share first; near-duplicates merged.
 */
export function dominantColours(pixels: ArrayLike<number>, k = 6, maxSamples = 6000): Swatch[] {
  const pts: Rgb[] = []
  const total = Math.floor(pixels.length / 4)
  const step = Math.max(1, Math.floor(total / maxSamples))
  for (let i = 0; i < total; i += step) {
    const o = i * 4
    if (pixels[o + 3] < 128) continue
    pts.push([pixels[o], pixels[o + 1], pixels[o + 2]])
  }
  if (!pts.length) return []
  let seed = 12345
  const rand = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646
  const centres: Rgb[] = [pts[Math.floor(rand() * pts.length)]]
  while (centres.length < Math.min(k, pts.length)) {
    const d = pts.map(p => Math.min(...centres.map(c => dist2(p, c))))
    const sum = d.reduce((a, b) => a + b, 0)
    if (sum === 0) break
    let r = rand() * sum
    let idx = 0
    while (idx < d.length - 1 && (r -= d[idx]) > 0) idx++
    centres.push(pts[idx])
  }
  const assign = new Array<number>(pts.length).fill(0)
  for (let iter = 0; iter < 12; iter++) {
    const sums = centres.map(() => [0, 0, 0, 0])
    pts.forEach((p, i) => {
      let best = 0, bd = Infinity
      centres.forEach((c, j) => { const dd = dist2(p, c); if (dd < bd) { bd = dd; best = j } })
      assign[i] = best
      const s = sums[best]; s[0] += p[0]; s[1] += p[1]; s[2] += p[2]; s[3]++
    })
    centres.forEach((_, j) => { const s = sums[j]; if (s[3]) centres[j] = [s[0] / s[3], s[1] / s[3], s[2] / s[3]] })
  }
  const counts = centres.map(() => 0)
  assign.forEach(a => counts[a]++)
  const out: { rgb: Rgb; n: number }[] = []
  centres
    .map((c, j) => ({ rgb: c.map(Math.round) as Rgb, n: counts[j] }))
    .filter(x => x.n > 0)
    .sort((a, b) => b.n - a.n)
    .forEach(x => {
      const near = out.find(o => dist2(o.rgb, x.rgb) < 18 * 18)
      if (near) near.n += x.n
      else out.push({ ...x })
    })
  return out.map(x => ({ hex: toHex(x.rgb), rgb: x.rgb, share: x.n / pts.length }))
}

export interface Harmony { name: string; colours: string[] }

/** Colours that go with one colour: the classic colour-wheel sets, plus lighter and darker steps. */
export function harmonies(hex: string): Harmony[] {
  const rgb = fromHex(hex)
  if (!rgb) return []
  const [h, s, l] = rgbToHsl(rgb)
  const at = (dh: number, ll = l, ss = s) => toHex(hslToRgb([h + dh, ss, Math.max(0, Math.min(1, ll))]))
  return [
    { name: 'Opposite (complementary)', colours: [toHex(rgb), at(180)] },
    { name: 'Neighbours (analogous)', colours: [at(-30), toHex(rgb), at(30)] },
    { name: 'Three-way (triadic)', colours: [toHex(rgb), at(120), at(240)] },
    { name: 'Split opposite', colours: [toHex(rgb), at(150), at(210)] },
    { name: 'Lighter and darker', colours: [at(0, l + 0.3), at(0, l + 0.15), toHex(rgb), at(0, l - 0.15), at(0, l - 0.3)] },
  ]
}
