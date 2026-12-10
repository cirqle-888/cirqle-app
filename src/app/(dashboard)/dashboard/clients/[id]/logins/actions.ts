'use server'

/**
 * Client logins — everything behind the "Logins" card on a client's page.
 *
 * These are client secrets, so the rules are strict and all of them are
 * enforced HERE, on the server:
 *
 *  - Three permissions. clients.logins_view sees platforms and usernames.
 *    clients.logins_manage adds, edits and deletes, and may type a new
 *    password but never read a saved one. clients.logins_reveal reads a saved
 *    password or secret note. Admins pass all three.
 *  - The client page's department rule applies to every action. For an action
 *    on one login, the client is read from the login's own row, never taken
 *    from the browser.
 *  - Passwords and notes are sealed (lib/vault/crypto) before they are stored,
 *    and are never sent back: the list carries only "has a password" flags.
 *    revealSecret returns one value, to one permitted person, and only AFTER
 *    its line in the access history has been written. If that line cannot be
 *    written, nothing is returned.
 *  - Nothing here logs a value, and no error message carries one.
 *
 * The reveal limit counts the caller's own lines in the access history, so it
 * holds across server instances (an in-memory counter would not).
 */

import { z } from 'zod'
import { createAdminClient } from '@/lib/supabase/server'
import { loadCurrentUser, requireAdminRead, requirePermission, requireReadPermission } from '@/lib/permissions/check'
import { PERMS } from '@/lib/permissions/keys'
import { clientOutOfScope, setupNotInstalled } from '@/lib/clients/setup-load'
import { VaultError, decryptSecret, encryptSecret, vaultProblem } from '@/lib/vault/crypto'
import {
  LABEL_MAX, NOTES_MAX, PASSWORD_MAX, PLATFORM_KEYS, RESTORE_DAYS, REVEAL_LIMIT, REVEAL_WINDOW_MINUTES, TWOFA_MAX, URL_MAX,
  USERNAME_MAX, isHttpUrl, looksLikeCode, platformLabel,
  type LoginEventAction, type LoginEventView, type LoginInput, type LoginView,
} from '@/lib/client-logins/rules'

type Result<T = undefined> = { ok: true; data: T } | { ok: false; error: string }
type Admin = ReturnType<typeof createAdminClient>

const NOT_FOUND = 'Client not found.'
const NO_LOGIN = 'That login was not found. Reload the page.'
const NOT_SET_UP = 'Logins need a database step that has not been run yet (migration 033).'
const NO_HISTORY = 'The access history could not be written, so nothing was shown. Try again.'
const SAVED_NO_HISTORY = 'Saved, but the access history could not be written. Tell the owner.'
const TOO_MANY = `Too many reveals. Wait ${REVEAL_WINDOW_MINUTES} minutes and try again.`

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const isUuid = (value: unknown): value is string => typeof value === 'string' && UUID.test(value)

/** Everything a login row holds. Only this file and lib/vault read it. */
interface Row {
  id: string; client_id: string; platform: string; label: string | null; login_url: string | null; username: string
  password_enc: string | null; twofa_note: string | null; notes_enc: string | null; owned_by: string
  password_updated_at: string | null; deleted_at: string | null
}
const COLUMNS = 'id, client_id, platform, label, login_url, username, password_enc, twofa_note, notes_enc, owned_by, password_updated_at, deleted_at'

/** What leaves the server for one login: built field by field, so a secret cannot ride along. */
function toView(row: Row): LoginView {
  return {
    id: row.id,
    platform: row.platform as LoginView['platform'],
    label: row.label,
    loginUrl: row.login_url,
    username: row.username,
    twofaNote: row.twofa_note,
    ownedBy: row.owned_by === 'cirqle' ? 'cirqle' : 'client',
    hasPassword: !!row.password_enc,
    hasNotes: !!row.notes_enc,
    passwordUpdatedAt: row.password_updated_at,
    deletedAt: row.deleted_at,
  }
}

