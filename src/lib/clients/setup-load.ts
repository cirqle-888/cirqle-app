import 'server-only'

import { loadServiceScope, isServiceRestricted } from '@/lib/scope/service-scope'
import type { CurrentUser } from '@/lib/permissions/check'
import { ASSET_KINDS, normalizeProfile, type AssetKind, type ClientAsset, type ClientSetupProfile } from './setup'

/** The private bucket a client's uploaded files live in. */
export const CLIENT_ASSET_BUCKET = 'client-assets'
/** How long an address for an uploaded file works once the page has been loaded. */
const OPEN_FOR_SECONDS = 60 * 60

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Admin = any

/** The table is not in this database yet: the migration has not been run. */
export function setupNotInstalled(error: { code?: string; message?: string } | null | undefined): boolean {
  return !!error && (error.code === 'PGRST205' || error.code === '42P01' || /does not exist|schema cache/i.test(error.message ?? ''))
}

/**
 * The client page's own rule, kept in one place for the setup page and every
 * setup action: a client whose services are all in other departments does not
 * exist for this person. (A client with no services yet is open to everyone.)
 */
export async function clientOutOfScope(admin: Admin, me: CurrentUser | null, clientId: string): Promise<boolean> {
  const scope = await loadServiceScope(admin, me, 'global')
  return isServiceRestricted(scope) && scope.clientServices.has(clientId) && !scope.visibleClientIds.has(clientId)
}

export async function readSetupProfile(admin: Admin, clientId: string): Promise<{ profile: ClientSetupProfile; installed: boolean }> {
  const { data, error } = await admin.from('client_setup').select('profile').eq('client_id', clientId).maybeSingle()
  if (error) {
    if (setupNotInstalled(error)) return { profile: normalizeProfile(null), installed: false }
    throw new Error(error.message)
  }
  return { profile: normalizeProfile(data?.profile), installed: true }
}

const ASSET_COLUMNS = 'id, kind, title, source, url, storage_path, thumb_url, mime_type, size_bytes, note, created_at'
type AssetRow = {
  id: string; kind: string; title: string; source: 'upload' | 'link' | 'meta'; url: string | null; storage_path: string | null
  thumb_url: string | null; mime_type: string | null; size_bytes: number | null; note: string | null; created_at: string
}

/** Rows as the page shows them. An upload gets a short-lived address; the storage path never leaves the server. */
export async function toClientAssets(admin: Admin, rows: AssetRow[]): Promise<ClientAsset[]> {
  const paths = rows.filter(r => r.source === 'upload' && r.storage_path).map(r => r.storage_path as string)
  const signed = new Map<string, string>()
  if (paths.length) {
    const { data } = await admin.storage.from(CLIENT_ASSET_BUCKET).createSignedUrls(paths, OPEN_FOR_SECONDS)
    for (const s of (data ?? []) as { path: string | null; signedUrl: string | null }[]) {
      if (s.path && s.signedUrl) signed.set(s.path, s.signedUrl)
    }
  }
  return rows.map(r => {
    const openUrl = r.source === 'upload' ? signed.get(r.storage_path ?? '') ?? null : r.url
    const isImage = (r.mime_type ?? '').startsWith('image/')
    return {
      id: r.id,
      kind: (ASSET_KINDS as readonly string[]).includes(r.kind) ? r.kind as AssetKind : 'document',
      title: r.title, source: r.source, openUrl,
      // A picture that was uploaded is its own thumbnail (an <img> never runs what is inside an SVG).
      thumbUrl: r.thumb_url ?? (r.source === 'upload' && isImage ? openUrl : null),
      mimeType: r.mime_type, sizeBytes: r.size_bytes, note: r.note, createdAt: r.created_at,
    }
  })
}

export async function readClientAssets(admin: Admin, clientId: string): Promise<{ assets: ClientAsset[]; installed: boolean }> {
  const { data, error } = await admin.from('client_assets').select(ASSET_COLUMNS)
    .eq('client_id', clientId).is('deleted_at', null).order('created_at', { ascending: false }).limit(500)
  if (error) {
    if (setupNotInstalled(error)) return { assets: [], installed: false }
    throw new Error(error.message)
  }
  return { assets: await toClientAssets(admin, (data ?? []) as AssetRow[]), installed: true }
}

export { ASSET_COLUMNS }
export type { AssetRow }
