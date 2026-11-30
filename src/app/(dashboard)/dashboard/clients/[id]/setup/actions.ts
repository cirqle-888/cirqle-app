'use server'

/**
 * Client setup — the writes behind /dashboard/clients/<id>/setup.
 *
 * Who may write: whoever may edit a client (clients.edit, or Settings access),
 * the same rule as the Edit Client button. Every action also applies the
 * client page's department rule, so a client outside the caller's departments
 * cannot be reached by its id. The Client Card is NOT written here: the page
 * saves it through Prompt Studio's own action, behind Prompt Studio's own
 * permission.
 */

import { revalidatePath } from 'next/cache'
import { createAdminClient } from '@/lib/supabase/server'
import { loadCurrentUser, requireAnyPermission, requireReadPermission } from '@/lib/permissions/check'
import { PERMS } from '@/lib/permissions/keys'
import { logActivity } from '@/lib/activity/log'
import { callGroqJSON } from '@/lib/ai/groq'
import {
  ASSET_KINDS, cleanUrl, describeLink, normalizeProfile, storageName, suggestionFromAi, SETUP_AI_SYSTEM, uploadProblem,
  type AssetKind, type ClientAsset, type ClientSetupProfile, type SetupSuggestion,
} from '@/lib/clients/setup'
import {
  ASSET_COLUMNS, CLIENT_ASSET_BUCKET, clientOutOfScope, setupNotInstalled, toClientAssets, type AssetRow,
} from '@/lib/clients/setup-load'
import { MAX_ASSET_BYTES } from '@/lib/clients/setup'

type Result<T = undefined> = { ok: true; data: T } | { ok: false; error: string }

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const NOT_SET_UP = 'This part needs a database step that has not been run yet (client setup). Everything else on the page still saves.'
const NOT_FOUND = 'Client not found.'

/** The caller may edit clients, and this client is one of theirs. */
async function editor(clientId: string) {
  const auth = await requireAnyPermission([PERMS.CLIENTS_EDIT, PERMS.SETTINGS_ACCESS])
  if (!auth.ok) return { ok: false as const, error: auth.error }
  if (!UUID.test(clientId)) return { ok: false as const, error: NOT_FOUND }
  const admin = createAdminClient()
  const me = await loadCurrentUser().catch(() => null)
  if (await clientOutOfScope(admin, me, clientId)) return { ok: false as const, error: NOT_FOUND }
  return { ok: true as const, admin, employeeId: auth.employeeId }
}

const CLIENT_TEXT = { name: 200, contact_name: 120, phone: 40, email: 200, address: 500, country: 80, gstin: 20 } as const
export type SetupClientFields = Partial<Record<keyof typeof CLIENT_TEXT | 'partner_since' | 'drive_folder_link', string>>

/**
 * Save the business details and everything the profile holds, in one request.
 * `profileSaved` is false when the client_setup table is not there yet; the
 * client's own details are saved all the same.
 */
export async function saveClientSetup(
  clientId: string,
  input: { client: SetupClientFields; profile: unknown },
): Promise<Result<{ profile: ClientSetupProfile; profileSaved: boolean }>> {
  const auth = await editor(clientId)
  if (!auth.ok) return auth
  const { admin } = auth

  // Only these columns, each a trimmed string: nothing else on the row can be reached from here.
  const row: Record<string, string | null> = {}
  const c = (input?.client ?? {}) as Record<string, unknown>
  for (const [key, max] of Object.entries(CLIENT_TEXT)) {
    if (typeof c[key] === 'string') row[key] = (c[key] as string).trim().slice(0, max) || null
  }
  if ('name' in row && !row.name) return { ok: false, error: 'A client needs a name.' }
  if (typeof c.partner_since === 'string') row.partner_since = /^\d{4}-\d{2}-\d{2}$/.test(c.partner_since) ? c.partner_since : null
  if (typeof c.drive_folder_link === 'string') {
    const link = c.drive_folder_link.trim()
    if (link && !cleanUrl(link)) return { ok: false, error: 'The main folder link is not a web address.' }
    row.drive_folder_link = link ? cleanUrl(link) : null
  }
  if (Object.keys(row).length) {
    const { data, error } = await admin.from('clients').update(row).eq('id', clientId).select('id').maybeSingle()
    if (error) return { ok: false, error: error.message }
    if (!data) return { ok: false, error: NOT_FOUND }
  }

  const profile = normalizeProfile(input?.profile)
  const { error } = await admin.from('client_setup').upsert(
    { client_id: clientId, profile, updated_by: auth.employeeId, updated_at: new Date().toISOString() },
    { onConflict: 'client_id' },
  )
  if (error && !setupNotInstalled(error)) return { ok: false, error: error.message }

  void logActivity({ actorId: auth.employeeId, entityType: 'client', entityId: clientId, action: 'edited', clientId, detail: { label: 'Client setup' } })
  revalidatePath(`/dashboard/clients/${clientId}`)
  return { ok: true, data: { profile, profileSaved: !error } }
}