const dbError = (error: { code?: string; message?: string }) => (setupNotInstalled(error) ? NOT_SET_UP : 'The database refused that. Try again.')
const restoreCutoff = () => new Date(Date.now() - RESTORE_DAYS * 86_400_000).toISOString()

type Guard = { ok: true; admin: Admin; employeeId: string } | { ok: false; error: string }

/** The caller passed the permission guard given as `auth`, and this client is one of theirs. */
async function forClient(clientId: string, auth: Awaited<ReturnType<typeof requirePermission>>): Promise<Guard> {
  if (!auth.ok) return { ok: false, error: auth.error }
  if (!isUuid(clientId)) return { ok: false, error: NOT_FOUND }
  const admin = createAdminClient()
  const me = await loadCurrentUser().catch(() => null)
  if (!me) return { ok: false, error: 'Not signed in.' }
  const { data: client } = await admin.from('clients').select('id').eq('id', clientId).maybeSingle()
  if (!client) return { ok: false, error: NOT_FOUND }
  if (await clientOutOfScope(admin, me, clientId)) return { ok: false, error: NOT_FOUND }
  return { ok: true, admin, employeeId: auth.employeeId }
}

/**
 * The caller holds `key`, and the login belongs to a client of theirs. The
 * client comes from the login's row: a client id from the browser is not used.
 */
async function forLogin(loginId: string, key: string): Promise<(Guard & { ok: true; row: Row }) | { ok: false; error: string }> {
  const auth = await requirePermission(key)
  if (!auth.ok) return { ok: false, error: auth.error }
  if (!isUuid(loginId)) return { ok: false, error: NO_LOGIN }
  const admin = createAdminClient()
  const me = await loadCurrentUser().catch(() => null)
  if (!me) return { ok: false, error: 'Not signed in.' }
  const { data, error } = await admin.from('client_logins').select(COLUMNS).eq('id', loginId).maybeSingle()
  if (error) return { ok: false, error: dbError(error) }
  const row = data as Row | null
  if (!row) return { ok: false, error: NO_LOGIN }
  if (await clientOutOfScope(admin, me, row.client_id)) return { ok: false, error: NO_LOGIN }
  return { ok: true, admin, employeeId: auth.employeeId, row }
}

/** One line in the access history. False when it could not be written. */
async function record(admin: Admin, action: LoginEventAction, row: { id: string; client_id: string }, actorId: string): Promise<boolean> {
  try {
    const { error } = await admin.from('client_login_events')
      .insert({ login_id: row.id, client_id: row.client_id, action, actor_id: actorId })
    return !error
  } catch {
    return false
  }
}

const Input = z.object({
  platform: z.enum(PLATFORM_KEYS, 'Choose a platform.'),
  label: z.string().trim().max(LABEL_MAX, `Keep the label under ${LABEL_MAX} characters.`),
  loginUrl: z.string().trim().max(URL_MAX, 'That link is too long.')
    .refine(v => v === '' || isHttpUrl(v), 'The link must start with http:// or https://.'),
  username: z.string().trim().min(1, 'Enter the username or email.').max(USERNAME_MAX, `Keep the username under ${USERNAME_MAX} characters.`),
  // Not trimmed: a password may begin or end with a space.
  password: z.string().max(PASSWORD_MAX, `Keep the password under ${PASSWORD_MAX} characters.`),
  twofaNote: z.string().trim().max(TWOFA_MAX, `Keep the 2FA note under ${TWOFA_MAX} characters.`)
    .refine(v => !looksLikeCode(v), 'Say where the code comes from (for example "owner\'s phone"). Do not put codes, numbers or setup keys here.'),
  notes: z.string().max(NOTES_MAX, `Keep the notes under ${NOTES_MAX} characters.`),
  ownedBy: z.enum(['client', 'cirqle'], 'Choose whose account it is.'),
})

/** The form, checked. The error never quotes what was typed. */
function parse(input: LoginInput): Result<z.infer<typeof Input>> {
  const parsed = Input.safeParse(input)
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? 'Check the form.' }
  return { ok: true, data: parsed.data }
}

