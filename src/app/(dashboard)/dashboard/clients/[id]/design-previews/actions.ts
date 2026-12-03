'use server'

/**
 * Design previews — the writes behind the "Design previews" card on a client's page.
 *
 * Who may write: whoever may edit the client (clients.edit, or Settings
 * access), the same rule as the Edit Client button and the client setup page.
 * Every action also applies the client page's department rule, and checks the
 * preview belongs to the client it was called for, so a preview cannot be
 * reached by its id alone.
 *
 * Uploading takes three calls, because a 30 MB zip cannot pass through a
 * server action (the host caps a request at a few megabytes):
 *   1. prepareDesignUpload  a one-time address for the browser to put the zip
 *                           in the private bucket;
 *   2. the browser uploads it straight to storage;
 *   3. finishDesignUpload   the server fetches the zip back, checks it
 *                           (lib/design-previews/zip), unpacks it and stores
 *                           each file in the version's own folder.
 * Nothing the browser says about the zip is trusted: its size is read from
 * storage and its contents are checked here.
 *
 * The unpacked files go to Cloudflare R2 when it is set up (lib/r2), and to
 * Supabase storage when it is not, or when R2 will not take them. The zip
 * itself only ever waits in Supabase storage, and is removed once unpacked.
 *
 * The link's token is returned once, by createDesignPreview and
 * regenerateDesignLink. Only its hash is stored, so it cannot be shown again.
 *
 * Comments are written by the client, through the link (app/preview/[token]/
 * actions.ts). Staff do two things to one here: mark it done (or open it
 * again), and remove it.
 */

import { revalidatePath } from 'next/cache'
import { createAdminClient } from '@/lib/supabase/server'
import { loadCurrentUser, requireAnyPermission } from '@/lib/permissions/check'
import { PERMS } from '@/lib/permissions/keys'
import { logActivity } from '@/lib/activity/log'
import { clientOutOfScope } from '@/lib/clients/setup-load'
import { previewsNotInstalled } from '@/lib/design-previews/load'
import {
  PREVIEW_BUCKET, PREVIEW_KINDS, TITLE_MAX, defaultDeviceFor, expiryFromDay, isUuid, newAttemptId, parseUploadPath, siteLocation,
  storagePrefixOf, uploadFolder,
  type PreviewKind, type PreviewStore,
} from '@/lib/design-previews/rules'
import { clearSite, ensurePreviewBucket, removePrefix, storeSite, type StoredSite } from '@/lib/design-previews/storage'
import { logger } from '@/lib/logger'
import { r2Ready } from '@/lib/r2/config'
import { issuePreviewToken } from '@/lib/design-previews/token'
import { openZip, planSite, zipSizeProblem } from '@/lib/design-previews/zip'

type Result<T = undefined> = { ok: true; data: T } | { ok: false; error: string }

const NOT_FOUND = 'Client not found.'
const NO_PREVIEW = 'That preview was not found. Reload the page.'
const NOT_SET_UP = 'Design previews need a database step that has not been run yet (migration 031).'
const NO_COMMENT = 'That comment was not found. Reload the page.'
const COMMENTS_NOT_SET_UP = 'Comments need a database step that has not been run yet (migration 032).'

/** The caller may edit clients, and this client is one of theirs. Writes nothing. */
async function editor(clientId: string) {
  const auth = await requireAnyPermission([PERMS.CLIENTS_EDIT, PERMS.SETTINGS_ACCESS])
  if (!auth.ok) return { ok: false as const, error: auth.error }
  if (!isUuid(clientId)) return { ok: false as const, error: NOT_FOUND }
  const admin = createAdminClient()
  const me = await loadCurrentUser().catch(() => null)
  if (await clientOutOfScope(admin, me, clientId)) return { ok: false as const, error: NOT_FOUND }
  return { ok: true as const, admin, employeeId: auth.employeeId }
}