// ── Files and links ──────────────────────────────────────────────────────────

const kindOf = (v: unknown): AssetKind | null => ((ASSET_KINDS as readonly string[]).includes(v as string) ? v as AssetKind : null)

async function insertAsset(admin: ReturnType<typeof createAdminClient>, row: Record<string, unknown>): Promise<Result<ClientAsset>> {
  const { data, error } = await admin.from('client_assets').insert(row).select(ASSET_COLUMNS).single()
  if (error) return { ok: false, error: setupNotInstalled(error) ? NOT_SET_UP : error.message }
  const [asset] = await toClientAssets(admin, [data as unknown as AssetRow])
  return { ok: true, data: asset }
}

/** Add a link: a Drive file or folder, or any other web address. */
export async function addClientLink(
  clientId: string,
  input: { kind: string; url: string; title?: string; note?: string },
): Promise<Result<ClientAsset>> {
  const auth = await editor(clientId)
  if (!auth.ok) return auth
  const kind = kindOf(input?.kind)
  const info = describeLink(input?.url ?? '')
  if (!kind) return { ok: false, error: 'Choose what this is.' }
  if (!info) return { ok: false, error: 'That is not a web address. Paste the full link.' }
  const res = await insertAsset(auth.admin, {
    client_id: clientId, kind, source: 'link', url: info.url,
    title: (input.title ?? '').trim().slice(0, 200) || info.title,
    note: (input.note ?? '').trim().slice(0, 500) || null, created_by: auth.employeeId,
  })
  if (res.ok) revalidatePath(`/dashboard/clients/${clientId}`)
  return res
}

/**
 * Step one of an upload: where the browser may put the file. A write
 * capability, so it sits behind the same guard as every other change here.
 */
export async function prepareClientUpload(
  clientId: string,
  file: { name: string; size: number },
): Promise<Result<{ uploadUrl: string; path: string }>> {
  const auth = await editor(clientId)
  if (!auth.ok) return auth
  const name = typeof file?.name === 'string' ? file.name : ''
  const size = Number(file?.size)
  const problem = uploadProblem({ name, size: Number.isFinite(size) ? size : 0 })
  if (problem) return { ok: false, error: problem }
  const { admin } = auth
  // Private: nothing in it is reachable without a short-lived address made by the server.
  try { await admin.storage.createBucket(CLIENT_ASSET_BUCKET, { public: false, fileSizeLimit: MAX_ASSET_BYTES }) } catch { /* Already there. */ }
  const path = `${clientId.toLowerCase()}/${crypto.randomUUID()}/${storageName(name)}`
  const { data, error } = await admin.storage.from(CLIENT_ASSET_BUCKET).createSignedUploadUrl(path)
  if (error || !data) return { ok: false, error: 'Could not prepare the upload. Try again.' }
  return { ok: true, data: { uploadUrl: data.signedUrl, path } }
}

