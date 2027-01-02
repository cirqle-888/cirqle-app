/**
 * Chat pictures on their way to Instagram and Facebook.
 *
 * Chat keeps a picture as WebP; Instagram's publishing API takes JPEG only
 * and Facebook Page photos take JPEG, BMP, PNG, GIF or TIFF. These tests use
 * real picture bytes (made here with the image library, never a real design)
 * and a fake Meta that fetches each link and refuses what Meta's
 * documentation says it refuses. They prove the conversion and the order of
 * the dispatcher's steps; they do not prove what the real Meta accepts.
 */

import { describe, expect, it } from 'vitest'
import sharp from 'sharp'
import { runDispatch } from './dispatch'
import { feedShape, placementOptions } from './capabilities'
import { publishableMedia } from './resolve'
import {
  MEDIA_GONE, PICTURE_UNREADABLE, PUBLISH_PICTURE, STORAGE_TROUBLE,
  makePublishCopy, planPublishCopy, preparePicture, publishCopyPath, type PictureFacts,
} from './rendition'
import { saveBatch } from './service'
import { memoryFiles, memorySigner, pathOfSignedUrl } from './testing/memory'
import { APPROVED_AT, APPROVER, KERALA, key, world } from './testing/fixtures'
import type { MediaRef } from './types'

// ── Picture bytes ────────────────────────────────────────────────────────────
type Fmt = 'webp' | 'jpeg' | 'png' | 'tiff'
async function picture(format: Fmt, width: number, height: number, opts: { noise?: boolean; alpha?: boolean } = {}): Promise<Buffer> {
  const base = opts.noise
    ? sharp({ create: { width, height, channels: 3, noise: { type: 'gaussian', mean: 128, sigma: 70 } } })
    : sharp({ create: { width, height, channels: opts.alpha ? 4 : 3, background: opts.alpha ? { r: 200, g: 30, b: 30, alpha: 0 } : { r: 200, g: 30, b: 30 } } })
  if (format === 'webp') return base.webp({ quality: 80 }).toBuffer()
  if (format === 'png') return base.png().toBuffer()
  if (format === 'tiff') return base.tiff().toBuffer()
  return base.jpeg({ quality: 85 }).toBuffer()
}
const facts = (over: Partial<PictureFacts> = {}): PictureFacts => ({ format: 'jpeg', width: 1080, height: 1350, bytes: 300_000, turned: false, space: 'srgb', hasProfile: false, ...over })
const ref = (over: Partial<MediaRef> = {}): MediaRef => ({ attachmentId: 'att-1', storagePath: 'conv-1/a/poster.webp', kind: 'image', mime: 'image/webp', width: 1280, height: 1600, sizeBytes: 90_000, ...over })

describe('what the copy for Meta looks like', () => {
  it('a plain JPEG of a size both take goes as it is', () => {
    expect(planPublishCopy(facts())).toEqual({ asIs: true, width: 1080, height: 1350 })
  })

  it('anything else is copied: another type, turned, own colour profile, CMYK, too many bytes', () => {
    for (const over of [{ format: 'webp' }, { format: 'png' }, { turned: true }, { hasProfile: true }, { space: 'cmyk' }, { bytes: PUBLISH_PICTURE.maxBytes + 1 }] as Partial<PictureFacts>[]) {
      expect(planPublishCopy(facts(over)).asIs, JSON.stringify(over)).toBe(false)
    }
  })

  it('a large picture is scaled to 2048 on its long side', () => {
    expect(planPublishCopy(facts({ width: 6000, height: 3000 }))).toEqual({ asIs: false, width: 2048, height: 1024 })
    expect(planPublishCopy(facts({ width: 3000, height: 3000 }))).toEqual({ asIs: false, width: 2048, height: 2048 })
    // 4:5 at 2048 high would be 1638.4 wide: the whole number chosen stays inside 4:5.
    const p = planPublishCopy(facts({ width: 4000, height: 5000 }))
    expect(p).toEqual({ asIs: false, width: 1638, height: 2047 })
    expect(feedShape(p.width, p.height)).toBe('ok')
  })

  it('a 4:5 design that rounding left a hair too tall is fitted, not refused and not cut', () => {
    expect(feedShape(1279, 1600)).toBe('near')
    const plan = planPublishCopy(facts({ format: 'webp', width: 1279, height: 1600 }))
    expect(plan).toEqual({ asIs: false, width: 1279, height: 1598 })
    expect(feedShape(plan.width, plan.height)).toBe('ok')
    // The usual "1.91:1" size is a hair wider than 1.91.
    expect(feedShape(1200, 628)).toBe('near')
    expect(planPublishCopy(facts({ width: 1200, height: 628 }))).toEqual({ asIs: false, width: 1199, height: 628 })
    expect(feedShape(1199, 628)).toBe('ok')
  })

  it('a shape far outside the feed range is left as it is: it is refused there, never cropped or squeezed', () => {
    expect(planPublishCopy(facts({ width: 1080, height: 1920 }))).toEqual({ asIs: true, width: 1080, height: 1920 })
    expect(planPublishCopy(facts({ width: 1080, height: 1366 }))).toEqual({ asIs: true, width: 1080, height: 1366 })
    expect(feedShape(1080, 1920)).toBe('too_tall')
    expect(feedShape(1080, 1366)).toBe('too_tall')
    expect(feedShape(2400, 800)).toBe('too_wide')
    expect(feedShape(1080, 1350)).toBe('ok')
    expect(feedShape(1200, 630)).toBe('ok')
    expect(feedShape(null, 1350)).toBe('unknown')
  })

  it('every whole-number size near 4:5 and 1.91:1 ends inside the range, changed by under 1%', () => {
    for (let w = 320; w <= 4096; w += 7) {
      for (const h of [Math.round(w / 0.8) - 1, Math.round(w / 0.8), Math.round(w / 0.8) + 1, Math.round(w / 0.8) + 9, Math.round(w / 1.91) - 2, Math.round(w / 1.91), Math.round(w / 1.91) + 1]) {
        if (h < 1) continue
        const plan = planPublishCopy(facts({ width: w, height: h }))
        const before = feedShape(w, h)
        if (before === 'ok' || before === 'near') {
          expect(feedShape(plan.width, plan.height), `${w}x${h} → ${plan.width}x${plan.height}`).toBe('ok')
          const drift = Math.abs(plan.width / plan.height / (w / h) - 1)
          expect(drift, `${w}x${h} → ${plan.width}x${plan.height}`).toBeLessThan(0.0125)
        }
        expect(Math.max(plan.width, plan.height)).toBeLessThanOrEqual(2048)
      }
    }
  })
})