type Admin = ReturnType<typeof createAdminClient>
type OwnPreview = { id: string; title: string; status: string; current_version: number; revoked_at: string | null }

/** The preview, only if it belongs to this client. */
async function ownPreview(admin: Admin, clientId: string, previewId: string): Promise<Result<OwnPreview>> {
  if (!isUuid(previewId)) return { ok: false, error: NO_PREVIEW }
  const { data, error } = await admin.from('design_previews')
    .select('id, title, status, current_version, revoked_at').eq('id', previewId).eq('client_id', clientId).maybeSingle()
  if (error) return { ok: false, error: previewsNotInstalled(error) ? NOT_SET_UP : error.message }
  if (!data) return { ok: false, error: NO_PREVIEW }
  return { ok: true, data: data as OwnPreview }
}

const done = (clientId: string) => revalidatePath(`/dashboard/clients/${clientId}`)

// ── Create ───────────────────────────────────────────────────────────────────

/** A new preview with its link. `token` is the only time the link's token is returned. */
export async function createDesignPreview(
  clientId: string,
  input: { title: string; kind: string; expiresOn?: string | null },
): Promise<Result<{ previewId: string; token: string }>> {
  const auth = await editor(clientId)
  if (!auth.ok) return auth
  const title = (typeof input?.title === 'string' ? input.title : '').replace(/\s+/g, ' ').trim().slice(0, TITLE_MAX)
  if (!title) return { ok: false, error: 'Give the preview a title.' }
  const kind = (PREVIEW_KINDS as readonly string[]).includes(input?.kind) ? input.kind as PreviewKind : null
  if (!kind) return { ok: false, error: 'Choose website or app.' }
  let expiresAt: string | null = null
  if (input?.expiresOn) {
    expiresAt = expiryFromDay(input.expiresOn)
    if (!expiresAt) return { ok: false, error: 'That expiry date is not a date.' }
    if (Date.parse(expiresAt) <= Date.now()) return { ok: false, error: 'The expiry date has already passed.' }
  }
  const { token, hash } = issuePreviewToken(title)
  const { data, error } = await auth.admin.from('design_previews').insert({
    client_id: clientId, title, kind, default_device: defaultDeviceFor(kind), token_hash: hash,
    status: 'draft', expires_at: expiresAt, created_by: auth.employeeId || null,
  }).select('id').single()
  if (error || !data) return { ok: false, error: previewsNotInstalled(error) ? NOT_SET_UP : error?.message ?? 'Could not create the preview.' }
  void logActivity({
    actorId: auth.employeeId || null, entityType: 'client', entityId: clientId, clientId, category: 'crm',
    action: 'design_preview_created', detail: { preview_id: data.id, title, kind },
  })
  done(clientId)
  return { ok: true, data: { previewId: data.id as string, token } }
}

/** Remove a preview that never got a version (its first upload failed). One that has been shown is kept. */
export async function discardEmptyPreview(clientId: string, previewId: string): Promise<Result> {
  const auth = await editor(clientId)
  if (!auth.ok) return auth
  const own = await ownPreview(auth.admin, clientId, previewId)
  if (!own.ok) return own
  if (own.data.current_version > 0) return { ok: false, error: 'This preview has a version and cannot be discarded.' }
  const { error } = await auth.admin.from('design_previews').delete().eq('id', previewId).eq('client_id', clientId).eq('current_version', 0)
  if (error) return { ok: false, error: error.message }
  await removePrefix(auth.admin, uploadFolder(previewId))
  done(clientId)
  return { ok: true, data: undefined }
}

// ── Upload ───────────────────────────────────────────────────────────────────