const vaultMessage = (e: unknown) => (e instanceof VaultError ? e.message : 'The value could not be encrypted, so nothing was saved.')

// ── Read ─────────────────────────────────────────────────────────────────────

export interface LoginList {
  logins: LoginView[]
  /** Deleted in the last 30 days. Only for someone who may manage logins. */
  deleted: LoginView[]
  installed: boolean
  /** Null when passwords can be saved and revealed; otherwise why not. */
  vaultProblem: string | null
}

/** A client's logins: platforms and usernames. Never a password or a note. */
export async function listLogins(clientId: string): Promise<Result<LoginList>> {
  const guard = await forClient(clientId, await requireReadPermission(PERMS.CLIENTS_LOGINS_VIEW))
  if (!guard.ok) return guard
  const { data, error } = await guard.admin.from('client_logins').select(COLUMNS).eq('client_id', clientId).order('created_at', { ascending: true })
  if (error) {
    if (setupNotInstalled(error)) return { ok: true, data: { logins: [], deleted: [], installed: false, vaultProblem: null } }
    return { ok: false, error: dbError(error) }
  }
  const rows = (data ?? []) as Row[]
  const me = await loadCurrentUser().catch(() => null)
  const mayManage = !!me && (me.isAdmin || me.permissions.has(PERMS.CLIENTS_LOGINS_MANAGE))
  const cutoff = restoreCutoff()
  return {
    ok: true,
    data: {
      logins: rows.filter(r => !r.deleted_at).map(toView),
      deleted: mayManage ? rows.filter(r => r.deleted_at && r.deleted_at > cutoff).map(toView) : [],
      installed: true,
      vaultProblem: vaultProblem(),
    },
  }
}

/** The last 50 lines of this client's access history. Admins only. People are shown by CQID. */
export async function listLoginEvents(clientId: string): Promise<Result<LoginEventView[]>> {
  const auth = await requireAdminRead()
  if (!auth.ok) return { ok: false, error: auth.error }
  if (!isUuid(clientId)) return { ok: false, error: NOT_FOUND }
  const admin = createAdminClient()
  const { data, error } = await admin.from('client_login_events')
    .select('id, login_id, action, actor_id, at').eq('client_id', clientId).order('at', { ascending: false }).limit(50)
  if (error) return { ok: false, error: dbError(error) }
  const events = (data ?? []) as { id: string; login_id: string | null; action: LoginEventAction; actor_id: string | null; at: string }[]
  const actorIds = [...new Set(events.map(e => e.actor_id).filter(isUuid))]
  const loginIds = [...new Set(events.map(e => e.login_id).filter(isUuid))]
  const [people, logins] = await Promise.all([
    actorIds.length ? admin.from('employees').select('id, cqid').in('id', actorIds) : Promise.resolve({ data: [] }),
    loginIds.length ? admin.from('client_logins').select('id, platform, label, username').in('id', loginIds) : Promise.resolve({ data: [] }),
  ])
  const cqid = new Map(((people.data ?? []) as { id: string; cqid: string }[]).map(p => [p.id, p.cqid]))
  const named = new Map(((logins.data ?? []) as { id: string; platform: string; label: string | null; username: string }[])
    .map(l => [l.id, `${platformLabel(l.platform)} · ${l.label || l.username}`]))
  return {
    ok: true,
    data: events.map(e => ({
      id: e.id, action: e.action, at: e.at,
      who: (e.actor_id && cqid.get(e.actor_id)) || 'Someone',
      what: (e.login_id && named.get(e.login_id)) || 'a removed login',
    })),
  }
}

// ── Write ────────────────────────────────────────────────────────────────────