/** Step two: the file is in storage; record it against the client. */
export async function addClientUpload(
  clientId: string,
  input: { kind: string; path: string; name: string; mimeType?: string; title?: string },
): Promise<Result<ClientAsset>> {
  const auth = await editor(clientId)
  if (!auth.ok) return auth
  const kind = kindOf(input?.kind)
  if (!kind) return { ok: false, error: 'Choose what this is.' }
  const path = typeof input?.path === 'string' ? input.path : ''
  // Only a path this client's uploads can have, and only a file that really arrived.
  const parts = path.split('/')
  if (parts.length !== 3 || parts[0] !== clientId.toLowerCase() || !UUID.test(parts[1]) || parts[2] !== storageName(parts[2])) {
    return { ok: false, error: 'That upload does not belong to this client.' }
  }
  const { admin } = auth
  const { data: found } = await admin.storage.from(CLIENT_ASSET_BUCKET).list(`${parts[0]}/${parts[1]}`, { limit: 5 })
  const stored = (found ?? []).find(f => f.name === parts[2])
  if (!stored) return { ok: false, error: 'The file did not arrive. Try the upload again.' }
  const size = Number((stored.metadata as { size?: number } | null)?.size ?? 0)
  const res = await insertAsset(admin, {
    client_id: clientId, kind, source: 'upload', storage_path: path,
    title: (input.title ?? '').trim().slice(0, 200) || (input.name ?? '').trim().slice(0, 200) || parts[2],
    mime_type: (stored.metadata as { mimetype?: string } | null)?.mimetype ?? (typeof input.mimeType === 'string' ? input.mimeType.slice(0, 120) : null),
    size_bytes: size > 0 ? size : null, created_by: auth.employeeId,
  })
  if (res.ok) revalidatePath(`/dashboard/clients/${clientId}`)
  return res
}

/** Take it off the list. The row and the file are kept, so a mistake can be put right. */
export async function removeClientAsset(clientId: string, assetId: string): Promise<Result> {
  const auth = await editor(clientId)
  if (!auth.ok) return auth
  if (!UUID.test(assetId)) return { ok: false, error: 'Not found.' }
  const { error } = await auth.admin.from('client_assets')
    .update({ deleted_at: new Date().toISOString() }).eq('id', assetId).eq('client_id', clientId).is('deleted_at', null)
  if (error) return { ok: false, error: setupNotInstalled(error) ? NOT_SET_UP : error.message }
  revalidatePath(`/dashboard/clients/${clientId}`)
  return { ok: true, data: undefined }
}

// ── Taking past work from the client's connected Meta pages ──────────────────

export interface MetaPost {
  id: string; caption: string; permalink: string | null; thumbUrl: string | null
  kind: string; postedAt: string | null; reach: number | null; interactions: number | null; account: string
}

/** The client's own posts, best first, to pick past work from. Reads only. */
export async function listClientMetaPosts(clientId: string): Promise<Result<{ connected: boolean; posts: MetaPost[] }>> {
  const auth = await requireReadPermission(PERMS.CLIENTS_VIEW)
  if (!auth.ok) return { ok: false, error: auth.error }
  if (!UUID.test(clientId)) return { ok: false, error: NOT_FOUND }
  const admin = createAdminClient()
  const me = await loadCurrentUser().catch(() => null)
  if (await clientOutOfScope(admin, me, clientId)) return { ok: false, error: NOT_FOUND }

  const accounts = await admin.from('social_accounts').select('id, name, username, platform')
    .eq('client_id', clientId).neq('status', 'disconnected')
  if (accounts.error) return { ok: true, data: { connected: false, posts: [] } } // Social Hub is not installed here.
  const byId = new Map(((accounts.data ?? []) as { id: string; name: string | null; username: string | null; platform: string }[])
    .map(a => [a.id, a.username ? `@${a.username}` : a.name ?? a.platform]))
  if (!byId.size) return { ok: true, data: { connected: false, posts: [] } }

  const { data, error } = await admin.from('social_media_items')
    .select('id, account_id, caption, media_product_type, media_type, permalink, thumbnail_url, media_url, posted_at, reach, total_interactions')
    .in('account_id', [...byId.keys()]).eq('is_story', false)
    .order('total_interactions', { ascending: false, nullsFirst: false }).limit(48)
  if (error) return { ok: false, error: error.message }
  type Row = {
    id: string; account_id: string; caption: string | null; media_product_type: string | null; media_type: string | null
    permalink: string | null; thumbnail_url: string | null; media_url: string | null; posted_at: string | null
    reach: number | null; total_interactions: number | null
  }
  return {
    ok: true,
    data: {
      connected: true,
      posts: ((data ?? []) as Row[]).map(r => ({
        id: r.id, caption: (r.caption ?? '').slice(0, 160), permalink: r.permalink,
        thumbUrl: r.thumbnail_url ?? (/video/i.test(r.media_type ?? '') ? null : r.media_url),
        kind: r.media_product_type ?? r.media_type ?? 'Post', postedAt: r.posted_at,
        reach: r.reach, interactions: r.total_interactions, account: byId.get(r.account_id) ?? '',
      })),
    },
  }
}