/** Step one: where the browser may put the zip. A write capability, so it has the same guard as the rest. */
export async function prepareDesignUpload(
  clientId: string, previewId: string, file: { name: string; size: number },
): Promise<Result<{ path: string; token: string }>> {
  const auth = await editor(clientId)
  if (!auth.ok) return auth
  const own = await ownPreview(auth.admin, clientId, previewId)
  if (!own.ok) return own
  if (!/\.zip$/i.test(typeof file?.name === 'string' ? file.name : '')) return { ok: false, error: 'Choose a .zip file.' }
  const problem = zipSizeProblem(Number(file?.size))
  if (problem) return { ok: false, error: problem }
  await ensurePreviewBucket(auth.admin)
  const path = `${uploadFolder(previewId)}/${crypto.randomUUID()}.zip`
  const { data, error } = await auth.admin.storage.from(PREVIEW_BUCKET).createSignedUploadUrl(path)
  if (error || !data) return { ok: false, error: 'Could not prepare the upload. Try again.' }
  return { ok: true, data: { path, token: data.token } }
}

/** Step three: the zip is in storage. Check it, unpack it, and make it the version the link shows. */
export async function finishDesignUpload(
  clientId: string, previewId: string, path: string,
): Promise<Result<{ version: number; fileCount: number; totalBytes: number }>> {
  const auth = await editor(clientId)
  if (!auth.ok) return auth
  const { admin } = auth
  const own = await ownPreview(admin, clientId, previewId)
  if (!own.ok) return own
  const upload = parseUploadPath(path, previewId)
  if (!upload) return { ok: false, error: 'That upload does not belong to this preview.' }
  const bucket = admin.storage.from(PREVIEW_BUCKET)
  const dropZip = () => bucket.remove([path]).then(() => undefined, () => undefined)

  // The size storage holds, not the size the browser claimed.
  const { data: found } = await bucket.list(upload.folder, { limit: 20, search: upload.name })
  const stored = (found ?? []).find((f: { name: string }) => f.name === upload.name)
  if (!stored) return { ok: false, error: 'The zip did not arrive. Try the upload again.' }
  const tooBig = zipSizeProblem(Number((stored.metadata as { size?: number } | null)?.size ?? 0))
  if (tooBig) { await dropZip(); return { ok: false, error: tooBig } }

  const { data: blob, error: readError } = await bucket.download(path)
  if (readError || !blob) { await dropZip(); return { ok: false, error: 'The zip could not be read back. Try the upload again.' } }
  const opened = await openZip(await blob.arrayBuffer())
  if (!opened.ok) { await dropZip(); return { ok: false, error: opened.error } }
  const plan = planSite(opened.entries)
  if (!plan.ok) { await dropZip(); return { ok: false, error: plan.error } }

  // Take the next number first. The unique (preview_id, version) constraint is
  // what stops two uploads at once from writing into the same folder.
  const { data: latest } = await admin.from('design_preview_versions').select('version')
    .eq('preview_id', previewId).order('version', { ascending: false }).limit(1).maybeSingle()
  const version = Math.max(Number((latest as { version?: number } | null)?.version ?? 0), own.data.current_version) + 1
  // R2 when it is set up. Supabase storage otherwise, and after R2 if R2 will
  // not take the files: a fault there should cost space, not the upload.
  const stores: PreviewStore[] = r2Ready() ? ['r2', 'supabase'] : ['supabase']
  let at = siteLocation(stores[0], previewId, version, newAttemptId())
  const { error: claimError } = await admin.from('design_preview_versions')
    .insert({ preview_id: previewId, version, storage_prefix: storagePrefixOf(at), uploaded_by: auth.employeeId || null })
  if (claimError) {
    await dropZip()
    return { ok: false, error: claimError.code === '23505' ? 'Another upload for this preview is still running. Try again in a moment.' : claimError.message }
  }
  const abandon = async () => {
    await clearSite(admin, at, plan.files)
    await admin.from('design_preview_versions').delete().eq('preview_id', previewId).eq('version', version).then(() => undefined, () => undefined)
    await dropZip()
  }

  let storedSite: StoredSite = { ok: false, error: 'The design could not be stored. Try again.', storeFailed: true }
  for (const store of stores) {
    if (store !== at.store) at = siteLocation(store, previewId, version, newAttemptId())
    // Nothing may be left in this folder from an attempt that failed half way.
    await clearSite(admin, at, [])
    storedSite = await storeSite(admin, opened.zip, plan.files, at)
    // A zip at fault fails the same way anywhere; only a store's refusal is worth another store.
    if (storedSite.ok || !storedSite.storeFailed || store === stores[stores.length - 1]) break
    logger.warn('design previews: the file store refused a version, trying the next one', {
      store, previewId, version, error: storedSite.error,
    })
    await clearSite(admin, at, plan.files)
  }
  if (!storedSite.ok) { await abandon(); return { ok: false, error: storedSite.error } }

  // The row says where the files ended up, which is not always where they were first sent.
  const { error: versionError } = await admin.from('design_preview_versions')
    .update({ storage_prefix: storagePrefixOf(at), file_count: plan.files.length, total_bytes: storedSite.totalBytes })
    .eq('preview_id', previewId).eq('version', version)
  if (versionError) { await abandon(); return { ok: false, error: versionError.message } }
  // Only now does the link show it: every file is in place. A new version
  // waits for the client again, unless the link is switched off.
  const { error: liveError } = await admin.from('design_previews')
    .update({ current_version: version, status: own.data.revoked_at ? 'draft' : 'shared', updated_at: new Date().toISOString() })
    .eq('id', previewId).lt('current_version', version)
  if (liveError) { await abandon(); return { ok: false, error: liveError.message } }

  // The zip has done its job. Clearing the whole folder also takes any zip an
  // earlier, abandoned upload left behind.
  await removePrefix(admin, upload.folder)
  void logActivity({
    actorId: auth.employeeId || null, entityType: 'client', entityId: clientId, clientId, category: 'crm',
    action: 'design_preview_version_uploaded',
    detail: { preview_id: previewId, title: own.data.title, version, files: plan.files.length, store: at.store },
  })
  done(clientId)
  return { ok: true, data: { version, fileCount: plan.files.length, totalBytes: storedSite.totalBytes } }
}