/** A new login. The password and notes are sealed before they are stored and are not returned. */
export async function createLogin(clientId: string, input: LoginInput): Promise<Result<LoginView>> {
  const guard = await forClient(clientId, await requirePermission(PERMS.CLIENTS_LOGINS_MANAGE))
  if (!guard.ok) return guard
  const form = parse(input)
  if (!form.ok) return form
  const f = form.data
  const id = crypto.randomUUID()
  let password: string | null = null
  let notes: string | null = null
  try {
    if (f.password) password = encryptSecret(f.password, id, 'password')
    if (f.notes.trim()) notes = encryptSecret(f.notes, id, 'notes')
  } catch (e) {
    return { ok: false, error: vaultMessage(e) }
  }
  const now = new Date().toISOString()
  const { data, error } = await guard.admin.from('client_logins').insert({
    id, client_id: clientId, platform: f.platform, label: f.label || null, login_url: f.loginUrl || null, username: f.username,
    password_enc: password, twofa_note: f.twofaNote || null, notes_enc: notes, owned_by: f.ownedBy,
    password_updated_at: password ? now : null, created_by: guard.employeeId, updated_by: guard.employeeId,
  }).select(COLUMNS).single()
  if (error || !data) return { ok: false, error: error ? dbError(error) : NO_LOGIN }
  const row = data as Row
  if (!await record(guard.admin, 'created', row, guard.employeeId)) return { ok: false, error: SAVED_NO_HISTORY }
  return { ok: true, data: toView(row) }
}

/** Change a login. An empty password or notes field leaves the saved one as it is. */
export async function updateLogin(loginId: string, input: LoginInput): Promise<Result<LoginView>> {
  const guard = await forLogin(loginId, PERMS.CLIENTS_LOGINS_MANAGE)
  if (!guard.ok) return guard
  if (guard.row.deleted_at) return { ok: false, error: NO_LOGIN }
  const form = parse(input)
  if (!form.ok) return form
  const f = form.data
  const now = new Date().toISOString()
  const change: Record<string, unknown> = {
    platform: f.platform, label: f.label || null, login_url: f.loginUrl || null, username: f.username,
    twofa_note: f.twofaNote || null, owned_by: f.ownedBy, updated_by: guard.employeeId, updated_at: now,
  }
  try {
    if (f.password) { change.password_enc = encryptSecret(f.password, loginId, 'password'); change.password_updated_at = now }
    if (f.notes.trim()) change.notes_enc = encryptSecret(f.notes, loginId, 'notes')
  } catch (e) {
    return { ok: false, error: vaultMessage(e) }
  }
  const { data, error } = await guard.admin.from('client_logins').update(change).eq('id', loginId).select(COLUMNS).single()
  if (error || !data) return { ok: false, error: error ? dbError(error) : NO_LOGIN }
  const row = data as Row
  if (!await record(guard.admin, 'updated', row, guard.employeeId)) return { ok: false, error: SAVED_NO_HISTORY }
  return { ok: true, data: toView(row) }
}

/** Take the saved password, or the saved notes, off a login. The only way either is cleared. */
export async function removeSecret(loginId: string, field: 'password' | 'notes'): Promise<Result<LoginView>> {
  const guard = await forLogin(loginId, PERMS.CLIENTS_LOGINS_MANAGE)
  if (!guard.ok) return guard
  if (guard.row.deleted_at || (field !== 'password' && field !== 'notes')) return { ok: false, error: NO_LOGIN }
  const now = new Date().toISOString()
  const change = field === 'password'
    ? { password_enc: null, password_updated_at: null, updated_by: guard.employeeId, updated_at: now }
    : { notes_enc: null, updated_by: guard.employeeId, updated_at: now }
  const { data, error } = await guard.admin.from('client_logins').update(change).eq('id', loginId).select(COLUMNS).single()
  if (error || !data) return { ok: false, error: error ? dbError(error) : NO_LOGIN }
  const row = data as Row
  if (!await record(guard.admin, 'updated', row, guard.employeeId)) return { ok: false, error: SAVED_NO_HISTORY }
  return { ok: true, data: toView(row) }
}