describe('making the copy from real bytes', () => {
  it('a WebP chat picture becomes a plain sRGB JPEG of the same size', async () => {
    const copy = await makePublishCopy(await picture('webp', 1280, 1600))
    expect(copy.ok && !copy.asIs).toBe(true)
    if (!copy.ok || copy.asIs) return
    const m = await sharp(copy.data).metadata()
    expect(m).toMatchObject({ format: 'jpeg', width: 1280, height: 1600, space: 'srgb', isProgressive: false, chromaSubsampling: '4:4:4' })
    expect(m.icc).toBeUndefined()
    expect(copy).toMatchObject({ width: 1280, height: 1600, bytes: copy.data.length })
    expect(copy.bytes).toBeLessThanOrEqual(PUBLISH_PICTURE.maxBytes)
  })

  it('a JPEG both take is not touched', async () => {
    const jpeg = await picture('jpeg', 1080, 1350)
    expect(await makePublishCopy(jpeg)).toEqual({ ok: true, asIs: true, width: 1080, height: 1350, bytes: jpeg.length })
  })

  it('see-through parts of a PNG come out white, not black', async () => {
    const copy = await makePublishCopy(await picture('png', 400, 500, { alpha: true }))
    expect(copy.ok && !copy.asIs).toBe(true)
    if (!copy.ok || copy.asIs) return
    const { data, info } = await sharp(copy.data).raw().toBuffer({ resolveWithObject: true })
    expect(info.channels).toBe(3)
    expect([data[0], data[1], data[2]].every(v => v >= 250)).toBe(true)
  })

  it('a picture stored turned is sent upright, with no note left to turn it again', async () => {
    const turned = await sharp({ create: { width: 1600, height: 1200, channels: 3, background: '#2a6' } }).withMetadata({ orientation: 6 }).jpeg().toBuffer()
    const copy = await makePublishCopy(turned)
    expect(copy.ok && !copy.asIs).toBe(true)
    if (!copy.ok || copy.asIs) return
    const m = await sharp(copy.data).metadata()
    expect([m.width, m.height, m.orientation]).toEqual([1200, 1600, undefined])
  })

  it('a large noisy original is scaled down and fits under 4 MB', async () => {
    const big = await picture('png', 3600, 4500, { noise: true })
    expect(big.length).toBeGreaterThan(PUBLISH_PICTURE.maxBytes)
    const copy = await makePublishCopy(big)
    expect(copy.ok && !copy.asIs).toBe(true)
    if (!copy.ok || copy.asIs) return
    expect(Math.max(copy.width, copy.height)).toBeLessThanOrEqual(PUBLISH_PICTURE.maxEdge)
    expect(copy.bytes).toBeLessThanOrEqual(PUBLISH_PICTURE.maxBytes)
    expect(feedShape(copy.width, copy.height)).toBe('ok')
    expect((await sharp(copy.data).metadata()).format).toBe('jpeg')
  }, 30_000)

  it('CMYK and a phone’s wide-colour profile are converted to sRGB', async () => {
    const cmyk = await sharp({ create: { width: 600, height: 600, channels: 3, background: '#c33' } }).toColourspace('cmyk').jpeg().toBuffer()
    expect((await sharp(cmyk).metadata()).space).toBe('cmyk')
    const p3 = await sharp({ create: { width: 600, height: 600, channels: 3, background: '#c33' } }).withIccProfile('p3').jpeg().toBuffer()
    expect((await sharp(p3).metadata()).icc).toBeDefined()
    for (const input of [cmyk, p3]) {
      const copy = await makePublishCopy(input)
      expect(copy.ok && !copy.asIs).toBe(true)
      if (!copy.ok || copy.asIs) continue
      const m = await sharp(copy.data).metadata()
      expect([m.format, m.space, m.channels, m.icc]).toEqual(['jpeg', 'srgb', 3, undefined])
    }
  })

  it('a TIFF original is read; a file that is no picture, or a cut-off one, is not sent', async () => {
    const tiff = await makePublishCopy(await picture('tiff', 800, 1000))
    expect(tiff.ok && !tiff.asIs && tiff.width).toBe(800)
    expect(await makePublishCopy(Buffer.from('%PDF-1.7 not a picture'))).toEqual({ ok: false, reason: 'unreadable' })
    expect(await makePublishCopy(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"/>'))).toEqual({ ok: false, reason: 'unreadable' })
    const whole = await picture('webp', 1200, 1500, { noise: true })
    expect(await makePublishCopy(whole.subarray(0, Math.floor(whole.length / 2)))).toEqual({ ok: false, reason: 'unreadable' })
  })
})

describe('preparing a stored picture', () => {
  it('the WebP chat copy gets a JPEG beside it, and the reference points there with the real facts', async () => {
    const stored = new Map([['conv-1/a/poster.webp', await picture('webp', 1280, 1600)]])
    const files = memoryFiles(stored)
    const out = await preparePicture(files, ref())
    expect(out.ok).toBe(true)
    if (!out.ok) return
    expect(out.ref).toMatchObject({ attachmentId: 'att-1', kind: 'image', mime: 'image/jpeg', storagePath: 'conv-1/a/poster.webp.publish.v1.jpg', renditionOf: 'conv-1/a/poster.webp', width: 1280, height: 1600 })
    expect(files.written).toEqual(['conv-1/a/poster.webp.publish.v1.jpg'])
    expect((await sharp(stored.get(out.ref.storagePath)!).metadata()).format).toBe('jpeg')
    expect(out.ref.sizeBytes).toBe(stored.get(out.ref.storagePath)!.length)
    // Prepared once: asking again reads nothing.
    files.reads.length = 0
    expect(await preparePicture(files, out.ref)).toEqual({ ok: true, ref: out.ref })
    expect(files.reads).toEqual([])
  })

  it('a stored JPEG is used as it is, with what the file really is in place of what the row said', async () => {
    const jpeg = await picture('jpeg', 1080, 1350)
    const files = memoryFiles(new Map([['conv-1/a/p.jpg', jpeg]]))
    const out = await preparePicture(files, ref({ storagePath: 'conv-1/a/p.jpg', mime: 'image/webp', width: 1600, height: 2000, sizeBytes: 5 }))
    expect(out).toEqual({ ok: true, ref: { attachmentId: 'att-1', kind: 'image', mime: 'image/jpeg', storagePath: 'conv-1/a/p.jpg', width: 1080, height: 1350, sizeBytes: jpeg.length, renditionOf: 'conv-1/a/p.jpg' } })
    expect(files.written).toEqual([])
  })

  it('a kept original is what is converted; the chat copy stands in only when the original cannot be read', async () => {
    const original = await picture('png', 2400, 3000)
    const chat = await picture('webp', 1280, 1600)
    const both = ref({ storagePath: 'conv-1/a/poster-original.png', fallbackPath: 'conv-1/a/poster.webp' })
    const good = await preparePicture(memoryFiles(new Map([[both.storagePath, original], [both.fallbackPath!, chat]])), both)
    expect(good.ok && good.ref).toMatchObject({ storagePath: 'conv-1/a/poster-original.png.publish.v1.jpg', renditionOf: both.storagePath, width: 1638, height: 2047 })

    // A type the server does not open (a HEIC from a phone, here just unreadable bytes).
    const heic = await preparePicture(memoryFiles(new Map([[both.storagePath, Buffer.from('ftypheic....')], [both.fallbackPath!, chat]])), both)
    expect(heic.ok && heic.ref).toMatchObject({ storagePath: 'conv-1/a/poster.webp.publish.v1.jpg', renditionOf: 'conv-1/a/poster.webp', width: 1280, height: 1600 })
    // The original was removed from storage.
    const gone = await preparePicture(memoryFiles(new Map([[both.fallbackPath!, chat]])), both)
    expect(gone.ok && gone.ref.renditionOf).toBe('conv-1/a/poster.webp')
  })

  it('says plainly when nothing usable is left', async () => {
    expect(await preparePicture(memoryFiles(new Map()), ref())).toEqual({ ok: false, error: MEDIA_GONE, retryable: false, gone: true })
    expect(await preparePicture(memoryFiles(new Map([['conv-1/a/poster.webp', Buffer.from('nope')]])), ref())).toEqual({ ok: false, error: PICTURE_UNREADABLE, retryable: false })
  })

  it('storage trouble is tried again, and is no reason to settle for the smaller copy', async () => {
    const both = ref({ storagePath: 'conv-1/a/o.png', fallbackPath: 'conv-1/a/poster.webp' })
    const stored = new Map([[both.storagePath, await picture('png', 900, 1125)], [both.fallbackPath!, await picture('webp', 720, 900)]])
    const files = memoryFiles(stored)
    files.failReads = 1
    expect(await preparePicture(files, both)).toEqual({ ok: false, error: STORAGE_TROUBLE, retryable: true })
    expect(files.reads).toEqual([both.storagePath])
    files.failWrites = 1
    expect(await preparePicture(files, both)).toEqual({ ok: false, error: STORAGE_TROUBLE, retryable: true })
    expect((await preparePicture(files, both)).ok).toBe(true)
  })

  it('a video is not touched', async () => {
    const video = ref({ kind: 'video', mime: 'video/mp4', storagePath: 'r2:conv-1/a/reel.mp4' })
    const files = memoryFiles(new Map())
    expect(await preparePicture(files, video)).toEqual({ ok: true, ref: video })
    expect(files.reads).toEqual([])
  })

  it('the copy of a large file kept in R2 goes to Supabase storage, beside where the file would be', () => {
    expect(publishCopyPath('r2:conv-1/a/huge-original.png')).toBe('conv-1/a/huge-original.png.publish.v1.jpg')
    expect(publishCopyPath('conv-1/a/poster.webp')).toBe('conv-1/a/poster.webp.publish.v1.jpg')
  })
})

describe('what the sheet offers', () => {
  const img = (width: number | null, height: number | null) => ({ kind: 'image' as const, width, height })
  const flags = { facebookPageStories: false }
  const feed = (platform: 'instagram' | 'facebook_page', w: number | null, h: number | null) => placementOptions(platform, [img(w, h)], flags).find(o => o.placement === 'feed')!

  it('a story-shaped picture cannot be an Instagram feed post, and the reason says what to do', () => {
    const o = feed('instagram', 1080, 1920)
    expect(o.ok).toBe(false)
    expect(o.reason).toBe('Instagram takes feed pictures from 4:5 (portrait) to 1.91:1 (wide). This picture is taller than 4:5, so Instagram would refuse it. Post it as a Story, or approve a 4:5 version.')
    expect(feed('instagram', 2400, 800).reason).toContain('wider than 1.91:1')
    // It can still be a Story there, and a feed post on Facebook.
    expect(placementOptions('instagram', [img(1080, 1920)], flags).find(o2 => o2.placement === 'story')!.ok).toBe(true)
    expect(feed('facebook_page', 1080, 1920).ok).toBe(true)
  })

  it('4:5, square, wide, a rounding slip and an unknown size are all offered', () => {
    for (const [w, h] of [[1080, 1350], [1080, 1080], [1200, 628], [1279, 1600], [null, null]] as [number | null, number | null][]) {
      expect(feed('instagram', w, h).ok, `${w}x${h}`).toBe(true)
    }
  })

  it('one picture of the wrong shape stops an Instagram carousel, not a Facebook one', () => {
    const media = [img(1080, 1350), img(1080, 1920), img(1080, 1350)]
    const ig = placementOptions('instagram', media, flags).find(o => o.placement === 'carousel')!
    expect(ig.ok).toBe(false)
    expect(ig.reason).toContain('One of these pictures is taller than 4:5')
    expect(placementOptions('facebook_page', media, flags).find(o => o.placement === 'carousel')!.ok).toBe(true)
    expect(placementOptions('instagram', [img(1080, 1350), img(1080, 1080)], flags).find(o => o.placement === 'carousel')!.ok).toBe(true)
  })

  it('an approved picture with a kept original carries its chat copy as the stand-in', () => {
    const { media } = publishableMedia([
      { id: 'a1', message_id: 'm', storage_path: 'c/a/p.webp', original_storage_path: 'c/a/p-original.png', file_name: 'p.png', mime_type: 'image/webp', size_bytes: 90_000, original_size_bytes: 2_000_000, width: 1280, height: 1600 },
      { id: 'a2', message_id: 'm', storage_path: 'c/a/q.webp', original_storage_path: null, file_name: 'q.jpg', mime_type: 'image/webp', size_bytes: 80_000, width: 1280, height: 1600 },
      { id: 'a3', message_id: 'm', storage_path: 'r2:c/a/v.mp4', original_storage_path: null, file_name: 'v.mp4', mime_type: 'video/mp4', size_bytes: 9_000_000 },
    ])
    expect(media.map(m => [m.storagePath, m.fallbackPath])).toEqual([['c/a/p-original.png', 'c/a/p.webp'], ['c/a/q.webp', null], ['r2:c/a/v.mp4', null]])
  })
})

// ── The dispatcher, with real bytes and a Meta that checks them ─────────────
const MSG = 'msg-pic'
const CONV = 'conv-pic'

async function pictureWorld(pictures: { name: string; chat: Buffer; chatSize: [number, number]; original?: Buffer }[]) {
  const w = world()
  const stored = new Map<string, Buffer>()
  const attachments = pictures.map((p, i) => {
    const storage_path = `${CONV}/${i}/${p.name}.webp`
    const original_storage_path = p.original ? `${CONV}/${i}/${p.name}-original` : null
    stored.set(storage_path, p.chat)
    if (p.original && original_storage_path) stored.set(original_storage_path, p.original)
    // What chat records: always the chat copy's type and size, whatever the original is.
    return { id: `att-pic-${i}`, message_id: MSG, storage_path, original_storage_path, file_name: `${p.name}.png`, mime_type: 'image/webp', size_bytes: p.chat.length, original_size_bytes: p.original?.length ?? null, width: p.chatSize[0], height: p.chatSize[1] }
  })
  w.db.messages.set(MSG, { id: MSG, conversation_id: CONV, sender_id: 'emp-designer', metadata: { decision: { status: 'approved', at: APPROVED_AT, byId: APPROVER.employeeId, byCqid: 'CQ-APPR' } }, deleted_at: null })
  w.db.contexts.set(MSG, {
    conversation: { id: CONV, type: 'client', client_id: KERALA.clientId, task_id: null, request_id: null, plan_item_id: null },
    attachments, workClientId: null, roomTaskClientId: null, roomRequestClientId: null, planItem: null,
  } as never)
  w.db.members.add(`${CONV}:${APPROVER.employeeId}`)
  w.meta.fileAt = url => stored.get(pathOfSignedUrl(url))
  w.meta.processingPolls = 0
  const files = memoryFiles(stored)
  const missing = new Set<string>()
  const signer = memorySigner(missing, files)
  const tick = (s = signer) => runDispatch({ store: w.store, adapter: w.adapter, signer: s, now: w.clock.now, owner: 'worker-a', flags: w.flags })
  const run = async (s = signer, rounds = 5) => { for (let i = 0; i < rounds; i++) { await tick(s); w.clock.advance(30_000) } }
  const publish = (targets: { accountId: string; placement: 'feed' | 'story' | 'carousel' }[], extra: { fit?: Record<string, number>; altText?: string } = {}) => saveBatch(w.repo, APPROVER, 'publish_now', {
    messageId: MSG, approvalAt: APPROVED_AT, commandKey: key(),
    choice: { targets, at: null, timezone: 'Asia/Kolkata', caption: 'New stock is in.', hashtags: '', ...extra },
  }, { now: w.clock.now(), flags: w.flags })
  const posts = () => [...w.db.posts.values()]
  const linksSent = () => w.meta.calls.filter(c => c.method === 'POST').flatMap(c => [c.body?.image_url, c.body?.url]).filter(Boolean).map(u => pathOfSignedUrl(String(u)))
  return { ...w, stored, files, missing, signer, tick, run, publish, posts, linksSent }
}

describe('a chat picture posted to Instagram and Facebook', () => {
  const both = [{ accountId: KERALA.ig, placement: 'feed' as const }, { accountId: KERALA.fb, placement: 'feed' as const }]

  it('sent as it is stored, the WebP is refused by both (what happened before)', async () => {
    const w = await pictureWorld([{ name: 'poster', chat: await picture('webp', 1280, 1600), chatSize: [1280, 1600] }])
    expect((await w.publish(both)).ok).toBe(true)
    await w.run(memorySigner()) // no preparation: the stored file is linked as it is
    expect(w.posts().map(p => p.status)).toEqual(['failed', 'failed'])
    expect(w.posts().map(p => p.publish_error).sort()).toEqual([
      'Only photo or video can be accepted as media type.',
      'Your photos couldn\'t be uploaded. Photos should be less than 4 MB and saved as JPG, PNG, GIF or TIFF files.',
    ])
    expect(w.meta.published).toHaveLength(0)
  })

  it('goes out as a JPEG on both, made once per destination and remembered on the delivery', async () => {
    const w = await pictureWorld([{ name: 'poster', chat: await picture('webp', 1280, 1600), chatSize: [1280, 1600] }])
    expect((await w.publish(both)).ok).toBe(true)
    await w.run()
    expect(w.posts().map(p => [p.status, p.publish_error])).toEqual([['published', null], ['published', null]])
    expect(w.meta.published.map(p => p.kind).sort()).toEqual(['fb_photo', 'ig'])
    expect(new Set(w.linksSent())).toEqual(new Set([`${CONV}/0/poster.webp.publish.v1.jpg`]))
    for (const p of w.posts()) {
      expect(p.media_refs).toEqual([{ attachmentId: 'att-pic-0', kind: 'image', mime: 'image/jpeg', storagePath: `${CONV}/0/poster.webp.publish.v1.jpg`, renditionOf: `${CONV}/0/poster.webp`, width: 1280, height: 1600, sizeBytes: w.stored.get(`${CONV}/0/poster.webp.publish.v1.jpg`)!.length }])
    }
    // The stored chat picture itself is untouched.
    expect((await sharp(w.stored.get(`${CONV}/0/poster.webp`)!).metadata()).format).toBe('webp')
    // Read once per destination, never again on the later runs of the same delivery.
    expect(w.files.reads).toEqual([`${CONV}/0/poster.webp`, `${CONV}/0/poster.webp`])
  })

  it('a kept original is what goes out, at full quality, though the row describes the chat copy', async () => {
    const w = await pictureWorld([{ name: 'flyer', chat: await picture('webp', 1280, 1600), chatSize: [1280, 1600], original: await picture('png', 2400, 3000) }])
    expect((await w.publish(both)).ok).toBe(true)
    await w.run()
    expect(w.posts().map(p => p.status)).toEqual(['published', 'published'])
    expect(new Set(w.linksSent())).toEqual(new Set([`${CONV}/0/flyer-original.publish.v1.jpg`]))
    expect(w.posts()[0].media_refs![0]).toMatchObject({ width: 1638, height: 2047, renditionOf: `${CONV}/0/flyer-original` })
  })

  it('a rounding slip past 4:5 is fitted and accepted in the Instagram feed, with nothing cut off', async () => {
    const w = await pictureWorld([{ name: 'p', chat: await picture('webp', 1279, 1600), chatSize: [1279, 1600] }])
    expect((await w.publish([both[0]])).ok).toBe(true)
    await w.run()
    expect(w.posts().map(p => [p.status, p.publish_error])).toEqual([['published', null]])
    expect(w.posts()[0].media_refs![0]).toMatchObject({ width: 1279, height: 1598 })
  })

  it('a story-shaped picture is not offered for the Instagram feed, goes out as a Story, and as a Facebook post', async () => {
    const w = await pictureWorld([{ name: 'story', chat: await picture('webp', 900, 1600), chatSize: [900, 1600] }])
    const feed = await w.publish([both[0]])
    expect(feed.ok).toBe(false)
    if (!feed.ok) expect(feed.error).toContain('taller than 4:5')
    expect(w.posts()).toHaveLength(0)

    expect((await w.publish([{ accountId: KERALA.ig, placement: 'story' }, both[1]])).ok).toBe(true)
    await w.run()
    expect(w.posts().map(p => [p.content_type, p.status])).toEqual([['story_image', 'published'], ['image', 'published']])
  })

  it('when nobody recorded the size, the real pixels are checked before Instagram is asked', async () => {
    const w = await pictureWorld([{ name: 'tall', chat: await picture('webp', 900, 1600), chatSize: [0, 0] }])
    w.db.contexts.get(MSG)!.attachments[0].width = null
    w.db.contexts.get(MSG)!.attachments[0].height = null
    expect((await w.publish(both)).ok).toBe(true)
    await w.run()
    const [ig, fb] = w.posts()
    expect([ig.status, fb.status]).toEqual(['failed', 'published'])
    expect(ig.publish_error).toContain('This picture is taller than 4:5')
    // Instagram was never asked to take it.
    expect(w.meta.calls.filter(c => c.path.endsWith('/media') && c.method === 'POST')).toHaveLength(0)
    expect(w.db.notices.filter(n => n.outcome === 'failed').map(n => n.detail)).toEqual(['Picture shape not accepted by Instagram'])
  })

  it('a carousel of chat pictures goes out as JPEGs on both', async () => {
    const w = await pictureWorld([
      { name: 'one', chat: await picture('webp', 1280, 1600), chatSize: [1280, 1600] },
      { name: 'two', chat: await picture('webp', 1080, 1080), chatSize: [1080, 1080] },
      { name: 'three', chat: await picture('jpeg', 1080, 1350), chatSize: [1080, 1350] },
    ])
    expect((await w.publish([{ accountId: KERALA.ig, placement: 'carousel' }, { accountId: KERALA.fb, placement: 'carousel' }])).ok).toBe(true)
    await w.run()
    expect(w.posts().map(p => [p.status, p.publish_error])).toEqual([['published', null], ['published', null]])
    expect(new Set(w.linksSent())).toEqual(new Set([`${CONV}/0/one.webp.publish.v1.jpg`, `${CONV}/1/two.webp.publish.v1.jpg`, `${CONV}/2/three.webp`]))
    expect(w.meta.published.map(p => p.kind).sort()).toEqual(['fb_multi', 'ig'])
  })

  it('storage trouble while preparing is tried again and then succeeds', async () => {
    const w = await pictureWorld([{ name: 'poster', chat: await picture('webp', 1280, 1600), chatSize: [1280, 1600] }])
    expect((await w.publish([both[1]])).ok).toBe(true)
    w.files.failReads = 1
    await w.tick()
    expect(w.posts().map(p => [p.status, p.publish_error, p.publish_attempts])).toEqual([['scheduled', STORAGE_TROUBLE, 1]])
    expect(w.meta.calls).toHaveLength(0)
    w.clock.advance(120_000)
    await w.run()
    expect(w.posts().map(p => p.status)).toEqual(['published'])
  })

  it('a picture that cannot be read at all fails with words a person can act on', async () => {
    const w = await pictureWorld([{ name: 'broken', chat: Buffer.from('not a picture'), chatSize: [1280, 1600] }])
    expect((await w.publish([both[1]])).ok).toBe(true)
    await w.run()
    expect(w.posts().map(p => [p.status, p.publish_error])).toEqual([['failed', PICTURE_UNREADABLE]])
    expect(w.meta.calls).toHaveLength(0)
  })

  it('a file missing after Meta may already have the post is not taken as a failure', async () => {
    const w = await pictureWorld([{ name: 'poster', chat: await picture('webp', 1280, 1600), chatSize: [1280, 1600] }])
    expect((await w.publish([both[1]])).ok).toBe(true)
    w.meta.dropNextPublishResponse = true // Facebook took it; the answer was lost
    await w.tick()
    expect(w.posts().map(p => [p.status, p.dispatch_stage])).toEqual([['publishing', 'checking']])
    expect(w.meta.published).toHaveLength(1)
    // The files vanish before the next run.
    w.stored.clear()
    w.missing.add('att-pic-0')
    w.clock.advance(120_000)
    await w.run()
    expect(w.posts().map(p => [p.status, p.publish_error])).toEqual([['published', null]])
    expect(w.meta.published).toHaveLength(1)
  })
})


// ── Fit to 4:5: a 3:4 poster cropped, never padded ──────────────────────────
/**
 * A 1080 × 1440 poster: plain cream background, a busy block (the "design")
 * from row 200 to row 1300, and a thin black line at row 210 that must survive
 * the crop. The plain margin is 200 rows on top and 140 at the bottom, so the
 * 90 rows a 4:5 crop removes can all come from background.
 */
async function poster34(format: 'webp' | 'jpeg' = 'webp', rotate = false): Promise<Buffer> {
  const W = 1080, H = 1440
  const busy = await sharp({ create: { width: W - 200, height: 1100, channels: 3, noise: { type: 'gaussian', mean: 128, sigma: 60 } } }).png().toBuffer()
  const line = await sharp({ create: { width: W, height: 4, channels: 3, background: { r: 0, g: 0, b: 0 } } }).png().toBuffer()
  const img = sharp({ create: { width: W, height: H, channels: 3, background: { r: 245, g: 236, b: 220 } } })
    .composite([{ input: busy, left: 100, top: 200 }, { input: line, left: 0, top: 210 }])
  if (rotate) {
    // Stored sideways with an EXIF note saying "turn me": shown upright it is the same poster.
    const upright = await img.png().toBuffer()
    return sharp(upright).rotate(-90).withMetadata({ orientation: 6 }).jpeg({ quality: 90 }).toBuffer()
  }
  return format === 'webp' ? img.webp({ quality: 90 }).toBuffer() : img.jpeg({ quality: 90 }).toBuffer()
}

async function rowsOf(buf: Buffer) {
  const { data, info } = await sharp(buf).removeAlpha().raw().toBuffer({ resolveWithObject: true })
  const rowMean = (y: number) => { let s = 0; for (let x = 0; x < info.width; x++) { const i = (y * info.width + x) * 3; s += data[i] + data[i + 1] + data[i + 2] } return s / (info.width * 3) }
  return { info, rowMean }
}

describe('Fit to 4:5', () => {
  it('is offered for a 3:4 poster on the Instagram feed, and not for a Story-shaped one', () => {
    const flags = { facebookPageStories: false }
    const o = placementOptions('instagram', [{ kind: 'image', width: 1080, height: 1440 }], flags).find(x => x.placement === 'feed')!
    expect(o).toMatchObject({ ok: false, fit45: true })
    const tall = placementOptions('instagram', [{ kind: 'image', width: 1080, height: 1920 }], flags).find(x => x.placement === 'feed')!
    expect(tall.ok).toBe(false)
    expect(tall.fit45).toBeUndefined()
  })

  it('crops the plain margin, keeps the design, and sends a real 4:5 JPEG to both platforms', async () => {
    const w = await pictureWorld([{ name: 'poster', chat: await poster34(), chatSize: [1080, 1440] }])
    // Without the fit, Instagram's feed is refused at once.
    const refused = await w.publish([{ accountId: KERALA.ig, placement: 'feed' }])
    expect(refused.ok).toBe(false)
    // y = 1: keep the bottom… would cut the line at row 210? No: only 90 rows go, all from the 200-row top margin.
    const res = await w.publish([{ accountId: KERALA.ig, placement: 'feed' }, { accountId: KERALA.fb, placement: 'feed' }, { accountId: KERALA.ig, placement: 'story' }], { fit: { 'att-pic-0': 1 } })
    expect(res.ok).toBe(true)
    await w.run()
    expect(w.posts().map(p => [p.content_type, p.status, p.publish_error])).toEqual([['image', 'published', null], ['image', 'published', null], ['story_image', 'published', null]])
    const feedPath = `${CONV}/0/poster.webp.publish.v1.fit45-1000.jpg`
    const [ig, fb, story] = w.posts()
    expect(ig.media_refs![0]).toMatchObject({ storagePath: feedPath, width: 1080, height: 1350, crop: { aspect: '4:5', y: 1 } })
    expect(fb.media_refs![0]).toMatchObject({ storagePath: feedPath, width: 1080, height: 1350 })
    // The Story keeps the whole design.
    expect(story.media_refs![0]).toMatchObject({ storagePath: `${CONV}/0/poster.webp.publish.v1.jpg`, width: 1080, height: 1440 })
    expect(story.media_refs![0].crop).toBeUndefined()

    const sent = w.stored.get(feedPath)!
    const { info, rowMean } = await rowsOf(sent)
    expect([info.width, info.height]).toEqual([1080, 1350])
    expect(feedShape(info.width, info.height)).toBe('ok')
    // The line drawn at row 210 of the poster is now at row 120: the 90 cut rows were plain top margin.
    expect(rowMean(121)).toBeLessThan(40)
    // No added strip: the bottom rows are the poster's own cream background.
    expect(rowMean(1349)).toBeGreaterThan(220)
    // The approved chat picture is untouched.
    expect((await sharp(w.stored.get(`${CONV}/0/poster.webp`)!).metadata()).height).toBe(1440)
  })

  it('measures the crop on the picture as it is shown, for a photo stored sideways', async () => {
    const stored = new Map([['c/a/turned.jpg', await poster34('jpeg', true)]])
    const files = memoryFiles(stored)
    const out = await preparePicture(files, ref({ storagePath: 'c/a/turned.jpg', mime: 'image/jpeg', width: 1080, height: 1440, crop: { aspect: '4:5', y: 0.5 } }))
    expect(out.ok).toBe(true)
    if (!out.ok) return
    expect(out.ref).toMatchObject({ width: 1080, height: 1350, crop: { aspect: '4:5', y: 0.5 }, storagePath: 'c/a/turned.jpg.publish.v1.fit45-500.jpg' })
    const { info, rowMean } = await rowsOf(stored.get(out.ref.storagePath)!)
    expect([info.width, info.height]).toEqual([1080, 1350])
    // y = 0.5 cuts 45 rows from the top: the line drawn at row 210 is at row 165, upright.
    expect(rowMean(166)).toBeLessThan(40)
  })

  it('sends the alt text typed in the sheet with the Instagram picture', async () => {
    const w = await pictureWorld([{ name: 'p', chat: await picture('webp', 1080, 1350), chatSize: [1080, 1350] }])
    expect((await w.publish([{ accountId: KERALA.ig, placement: 'feed' }], { altText: 'Red 2027 poster with the restaurant logo' })).ok).toBe(true)
    await w.run()
    expect(w.posts().map(p => p.status)).toEqual(['published'])
    const container = w.meta.calls.find(c => c.method === 'POST' && c.path.endsWith('/media'))
    expect(container?.body?.alt_text).toBe('Red 2027 poster with the restaurant logo')
  })
})