// ── The link ─────────────────────────────────────────────────────────────────

/** A new link; the old one stops working at once. `token` is returned this one time. */
export async function regenerateDesignLink(clientId: string, previewId: string): Promise<Result<{ token: string }>> {
  const auth = await editor(clientId)
  if (!auth.ok) return auth
  const own = await ownPreview(auth.admin, clientId, previewId)
  if (!own.ok) return own
  // Named after the design as it is called today, which may not be what it was called when its last link was made.
  const { token, hash } = issuePreviewToken(own.data.title)
  // A link switched back on is waiting for the client again; a decision already made stays as it is.
  const status = own.data.status === 'draft' && own.data.current_version > 0 ? 'shared' : own.data.status
  const { error } = await auth.admin.from('design_previews')
    .update({ token_hash: hash, revoked_at: null, status, updated_at: new Date().toISOString() }).eq('id', previewId).eq('client_id', clientId)
  if (error) return { ok: false, error: error.message }
  void logActivity({
    actorId: auth.employeeId || null, entityType: 'client', entityId: clientId, clientId, category: 'crm',
    action: 'design_preview_link_replaced', detail: { preview_id: previewId, title: own.data.title },
  })
  done(clientId)
  return { ok: true, data: { token } }
}

/** Switch the link off. Files and feedback are kept; "New link" switches a preview back on. */
export async function revokeDesignLink(clientId: string, previewId: string): Promise<Result> {
  const auth = await editor(clientId)
  if (!auth.ok) return auth
  const own = await ownPreview(auth.admin, clientId, previewId)
  if (!own.ok) return own
  const { error } = await auth.admin.from('design_previews').update({
    revoked_at: new Date().toISOString(), updated_at: new Date().toISOString(),
    // Nobody is being waited for once the link is off.
    status: own.data.status === 'shared' ? 'draft' : own.data.status,
  }).eq('id', previewId).eq('client_id', clientId)
  if (error) return { ok: false, error: error.message }
  void logActivity({
    actorId: auth.employeeId || null, entityType: 'client', entityId: clientId, clientId, category: 'crm',
    action: 'design_preview_link_revoked', detail: { preview_id: previewId, title: own.data.title },
  })
  done(clientId)
  return { ok: true, data: undefined }
}