/** Soft delete: the login leaves the card and can be restored for 30 days. */
export async function deleteLogin(loginId: string): Promise<Result> {
  const guard = await forLogin(loginId, PERMS.CLIENTS_LOGINS_MANAGE)
  if (!guard.ok) return guard
  if (guard.row.deleted_at) return { ok: true, data: undefined }
  const now = new Date().toISOString()
  const { error } = await guard.admin.from('client_logins').update({ deleted_at: now, updated_by: guard.employeeId, updated_at: now }).eq('id', loginId)
  if (error) return { ok: false, error: dbError(error) }
  // Logins of this client that were deleted more than 30 days ago go for good.
  await guard.admin.from('client_logins').delete().eq('client_id', guard.row.client_id).lt('deleted_at', restoreCutoff())
  if (!await record(guard.admin, 'deleted', guard.row, guard.employeeId)) return { ok: false, error: SAVED_NO_HISTORY }
  return { ok: true, data: undefined }
}

/** Bring back a login deleted in the last 30 days. */
export async function restoreLogin(loginId: string): Promise<Result<LoginView>> {
  const guard = await forLogin(loginId, PERMS.CLIENTS_LOGINS_MANAGE)
  if (!guard.ok) return guard
  if (!guard.row.deleted_at) return { ok: true, data: toView(guard.row) }
  if (guard.row.deleted_at <= restoreCutoff()) return { ok: false, error: `That login was deleted more than ${RESTORE_DAYS} days ago and cannot be restored.` }
  const { data, error } = await guard.admin.from('client_logins')
    .update({ deleted_at: null, updated_by: guard.employeeId, updated_at: new Date().toISOString() }).eq('id', loginId).select(COLUMNS).single()
  if (error || !data) return { ok: false, error: error ? dbError(error) : NO_LOGIN }
  const row = data as Row
  if (!await record(guard.admin, 'restored', row, guard.employeeId)) return { ok: false, error: SAVED_NO_HISTORY }
  return { ok: true, data: toView(row) }
}

// ── Reveal ───────────────────────────────────────────────────────────────────

/**
 * One saved password or secret note, for someone who may reveal it.
 *
 * The line in the access history is written BEFORE the value is returned; if
 * it cannot be written the value is not returned. At most 30 reveals and
 * copies per person in 10 minutes.
 */
export async function revealSecret(
  loginId: string, field: 'password' | 'notes', purpose: 'reveal' | 'copy',
): Promise<Result<{ value: string }>> {
  const guard = await forLogin(loginId, PERMS.CLIENTS_LOGINS_REVEAL)
  if (!guard.ok) return guard
  if (guard.row.deleted_at) return { ok: false, error: NO_LOGIN }
  if (field !== 'password' && field !== 'notes') return { ok: false, error: NO_LOGIN }
  if (purpose !== 'reveal' && purpose !== 'copy') return { ok: false, error: NO_LOGIN }
  const sealed = field === 'password' ? guard.row.password_enc : guard.row.notes_enc
  if (!sealed) return { ok: false, error: field === 'password' ? 'No password is saved for this login.' : 'No notes are saved for this login.' }

  const since = new Date(Date.now() - REVEAL_WINDOW_MINUTES * 60_000).toISOString()
  const { count, error: countError } = await guard.admin.from('client_login_events')
    .select('id', { count: 'exact', head: true }).eq('actor_id', guard.employeeId)
    .in('action', ['password_revealed', 'password_copied', 'notes_revealed']).gte('at', since)
  if (countError) return { ok: false, error: NO_HISTORY }
  if ((count ?? 0) >= REVEAL_LIMIT) return { ok: false, error: TOO_MANY }

  let value: string
  try {
    value = decryptSecret(sealed, loginId, field)
  } catch (e) {
    return { ok: false, error: e instanceof VaultError ? e.message : 'This saved value could not be opened.' }
  }
  const action: LoginEventAction = field === 'notes' ? 'notes_revealed' : purpose === 'copy' ? 'password_copied' : 'password_revealed'
  if (!await record(guard.admin, action, guard.row, guard.employeeId)) return { ok: false, error: NO_HISTORY }
  return { ok: true, data: { value } }
}
