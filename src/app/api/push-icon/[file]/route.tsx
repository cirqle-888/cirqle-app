import fs from 'fs'
import path from 'path'
import { ImageResponse } from 'next/og'
import { readPushIcon, type PushIconSpec } from '@/lib/push/icon'
import { isPresetAvatar, uploadedAvatarOwner } from '@/lib/avatars/rules'
import { getReportFonts } from '@/lib/reporting/layouts/fonts'

/**
 * The picture on a chat notification: the sender's picture (or the room's
 * tile) in a circle, with the Cirqle mark in the corner.
 *
 * Open to anyone holding the address, because a phone draws the notification
 * with no sign-in. What it will draw is fixed by the signed token in the
 * address (lib/push/icon.ts): it fetches nothing but a person's own uploaded
 * photo from this app's public storage, and shows no name.
 */

const SIZE = 192
const BADGE = 72
const PHOTO_MAX_BYTES = 2 * 1024 * 1024

// Same pairs as EmployeeAvatar (a client component, so they cannot be imported here).
const TILE_COLORS: [string, string][] = [
  ['#7c3aed', '#a855f7'], ['#3730a3', '#6d28d9'], ['#1d4ed8', '#7c3aed'], ['#0284c7', '#7c3aed'],
  ['#c026d3', '#7c3aed'], ['#e11d48', '#9333ea'], ['#a21caf', '#6d28d9'], ['#7c3aed', '#db2777'],
]
const PRESET_COLORS: [string, string][] = [
  ['#7c3aed', '#4f1dcc'], ['#3730a3', '#6d28d9'], ['#1d4ed8', '#6d28d9'], ['#0284c7', '#7c3aed'],
  ['#c026d3', '#7c3aed'], ['#e11d48', '#9333ea'], ['#a21caf', '#6d28d9'], ['#7c3aed', '#db2777'],
]

let badgeCache: string | null | undefined
function badgeDataUrl(): string | null {
  if (badgeCache !== undefined) return badgeCache
  try {
    const png = fs.readFileSync(path.join(process.cwd(), 'public/icons/icon-192.png'))
    badgeCache = `data:image/png;base64,${png.toString('base64')}`
  } catch {
    badgeCache = null
  }
  return badgeCache
}

/**
 * A person's uploaded photo as a PNG the drawing library can read (it cannot
 * read WebP, which is what the app stores). Null on any failure: the lettered
 * tile is drawn instead.
 */
async function photoDataUrl(address: string): Promise<string | null> {
  // Only a photo in a person's own folder of this app's storage is ever fetched.
  if (!uploadedAvatarOwner(address, process.env.NEXT_PUBLIC_SUPABASE_URL)) return null
  try {
    const res = await fetch(address, { signal: AbortSignal.timeout(4000), redirect: 'error' })
    if (!res.ok) return null
    const bytes = Buffer.from(await res.arrayBuffer())
    if (bytes.length === 0 || bytes.length > PHOTO_MAX_BYTES) return null
    const { default: sharp } = await import('sharp')
    const png = await sharp(bytes).rotate().resize(SIZE, SIZE, { fit: 'cover' }).png().toBuffer()
    return `data:image/png;base64,${png.toString('base64')}`
  } catch {
    return null
  }
}

function Tile({ spec, photo, badge }: { spec: PushIconSpec; photo: string | null; badge: string | null }) {
  const preset = !photo && isPresetAvatar(spec.a) ? Number(spec.a.slice(-1)) - 1 : -1
  const [from, to] = preset >= 0 ? PRESET_COLORS[preset] : TILE_COLORS[spec.c] ?? TILE_COLORS[0]
  return (
    <div style={{ display: 'flex', position: 'relative', width: SIZE, height: SIZE }}>
      {photo ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={photo} width={SIZE} height={SIZE} alt="" style={{ borderRadius: SIZE / 2 }} />
      ) : (
        <div
          style={{
            display: 'flex', alignItems: 'center', justifyContent: 'center',
            width: SIZE, height: SIZE, borderRadius: SIZE / 2, overflow: 'hidden',
            backgroundImage: `linear-gradient(135deg, ${from}, ${to})`,
            color: '#ffffff', fontSize: 84, fontWeight: 700,
          }}
        >
          {preset >= 0 ? (
            <svg width={SIZE} height={SIZE} viewBox="0 0 80 80">
              <circle cx="40" cy="30" r="14" fill="rgba(255,255,255,0.88)" />
              <path d="M16 74 C16 56 30 52 40 52 C50 52 64 56 64 74 Z" fill="rgba(255,255,255,0.88)" />
            </svg>
          ) : spec.l}
        </div>
      )}
      {badge && (
        <div
          style={{
            display: 'flex', position: 'absolute', right: 0, bottom: 0,
            width: BADGE, height: BADGE, borderRadius: BADGE / 2,
            backgroundColor: '#ffffff', alignItems: 'center', justifyContent: 'center',
          }}
        >
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={badge} width={BADGE - 8} height={BADGE - 8} alt="" style={{ borderRadius: (BADGE - 8) / 2 }} />
        </div>
      )}
    </div>
  )
}

export async function GET(_req: Request, { params }: { params: Promise<{ file: string }> }) {
  const { file } = await params
  const spec = file.endsWith('.png') ? readPushIcon(file.slice(0, -4)) : null
  if (!spec) return new Response('Not found', { status: 404 })

  const photo = spec.a && !isPresetAvatar(spec.a) ? await photoDataUrl(spec.a) : null
  return new ImageResponse(<Tile spec={spec} photo={photo} badge={badgeDataUrl()} />, {
    width: SIZE,
    height: SIZE,
    fonts: getReportFonts(),
    headers: {
      // The address changes when the picture does, so a copy can be kept. A
      // day, not for ever: a photo that failed to load once should get another go.
      'cache-control': 'public, max-age=86400',
      'x-content-type-options': 'nosniff',
    },
  })
}
