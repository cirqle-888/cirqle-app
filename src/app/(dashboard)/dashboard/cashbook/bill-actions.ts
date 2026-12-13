'use server'

/**
 * Bill detail on a cash-book entry: shop, line items, discount, bill photos
 * and the order it was for. The entry itself (amount, date, brand, category)
 * is still saved by ./actions — this only writes what hangs off it.
 *
 * Everything here needs migration 20261211120000; the Cash Book does not
 * offer the bill section until it has run.
 */

import { createAdminClient } from '@/lib/supabase/admin'
import { requirePermission, requireReadPermission } from '@/lib/permissions/check'
import { PERMS } from '@/lib/permissions/keys'
import { r2Ready } from '@/lib/r2/config'
import { r2Delete, r2DownloadUrl, r2ObjectSize, r2UploadUrl } from '@/lib/r2/objects'
import { billTotals, normalizeItems, PAID_VIA, type BillItem } from '@/lib/cashbook/bill'
import { cashbookLockError } from '@/lib/cashbook/lock'

interface ActionResult<T = void> { ok: boolean; error?: string; data?: T }

const isUuid = (v: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(v)
const MAX_PHOTO_BYTES = 15 * 1024 * 1024
const MAX_PHOTOS = 12
const photoType = (mime: string) => /^image\/(jpeg|png|webp|heic|heif)$/.test(mime) || mime === 'application/pdf'
const clean = (v: unknown, max: number) => String(v ?? '').trim().slice(0, max) || null

export interface BillPhoto { id: string; fileName: string; mimeType: string | null; url: string | null }

export interface EntryBill {
  vendor: string
  discount: number
  paidVia: string
  notes: string
  /** The linked project / order, as its task number. */
  taskNumber: number | null
  taskTitle: string | null
  items: BillItem[]
  photos: BillPhoto[]
}

export interface EntryBillInput {
  vendor?: string
  discount?: number
  paidVia?: string
  notes?: string
  taskNumber?: number | null
  items?: Partial<BillItem>[]
}

async function photosOf(entryId: string): Promise<BillPhoto[]> {
  const { data } = await createAdminClient().from('cashbook_entry_attachments')
    .select('id, storage_key, file_name, mime_type').eq('cashbook_entry_id', entryId).order('created_at')
  return ((data ?? []) as { id: string; storage_key: string; file_name: string; mime_type: string | null }[]).map(a => ({
    id: a.id, fileName: a.file_name, mimeType: a.mime_type,
    url: r2DownloadUrl(a.storage_key, { fileName: a.file_name, mimeType: a.mime_type, inline: true }),
  }))
}

/** The bill on one entry, for the edit form. */
export async function getEntryBill(entryId: string): Promise<ActionResult<EntryBill>> {
  const guard = await requireReadPermission(PERMS.CASHBOOK_VIEW_AMOUNTS)
  if (!guard.ok) return { ok: false, error: guard.error }
  if (!isUuid(entryId)) return { ok: false, error: 'Entry not found.' }
  const admin = createAdminClient()
  const [entryRes, itemsRes, photos] = await Promise.all([
    admin.from('cashbook_entries')
      .select('vendor, discount, paid_via, bill_notes, task:tasks(task_number, title)').eq('id', entryId).maybeSingle(),
    admin.from('cashbook_entry_items')
      .select('name, qty, rate, amount, category, is_reusable').eq('cashbook_entry_id', entryId).order('position'),
    photosOf(entryId),
  ])
  if (entryRes.error || !entryRes.data) return { ok: false, error: 'Could not load the bill.' }
  const e = entryRes.data as unknown as { vendor: string | null; discount: number | null; paid_via: string | null; bill_notes: string | null; task: { task_number: number | null; title: string | null } | null }
  return {
    ok: true,
    data: {
      vendor: e.vendor ?? '', discount: Number(e.discount) || 0, paidVia: e.paid_via ?? '', notes: e.bill_notes ?? '',
      taskNumber: e.task?.task_number ?? null, taskTitle: e.task?.title ?? null,
      items: normalizeItems((itemsRes.data ?? []) as Partial<BillItem>[]),
      photos,
    },
  }
}

/**
 * Save the bill detail and replace the line items. The entry's amount is not
 * touched here — the form sets it to the paid total before saving the entry.
 */
export async function saveEntryBill(entryId: string, input: EntryBillInput): Promise<ActionResult<{ taskNumber: number | null }>> {
  const guard = await requirePermission(PERMS.CASHBOOK_EDIT)
  if (!guard.ok) return { ok: false, error: guard.error }
  if (!isUuid(entryId)) return { ok: false, error: 'Entry not found.' }
  const admin = createAdminClient()
  const { data: entryRow } = await admin.from('cashbook_entries').select('entry_date').eq('id', entryId).maybeSingle()
  const lockErr = await cashbookLockError(admin, [(entryRow as { entry_date?: string } | null)?.entry_date])
  if (lockErr) return { ok: false, error: lockErr }

  const items = normalizeItems(input.items).slice(0, 200)
  const totals = billTotals(items, input.discount)

  let taskId: string | null = null
  const taskNumber = input.taskNumber ? Math.trunc(Number(input.taskNumber)) : null
  if (taskNumber) {
    const { data: task } = await admin.from('tasks').select('id')
      .eq('task_number', taskNumber).is('deleted_at', null).maybeSingle()
    if (!task) return { ok: false, error: `Task / order #${taskNumber} was not found.` }
    taskId = (task as { id: string }).id
  }

  const paidVia = (PAID_VIA as readonly string[]).includes(input.paidVia ?? '') ? input.paidVia! : null
  const { error } = await admin.from('cashbook_entries').update({
    vendor: clean(input.vendor, 160),
    bill_amount: items.length ? totals.billTotal : null,
    discount: items.length && totals.discount ? totals.discount : null,
    paid_via: paidVia,
    bill_notes: clean(input.notes, 2000),
    task_id: taskId,
  }).eq('id', entryId)
  if (error) return { ok: false, error: 'Could not save the bill details.' }

  const { error: delErr } = await admin.from('cashbook_entry_items').delete().eq('cashbook_entry_id', entryId)
  if (delErr) return { ok: false, error: 'Could not save the bill items.' }
  if (items.length) {
    const { error: insErr } = await admin.from('cashbook_entry_items').insert(items.map((it, i) => ({
      cashbook_entry_id: entryId, position: i, name: it.name.slice(0, 200), qty: it.qty, rate: it.rate,
      amount: it.amount, category: it.category?.slice(0, 60) ?? null, is_reusable: !!it.is_reusable,
    })))
    if (insErr) return { ok: false, error: 'Could not save the bill items.' }
  }
  return { ok: true, data: { taskNumber } }
}

/** A one-time link the browser sends one bill photo to. */
export async function createBillPhotoUpload(
  entryId: string, file: { name: string; size: number; type: string },
): Promise<ActionResult<{ uploadUrl: string; key: string }>> {
  const guard = await requirePermission(PERMS.CASHBOOK_EDIT)
  if (!guard.ok) return { ok: false, error: guard.error }
  if (!isUuid(entryId)) return { ok: false, error: 'Entry not found.' }
  if (!r2Ready()) return { ok: false, error: 'File storage is not set up yet.' }
  if (!photoType(file.type)) return { ok: false, error: 'Bill photos must be a JPG, PNG, WebP, HEIC or PDF.' }
  if (!(file.size > 0) || file.size > MAX_PHOTO_BYTES) return { ok: false, error: 'Each bill photo must be under 15 MB.' }
  const admin = createAdminClient()
  const { count } = await admin.from('cashbook_entry_attachments')
    .select('id', { count: 'exact', head: true }).eq('cashbook_entry_id', entryId)
  if ((count ?? 0) >= MAX_PHOTOS) return { ok: false, error: `A bill can hold up to ${MAX_PHOTOS} photos.` }
  const safeName = (file.name || 'bill').replace(/[^\w.\- ]+/g, '_').slice(-100)
  const key = `cashbook/${entryId}/${crypto.randomUUID()}/${safeName}`
  const uploadUrl = r2UploadUrl(key)
  if (!uploadUrl) return { ok: false, error: 'File storage is not set up yet.' }
  return { ok: true, data: { uploadUrl, key } }
}

/** Record a photo once it has arrived in storage. */
export async function attachBillPhoto(
  entryId: string, file: { key: string; name: string; type: string },
): Promise<ActionResult<BillPhoto[]>> {
  const guard = await requirePermission(PERMS.CASHBOOK_EDIT)
  if (!guard.ok) return { ok: false, error: guard.error }
  if (!isUuid(entryId) || !file.key.startsWith(`cashbook/${entryId}/`)) return { ok: false, error: 'Entry not found.' }
  if (!photoType(file.type)) return { ok: false, error: 'Bill photos must be a JPG, PNG, WebP, HEIC or PDF.' }
  const size = await r2ObjectSize(file.key)
  if (size == null) return { ok: false, error: 'The upload did not finish. Try again.' }
  if (size > MAX_PHOTO_BYTES) { await r2Delete(file.key); return { ok: false, error: 'Each bill photo must be under 15 MB.' } }
  const { error } = await createAdminClient().from('cashbook_entry_attachments').insert({
    cashbook_entry_id: entryId, storage_key: file.key, file_name: (file.name || 'bill').slice(0, 160),
    mime_type: file.type, size_bytes: size,
  })
  if (error) return { ok: false, error: 'Could not save the photo.' }
  return { ok: true, data: await photosOf(entryId) }
}

export async function deleteBillPhoto(photoId: string): Promise<ActionResult> {
  const guard = await requirePermission(PERMS.CASHBOOK_EDIT)
  if (!guard.ok) return { ok: false, error: guard.error }
  if (!isUuid(photoId)) return { ok: false, error: 'Photo not found.' }
  const admin = createAdminClient()
  const { data } = await admin.from('cashbook_entry_attachments').select('storage_key').eq('id', photoId).maybeSingle()
  if (!data) return { ok: true }
  const { error } = await admin.from('cashbook_entry_attachments').delete().eq('id', photoId)
  if (error) return { ok: false, error: 'Could not remove the photo.' }
  await r2Delete((data as { storage_key: string }).storage_key)
  return { ok: true }
}
