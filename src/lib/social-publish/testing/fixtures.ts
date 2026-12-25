/**
 * Fictional clients for tests: a Kerala supermarket (Malayalam, INR, IST)
 * and a UAE perfume brand (English/Arabic, AED, Dubai time).
 */

import { createMetaAdapter } from '../meta-adapter'
import { runDispatch } from '../dispatch'
import type { Actor } from '../service'
import { FakeClock, FakeMeta, MemoryDb, memoryDispatchStore, memoryRepo, memorySigner } from './memory'

export const APPROVER: Actor = { employeeId: 'emp-approver', canView: true, canPrepare: true, canApprove: true }
export const PREPARER: Actor = { employeeId: 'emp-preparer', canView: true, canPrepare: true, canApprove: false }
export const REVIEWER: Actor = { employeeId: 'emp-reviewer', canView: false, canPrepare: false, canApprove: false }

export const KERALA = {
  clientId: 'cl-kerala', name: 'Pachakkari Fresh Mart', conv: 'conv-kerala', msg: 'msg-kerala', att: 'att-kerala-poster',
  ig: 'acc-kerala-ig', fb: 'acc-kerala-fb',
  card: {
    brand: 'Pachakkari Fresh Mart', business: 'Supermarket', location: 'Kondotty, Malappuram, Kerala',
    offer: 'ഓണം ഓഫർ: വെളിച്ചെണ്ണ 1 ലിറ്റർ ₹189, 26 Dec വരെ', contact: '+91 98460 11223', language: 'Malayalam', goal: 'Walk-ins',
  },
}

export const UAE = {
  clientId: 'cl-uae', name: 'Oud Haven Perfumes', conv: 'conv-uae', msg: 'msg-uae', att: 'att-uae-reel',
  ig: 'acc-uae-ig', fb: 'acc-uae-fb',
  card: {
    brand: 'Oud Haven', business: 'Perfume boutique', location: 'Al Barsha, Dubai, UAE',
    offer: 'Royal Oud 100 ml AED 349', contact: '+971 50 123 4567', language: 'English', goal: 'Bookings',
  },
}

export const APPROVED_AT = '2026-12-25T08:00:00.000Z'

export function world(startIso = '2026-12-25T09:00:00.000Z') {
  const clock = new FakeClock(startIso)
  const db = new MemoryDb()
  const meta = new FakeMeta()
  const signer = memorySigner()

  db.clients.set(KERALA.clientId, { name: KERALA.name, country: 'India' })
  db.clients.set(UAE.clientId, { name: UAE.name, country: 'UAE' })
  const acc = (id: string, client: string, platform: 'instagram' | 'facebook_page', name: string, username: string | null) =>
    db.accounts.set(id, { id, client_id: client, platform, name, username, status: 'connected', publishing_enabled: true, owner_type: 'client', external_id: `ext-${id}`, token: 'test-token' })
  acc(KERALA.ig, KERALA.clientId, 'instagram', 'Pachakkari Fresh Mart', 'pachakkari.fresh')
  acc(KERALA.fb, KERALA.clientId, 'facebook_page', 'Pachakkari Fresh Mart Kondotty', null)
  acc(UAE.ig, UAE.clientId, 'instagram', 'Oud Haven', 'oudhaven.ae')
  acc(UAE.fb, UAE.clientId, 'facebook_page', 'Oud Haven Perfumes', null)

  const decision = { status: 'approved', at: APPROVED_AT, byId: APPROVER.employeeId, byCqid: 'CQ-APPR' }
  db.messages.set(KERALA.msg, { id: KERALA.msg, conversation_id: KERALA.conv, sender_id: 'emp-designer', metadata: { decision }, deleted_at: null })
  db.contexts.set(KERALA.msg, {
    conversation: { id: KERALA.conv, type: 'task', client_id: KERALA.clientId, task_id: 'task-kerala', request_id: null, plan_item_id: 'item-kerala' },
    attachments: [{ id: KERALA.att, message_id: KERALA.msg, storage_path: `${KERALA.conv}/poster.jpg`, original_storage_path: `${KERALA.conv}/poster-original.jpg`, file_name: 'onam-offer.jpg', mime_type: 'image/jpeg', size_bytes: 600_000, original_size_bytes: 3_200_000, width: 1080, height: 1350 }],
    workClientId: KERALA.clientId, roomTaskClientId: KERALA.clientId, roomRequestClientId: null,
    planItem: { id: 'item-kerala', client_id: KERALA.clientId, scheduled_date: '2026-12-25', scheduled_time: '19:30', content_type: 'post', title: 'Onam oil offer', caption: 'Coconut oil offer poster', platforms: ['instagram', 'facebook'], expires_on: '2026-12-26' },
  })
  db.messages.set(UAE.msg, { id: UAE.msg, conversation_id: UAE.conv, sender_id: 'emp-designer', metadata: { decision, durationMs: 28_000 }, deleted_at: null })
  db.contexts.set(UAE.msg, {
    conversation: { id: UAE.conv, type: 'client', client_id: UAE.clientId, task_id: null, request_id: null, plan_item_id: null },
    attachments: [{ id: UAE.att, message_id: UAE.msg, storage_path: `r2:${UAE.conv}/royal-oud-reel.mp4`, original_storage_path: null, file_name: 'royal-oud.mp4', mime_type: 'video/mp4', size_bytes: 148_000_000, width: 1080, height: 1920 }],
    workClientId: null, roomTaskClientId: null, roomRequestClientId: null, planItem: null,
  })
  for (const e of [APPROVER, PREPARER, REVIEWER]) { db.members.add(`${KERALA.conv}:${e.employeeId}`); db.members.add(`${UAE.conv}:${e.employeeId}`) }

  const repo = memoryRepo(db, clock)
  const store = memoryDispatchStore(db)
  const adapter = createMetaAdapter({ graph: meta.graph as never, fetchImpl: meta.fetchImpl })
  const flags = { facebookPageStories: false }
  const tick = (owner = 'worker-a') => runDispatch({ store, adapter, signer, now: clock.now, owner, flags })
  return { clock, db, meta, signer, repo, store, adapter, flags, tick }
}

let n = 0
export const key = () => `cmd-${Date.now()}-${++n}-abcdef`