/** Keep the chosen posts as past work. Each is saved as a link to the post itself. */
export async function addClientMetaPosts(clientId: string, postIds: string[]): Promise<Result<ClientAsset[]>> {
  const auth = await editor(clientId)
  if (!auth.ok) return auth
  const ids = [...new Set((Array.isArray(postIds) ? postIds : []).filter(id => typeof id === 'string' && UUID.test(id)))].slice(0, 24)
  if (!ids.length) return { ok: false, error: 'Choose at least one post.' }
  const { admin } = auth
  // Only posts from THIS client's pages, whatever ids were sent.
  const { data: accounts } = await admin.from('social_accounts').select('id').eq('client_id', clientId)
  const accountIds = ((accounts ?? []) as { id: string }[]).map(a => a.id)
  if (!accountIds.length) return { ok: false, error: 'This client has no connected page.' }
  const { data: posts, error } = await admin.from('social_media_items')
    .select('id, caption, permalink, thumbnail_url, media_product_type').in('id', ids).in('account_id', accountIds)
  if (error) return { ok: false, error: error.message }
  const rows = ((posts ?? []) as { caption: string | null; permalink: string | null; thumbnail_url: string | null; media_product_type: string | null }[])
    .filter(p => cleanUrl(p.permalink))
    .map(p => ({
      client_id: clientId, kind: 'reference', source: 'meta', url: cleanUrl(p.permalink),
      title: (p.caption ?? '').replace(/\s+/g, ' ').trim().slice(0, 80) || `${p.media_product_type ?? 'Post'} from their page`,
      thumb_url: cleanUrl(p.thumbnail_url) || null, created_by: auth.employeeId,
    }))
  if (!rows.length) return { ok: false, error: 'Those posts have no link to keep.' }
  const inserted = await admin.from('client_assets').insert(rows).select(ASSET_COLUMNS)
  if (inserted.error) return { ok: false, error: setupNotInstalled(inserted.error) ? NOT_SET_UP : inserted.error.message }
  revalidatePath(`/dashboard/clients/${clientId}`)
  return { ok: true, data: await toClientAssets(admin, (inserted.data ?? []) as unknown as AssetRow[]) }
}

// ── Reading pasted text with AI ──────────────────────────────────────────────

/**
 * Pull the client's details out of pasted text (an agreement, a message, a
 * website's text). Nothing is saved: the page shows what was found and the
 * person chooses what to keep.
 */
export async function suggestClientSetup(clientId: string, text: string): Promise<Result<SetupSuggestion>> {
  const auth = await editor(clientId)
  if (!auth.ok) return auth
  const source = typeof text === 'string' ? text.trim().slice(0, 12_000) : ''
  if (source.length < 20) return { ok: false, error: 'Paste a little more text to read.' }
  if (!process.env.GROQ_API_KEY) return { ok: false, error: 'AI reading is not switched on here (no AI key). Use "Research on the web" instead, or type the details in.' }
  try {
    const raw = await callGroqJSON(SETUP_AI_SYSTEM, source, { maxTokens: 1800 })
    return { ok: true, data: suggestionFromAi(raw) }
  } catch {
    return { ok: false, error: 'The AI could not read that just now. Try again in a moment.' }
  }
}