/** Set the day the link stops working (a day in India, to its end), or clear it with null. */
export async function setDesignPreviewExpiry(clientId: string, previewId: string, day: string | null): Promise<Result> {
  const auth = await editor(clientId)
  if (!auth.ok) return auth
  const own = await ownPreview(auth.admin, clientId, previewId)
  if (!own.ok) return own
  let expiresAt: string | null = null
  if (day) {
    expiresAt = expiryFromDay(day)
    if (!expiresAt) return { ok: false, error: 'That expiry date is not a date.' }
    if (Date.parse(expiresAt) <= Date.now()) return { ok: false, error: 'The expiry date has already passed.' }
  }
  const { error } = await auth.admin.from('design_previews')
    .update({ expires_at: expiresAt, updated_at: new Date().toISOString() }).eq('id', previewId).eq('client_id', clientId)
  if (error) return { ok: false, error: error.message }
  done(clientId)
  return { ok: true, data: undefined }
}

// ── Comments ─────────────────────────────────────────────────────────────────

/**
 * Mark a client's comment done, or open it again. The client sees a done
 * comment ticked on their own page, so this is also how they are told.
 */
export async function setDesignCommentDone(clientId: string, previewId: string, commentId: string, isDone: boolean): Promise<Result> {
  const auth = await editor(clientId)
  if (!auth.ok) return auth
  const own = await ownPreview(auth.admin, clientId, previewId)
  if (!own.ok) return own
  if (!isUuid(commentId)) return { ok: false, error: NO_COMMENT }
  // Matched on the preview as well as the id: a comment cannot be reached by its id alone.
  const { data, error } = await auth.admin.from('design_preview_comments')
    .update(isDone === true
      ? { resolved_at: new Date().toISOString(), resolved_by: auth.employeeId || null }
      : { resolved_at: null, resolved_by: null })
    .eq('id', commentId).eq('preview_id', previewId).select('id')
  if (error) return { ok: false, error: previewsNotInstalled(error) ? COMMENTS_NOT_SET_UP : error.message }
  if (!data?.length) return { ok: false, error: NO_COMMENT }
  done(clientId)
  return { ok: true, data: undefined }
}

/** Remove a comment for good: one sent by mistake, or by someone who should not have had the link. */
export async function deleteDesignComment(clientId: string, previewId: string, commentId: string): Promise<Result> {
  const auth = await editor(clientId)
  if (!auth.ok) return auth
  const own = await ownPreview(auth.admin, clientId, previewId)
  if (!own.ok) return own
  if (!isUuid(commentId)) return { ok: false, error: NO_COMMENT }
  const { data, error } = await auth.admin.from('design_preview_comments')
    .delete().eq('id', commentId).eq('preview_id', previewId).select('id, version, number')
  if (error) return { ok: false, error: previewsNotInstalled(error) ? COMMENTS_NOT_SET_UP : error.message }
  const gone = (data ?? [])[0] as { version?: number; number?: number } | undefined
  if (!gone) return { ok: false, error: NO_COMMENT }
  void logActivity({
    actorId: auth.employeeId || null, entityType: 'client', entityId: clientId, clientId, category: 'crm',
    action: 'design_preview_comment_deleted',
    detail: { preview_id: previewId, title: own.data.title, version: gone.version ?? null, number: gone.number ?? null },
  })
  done(clientId)
  return { ok: true, data: undefined }
}
