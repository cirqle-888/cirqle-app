// Regenerate the app and PWA icons from the master brand mark.
// Run from the repo root:  node mobile/scripts/generate-icons.mjs
// Uses `sharp` (a Next.js dependency). Source of truth: desktop/assets/icon.png
// (1024² Cirqle mark on a white disc with a hairline dark rim). Outputs are
// committed; rerun after a brand change. This only writes image files.
//
// The icons use the MARK alone, lifted off the disc. The disc and its rim are
// the desktop icon's own shape. On a phone the launcher draws the shape
// (circle, squircle, rounded square), so a disc inside it showed as a circle
// inside the shape with a thin ring at its edge. On Android the rim sat right
// at the edge of the round mask. Now:
//   · adaptive icon: a plain white background layer, and the mark alone on
//     the foreground layer, inside the 66dp safe zone so no mask clips it;
//   · icon-only (legacy Android launchers, iOS) and the PWA / apple icons:
//     the mark on a full white square, no ring.
// The splash keeps the white disc (it reads as a badge on the dark splash);
// generate-splash.mjs draws it from the same source.
import sharp from 'sharp'
import { mkdir } from 'node:fs/promises'

const SRC = 'desktop/assets/icon.png'
const WHITE = { r: 255, g: 255, b: 255, alpha: 1 }
const CLEAR = { r: 0, g: 0, b: 0, alpha: 0 }

/**
 * The mark alone, on transparent, same canvas and position as in SRC.
 * Over the white disc, white is lifted out: a pixel's alpha is how far it is
 * from white (a solid mark colour stays fully opaque), and its colour is
 * un-blended from white, so the mark looks exactly as it did on any white
 * background. Everything past the disc's rim is dropped, rim included.
 */
async function extractMark() {
  const { data, info } = await sharp(SRC).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
  const { width: W, height: H } = info
  const c = (W - 1) / 2
  const rim = 0.96 * (W / 2)          // the rim is the outermost ~1px; the mark ends well inside
  const out = Buffer.alloc(W * H * 4)
  let reach = 0                        // farthest solid mark pixel from the centre
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 4
      const d = Math.hypot(x - c, y - c)
      if (data[i + 3] === 0 || d > rim) continue
      const ink = Math.max(255 - data[i], 255 - data[i + 1], 255 - data[i + 2])
      const a = Math.min(1, ink / 160)
      if (a <= 0) continue
      const unblend = v => Math.max(0, Math.min(255, Math.round(255 - (255 - v) / a)))
      out[i] = unblend(data[i]); out[i + 1] = unblend(data[i + 1]); out[i + 2] = unblend(data[i + 2])
      out[i + 3] = Math.round(a * data[i + 3])
      if (ink > 100) reach = Math.max(reach, d)
    }
  }
  const png = await sharp(out, { raw: { width: W, height: H, channels: 4 } }).png().toBuffer()
  return { png, size: W, reach }
}

const mark = await extractMark()

/**
 * The mark on a `size` square of `bg`, scaled about its own centre so its
 * farthest point sits `reach` × size from the middle (the design's balance —
 * the Q centred, the arrow below right — is kept).
 */
async function place(size, bg, reach, out) {
  const scaled = Math.round(mark.size * (reach * size) / mark.reach)
  const logo = await sharp(mark.png).resize(scaled, scaled).png().toBuffer()
  // A mark canvas larger than the icon is cropped back to it, centred.
  const fitted = scaled > size
    ? await sharp(logo).extract({ left: Math.floor((scaled - size) / 2), top: Math.floor((scaled - size) / 2), width: size, height: size }).png().toBuffer()
    : logo
  await sharp({ create: { width: size, height: size, channels: 4, background: bg } })
    .composite([{ input: fitted, gravity: 'centre' }])
    .png().toFile(out)
  return out
}

await mkdir('public/icons', { recursive: true })
await mkdir('mobile/assets', { recursive: true })

const made = []
// PWA icons (app/manifest.ts) and the iOS home-screen icon: the mark on white,
// the same size the disc version showed it at.
made.push(await place(192, WHITE, 0.395, 'public/icons/icon-192.png'))
made.push(await place(512, WHITE, 0.395, 'public/icons/icon-512.png'))
// Maskable: inside the 40% safe-zone radius, so no launcher mask clips it.
made.push(await place(512, WHITE, 0.31, 'public/icons/maskable-512.png'))
made.push(await place(180, WHITE, 0.395, 'src/app/apple-icon.png'))

// @capacitor/assets sources (fanned out into android/ and ios/ at build time).
// Legacy and iOS icon: the mark on a full white square.
made.push(await place(1024, WHITE, 0.395, 'mobile/assets/icon-only.png'))
// Adaptive icon: 108dp canvas, launcher shows the middle 72dp, the safe zone
// is a 66dp circle (radius 0.306). 0.283 keeps the mark at the size the app
// already showed it, with room to spare.
made.push(await place(1024, CLEAR, 0.283, 'mobile/assets/icon-foreground.png'))
await sharp({ create: { width: 1024, height: 1024, channels: 4, background: WHITE } }).png().toFile('mobile/assets/icon-background.png')
made.push('mobile/assets/icon-background.png')

for (const f of made) {
  const m = await sharp(f).metadata()
  console.log(`  ${f}  ${m.width}x${m.height}`)
}
console.log('done:', made.length, 'files (splash: node mobile/scripts/generate-splash.mjs)')
