'use client'

/**
 * The "Logins" card on a client's page: the accounts Cirqle manages for them.
 *
 * What the browser is trusted with is deliberately little. The list it loads
 * has no password in it, only "one is saved". A password reaches this file in
 * two ways, and both are short:
 *   - Reveal: held in state for 20 seconds, then dropped and masked again.
 *   - Copy:   never put in state or on screen; it goes from the server's
 *             answer straight to the clipboard, which is cleared 30 seconds
 *             later if the page still has focus (best effort).
 * It is never written to storage, the address, the console or an error
 * report. The server decides who may do either (logins/actions.ts) and writes
 * the access history before it answers.
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import {
  Briefcase, Camera, Check, Code, Copy, ExternalLink, Eye, EyeOff, Globe, History, KeyRound, Loader2, Mail, MessageCircle,
  Pencil, Plus, RotateCcw, Search, Server, StickyNote, Trash2, Users, Video, Wand2, X,
} from 'lucide-react'
import { ModalOverlay } from '@/components/ui/modal-overlay'
import Select from '@/components/ui/select'
import { copyToClipboard } from '@/lib/clipboard'
import { formatDate, formatDateTime } from '@/lib/utils/format-date'
import {
  createLogin, deleteLogin, listLoginEvents, listLogins, removeSecret, restoreLogin, revealSecret, updateLogin,
} from '@/app/(dashboard)/dashboard/clients/[id]/logins/actions'
import {
  CLIPBOARD_SECONDS, EVENT_LABEL, LABEL_MAX, LOGIN_PLATFORMS, NOTES_MAX, OWNER_LABEL, PASSWORD_MAX, REVEAL_SECONDS, TWOFA_MAX,
  USERNAME_MAX, generatePassword, platformLabel,
  type LoginEventView, type LoginInput, type LoginPlatform, type LoginView,
} from '@/lib/client-logins/rules'

const ICONS: Record<LoginPlatform, typeof KeyRound> = {
  instagram: Camera, facebook: Users, meta_business: Briefcase, google_account: Search, google_business: Search, youtube: Video,
  tiktok: Video, linkedin: Briefcase, x: MessageCircle, snapchat: MessageCircle, whatsapp_business: MessageCircle,
  website_admin: Globe, hosting: Server, domain: Globe, email: Mail, github: Code, vercel: Server, other: KeyRound,
}

const field = 'w-full rounded-lg border border-border bg-background px-3 py-2 text-sm outline-none focus:border-primary'
const iconBtn = 'inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-muted-foreground hover:bg-secondary hover:text-foreground disabled:opacity-50'

interface Props {
  clientId: string
  canManage: boolean
  canReveal: boolean
  isAdmin: boolean
}

/** A secret on screen for a short while: which login, which field, and the value. */
type Shown = { id: string; field: 'password' | 'notes'; value: string } | null

export function LoginsPanel({ clientId, canManage, canReveal, isAdmin }: Props) {
  const [logins, setLogins] = useState<LoginView[] | null>(null)
  const [deleted, setDeleted] = useState<LoginView[]>([])
  const [installed, setInstalled] = useState(true)
  const [vaultProblem, setVaultProblem] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [note, setNote] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [shown, setShown] = useState<Shown>(null)
  const [form, setForm] = useState<{ login: LoginView | null } | null>(null)
  const [confirmDelete, setConfirmDelete] = useState<LoginView | null>(null)
  const [history, setHistory] = useState(false)
  const hideTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const clipTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const noteTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  const apply = useCallback((res: Awaited<ReturnType<typeof listLogins>> | null) => {
    if (!res) { setError('Logins could not be loaded. Reload the page.'); setLogins([]); return }
    if (!res.ok) { setError(res.error); setLogins([]); return }
    setError(null)
    setLogins(res.data.logins); setDeleted(res.data.deleted); setInstalled(res.data.installed); setVaultProblem(res.data.vaultProblem)
  }, [])
  const load = useCallback(() => listLogins(clientId).catch(() => null).then(apply), [clientId, apply])

  useEffect(() => {
    let live = true
    listLogins(clientId).catch(() => null).then(res => { if (live) apply(res) })
    return () => { live = false }
  }, [clientId, apply])

  const hide = useCallback(() => {
    if (hideTimer.current) clearTimeout(hideTimer.current)
    hideTimer.current = null
    setShown(null)
  }, [])

  // A revealed value does not outlive the card, or a tab left in the background.
  useEffect(() => {
    const onHidden = () => { if (document.hidden) hide() }
    document.addEventListener('visibilitychange', onHidden)
    return () => {
      document.removeEventListener('visibilitychange', onHidden)
      if (hideTimer.current) clearTimeout(hideTimer.current)
      if (noteTimer.current) clearTimeout(noteTimer.current)
    }
  }, [hide])

  const say = (text: string) => {
    setNote(text)
    if (noteTimer.current) clearTimeout(noteTimer.current)
    noteTimer.current = setTimeout(() => setNote(null), 4000)
  }

  const reveal = async (login: LoginView, which: 'password' | 'notes') => {
    if (shown?.id === login.id && shown.field === which) { hide(); return }
    setBusy(`${login.id}:${which}`); setError(null)
    const res = await revealSecret(login.id, which, 'reveal').catch(() => null)
    setBusy(null)
    if (!res || !res.ok) { setError(res ? res.error : 'That did not work. Try again.'); return }
    if (hideTimer.current) clearTimeout(hideTimer.current)
    setShown({ id: login.id, field: which, value: res.data.value })
    hideTimer.current = setTimeout(hide, REVEAL_SECONDS * 1000)
  }

  const copyPassword = async (login: LoginView) => {
    setBusy(`${login.id}:copy`); setError(null)
    const res = await revealSecret(login.id, 'password', 'copy').catch(() => null)
    setBusy(null)
    if (!res || !res.ok) { setError(res ? res.error : 'That did not work. Try again.'); return }
    const copied = await copyToClipboard(res.data.value)
    if (!copied) { setError('The password could not be copied here. Use the eye button instead.'); return }
    say(`Password copied. It is cleared from the clipboard in ${CLIPBOARD_SECONDS} seconds.`)
    if (clipTimer.current) clearTimeout(clipTimer.current)
    // Best effort: a browser only lets a focused page write to the clipboard.
    clipTimer.current = setTimeout(() => {
      if (document.hasFocus()) void navigator.clipboard?.writeText(' ').catch(() => {})
    }, CLIPBOARD_SECONDS * 1000)
  }

  const copyUsername = async (login: LoginView) => {
    if (await copyToClipboard(login.username)) say('Username copied')
  }

  const remove = async (login: LoginView) => {
    setConfirmDelete(null); setBusy(`${login.id}:delete`); setError(null)
    const res = await deleteLogin(login.id).catch(() => null)
    setBusy(null)
    if (!res || !res.ok) setError(res ? res.error : 'That did not work. Try again.')
    else say('Deleted. It can be restored for 30 days.')
    hide(); void load()
  }

  const restore = async (login: LoginView) => {
    setBusy(`${login.id}:restore`); setError(null)
    const res = await restoreLogin(login.id).catch(() => null)
    setBusy(null)
    if (!res || !res.ok) setError(res ? res.error : 'That did not work. Try again.')
    void load()
  }

  return (
    <div id="client-logins" className="scroll-mt-24 overflow-hidden rounded-2xl border border-border bg-card">
      <div className="flex items-center justify-between gap-3 border-b border-border/60 px-5 py-3.5">
        <h2 className="flex items-center gap-2 text-sm font-semibold"><KeyRound className="h-4 w-4 text-muted-foreground" /> Logins</h2>
        {canManage && installed && (
          <button type="button" onClick={() => setForm({ login: null })} className="flex items-center gap-1 text-xs font-medium text-primary hover:opacity-80">
            <Plus className="h-3.5 w-3.5" /> Add login
          </button>
        )}
      </div>

      {error && <p role="alert" className="border-b border-border/60 px-5 py-2.5 text-xs leading-relaxed text-red-400">{error}</p>}
      {note && <p role="status" className="border-b border-border/60 px-5 py-2.5 text-xs text-emerald-500">{note}</p>}
      {installed && vaultProblem && (canManage || canReveal) && (
        <p className="border-b border-border/60 px-5 py-2.5 text-xs leading-relaxed text-amber-500">
          {vaultProblem}. Usernames work; passwords cannot be saved or revealed until the owner sets it.
        </p>
      )}

      {logins === null ? (
        <p className="flex items-center gap-2 px-5 py-6 text-xs text-muted-foreground"><Loader2 className="h-3.5 w-3.5 animate-spin" /> Loading…</p>
      ) : !installed ? (
        <p className="px-5 py-6 text-xs leading-relaxed text-muted-foreground">Logins need a database step that has not been run yet (migration 033).</p>
      ) : logins.length === 0 ? (
        <p className="px-5 py-6 text-xs leading-relaxed text-muted-foreground">No logins saved yet — add the accounts Cirqle manages for this client.</p>
      ) : (
        <ul className="divide-y divide-border/60">
          {logins.map(login => {
            const Icon = ICONS[login.platform] ?? KeyRound
            const passwordShown = shown?.id === login.id && shown.field === 'password' ? shown.value : null
            const notesShown = shown?.id === login.id && shown.field === 'notes' ? shown.value : null
            return (
              <li key={login.id} className="px-5 py-3.5">
                <div className="flex items-start gap-3">
                  <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-secondary text-muted-foreground"><Icon className="h-4 w-4" /></span>
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                      <p className="text-sm font-medium">{platformLabel(login.platform)}</p>
                      {login.label && <p className="truncate text-xs text-muted-foreground">{login.label}</p>}
                      <span className="rounded-full border border-border px-2 py-0.5 text-[10px] font-medium text-muted-foreground">{OWNER_LABEL[login.ownedBy]}</span>
                    </div>

                    <div className="mt-1.5 flex items-center gap-1">
                      <p className="min-w-0 flex-1 truncate font-mono text-xs text-foreground/90">{login.username}</p>
                      <button type="button" onClick={() => copyUsername(login)} className={iconBtn} aria-label={`Copy username for ${platformLabel(login.platform)}`}><Copy className="h-3.5 w-3.5" /></button>
                    </div>

                    <div className="flex items-center gap-1">
                      {login.hasPassword ? (
                        <>
                          <p className="min-w-0 flex-1 break-all font-mono text-xs text-foreground/90">{passwordShown ?? '••••••••'}</p>
                          {canReveal && (
                            <>
                              <button type="button" disabled={busy === `${login.id}:password`} onClick={() => reveal(login, 'password')} className={iconBtn}
                                aria-label={passwordShown !== null ? 'Hide password' : `Show password for ${REVEAL_SECONDS} seconds`}>
                                {busy === `${login.id}:password` ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : passwordShown !== null ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                              </button>
                              <button type="button" disabled={busy === `${login.id}:copy`} onClick={() => copyPassword(login)} className={iconBtn} aria-label="Copy password without showing it">
                                {busy === `${login.id}:copy` ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Copy className="h-3.5 w-3.5" />}
                              </button>
                            </>
                          )}
                        </>
                      ) : (
                        <p className="flex-1 py-2 text-xs text-muted-foreground">Password not saved</p>
                      )}
                    </div>

                    <div className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
                      {login.hasPassword && login.passwordUpdatedAt && <span>Last changed {formatDate(login.passwordUpdatedAt)}</span>}
                      {login.twofaNote && <span>2FA: {login.twofaNote}</span>}
                      {login.loginUrl && (
                        <a href={login.loginUrl} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-primary hover:opacity-80">
                          Open login page <ExternalLink className="h-3 w-3" />
                        </a>
                      )}
                      {login.hasNotes && canReveal && (
                        <button type="button" disabled={busy === `${login.id}:notes`} onClick={() => reveal(login, 'notes')} className="inline-flex items-center gap-1 text-primary hover:opacity-80">
                          <StickyNote className="h-3 w-3" /> {notesShown !== null ? 'Hide notes' : 'Show secret notes'}
                        </button>
                      )}
                      {login.hasNotes && !canReveal && <span className="inline-flex items-center gap-1"><StickyNote className="h-3 w-3" /> Has secret notes</span>}
                    </div>
                    {notesShown !== null && <p className="mt-2 whitespace-pre-wrap break-words rounded-lg bg-secondary/50 px-3 py-2 text-xs leading-relaxed">{notesShown}</p>}
                  </div>

                  {canManage && (
                    <div className="flex shrink-0 items-center">
                      <button type="button" onClick={() => { hide(); setForm({ login }) }} className={iconBtn} aria-label={`Edit ${platformLabel(login.platform)} login`}><Pencil className="h-3.5 w-3.5" /></button>
                      <button type="button" disabled={busy === `${login.id}:delete`} onClick={() => setConfirmDelete(login)} className={iconBtn} aria-label={`Delete ${platformLabel(login.platform)} login`}><Trash2 className="h-3.5 w-3.5" /></button>
                    </div>
                  )}
                </div>
              </li>
            )
          })}
        </ul>
      )}

      {canManage && deleted.length > 0 && (
        <div className="border-t border-border/60 px-5 py-3">
          <p className="mb-1.5 text-[11px] font-medium uppercase tracking-wider text-muted-foreground">Deleted in the last 30 days</p>
          <ul className="space-y-1">
            {deleted.map(login => (
              <li key={login.id} className="flex items-center gap-2 text-xs text-muted-foreground">
                <span className="min-w-0 flex-1 truncate">{platformLabel(login.platform)} · {login.label || login.username}</span>
                <button type="button" disabled={busy === `${login.id}:restore`} onClick={() => restore(login)} className="inline-flex items-center gap-1 font-medium text-primary hover:opacity-80">
                  <RotateCcw className="h-3 w-3" /> Restore
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}

      {isAdmin && installed && (
        <div className="border-t border-border/60 px-5 py-2.5">
          <button type="button" onClick={() => setHistory(true)} className="inline-flex items-center gap-1.5 text-xs text-muted-foreground hover:text-foreground">
            <History className="h-3.5 w-3.5" /> Access history
          </button>
        </div>
      )}

      {form && (
        <LoginForm clientId={clientId} login={form.login} vaultProblem={vaultProblem} onClose={() => setForm(null)}
          onSaved={text => { setForm(null); say(text); void load() }} />
      )}
      {confirmDelete && (
        <ModalOverlay onClose={() => setConfirmDelete(null)} isConfirmation>
          <div className="w-full max-w-sm rounded-2xl border border-border bg-card p-5 shadow-2xl">
            <h3 className="text-sm font-semibold">Delete this login?</h3>
            <p className="mt-1.5 text-xs leading-relaxed text-muted-foreground">
              {platformLabel(confirmDelete.platform)} · {confirmDelete.label || confirmDelete.username}. It can be restored for 30 days, then it is removed for good.
            </p>
            <div className="mt-4 flex justify-end gap-2">
              <button type="button" onClick={() => setConfirmDelete(null)} className="h-9 rounded-lg border border-border px-3 text-xs font-medium hover:bg-secondary">Cancel</button>
              <button type="button" onClick={() => remove(confirmDelete)} className="h-9 rounded-lg bg-red-500 px-3 text-xs font-medium text-white hover:opacity-90">Delete</button>
            </div>
          </div>
        </ModalOverlay>
      )}
      {history && <HistoryDialog clientId={clientId} onClose={() => setHistory(false)} />}
    </div>
  )
}

// ── Add / Edit ───────────────────────────────────────────────────────────────

const EMPTY: LoginInput = { platform: 'instagram', label: '', loginUrl: '', username: '', password: '', twofaNote: '', notes: '', ownedBy: 'client' }

function Labelled({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <label className="block">
      <span className="mb-1 block text-xs font-medium">{label}</span>
      {children}
      {hint && <span className="mt-1 block text-[11px] leading-relaxed text-muted-foreground">{hint}</span>}
    </label>
  )
}

function LoginForm({ clientId, login, vaultProblem, onClose, onSaved }: {
  clientId: string; login: LoginView | null; vaultProblem: string | null; onClose: () => void; onSaved: (text: string) => void
}) {
  // The saved password and notes are never loaded here: both boxes start empty, and empty means "leave as it is".
  const [values, setValues] = useState<LoginInput>(() => login
    ? { platform: login.platform, label: login.label ?? '', loginUrl: login.loginUrl ?? '', username: login.username, password: '', twofaNote: login.twofaNote ?? '', notes: '', ownedBy: login.ownedBy }
    : EMPTY)
  const [showPassword, setShowPassword] = useState(false)
  const [generated, setGenerated] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [hasPassword, setHasPassword] = useState(!!login?.hasPassword)
  const [hasNotes, setHasNotes] = useState(!!login?.hasNotes)
  const set = (patch: Partial<LoginInput>) => setValues(v => ({ ...v, ...patch }))

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (saving) return
    setSaving(true); setError(null)
    const res = await (login ? updateLogin(login.id, values) : createLogin(clientId, values)).catch(() => null)
    setSaving(false)
    if (!res || !res.ok) { setError(res ? res.error : 'That did not work. Try again.'); return }
    // Drop what was typed before the dialog goes.
    setValues(EMPTY)
    onSaved(login ? 'Login saved' : 'Login added')
  }

  const clear = async (which: 'password' | 'notes') => {
    if (!login || saving) return
    setSaving(true); setError(null)
    const res = await removeSecret(login.id, which).catch(() => null)
    setSaving(false)
    if (!res || !res.ok) { setError(res ? res.error : 'That did not work. Try again.'); return }
    if (which === 'password') setHasPassword(false); else setHasNotes(false)
  }

  return (
    <ModalOverlay onClose={onClose} sheetOnMobile>
      <div className="max-h-[90dvh] w-full overflow-y-auto rounded-t-2xl border border-border bg-card shadow-2xl sm:max-w-lg sm:rounded-2xl">
        <div className="sticky top-0 z-10 flex items-center justify-between rounded-t-2xl border-b border-border bg-card px-6 py-4">
          <h2 className="font-semibold">{login ? 'Edit login' : 'Add login'}</h2>
          <button type="button" onClick={onClose} aria-label="Close" className="text-muted-foreground hover:text-foreground"><X className="h-4 w-4" /></button>
        </div>
        <form onSubmit={submit} autoComplete="off" className="space-y-4 p-6">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <Labelled label="Platform">
              <Select value={values.platform} onChange={e => set({ platform: e.target.value })} className={field} aria-label="Platform">
                {LOGIN_PLATFORMS.map(([key, name]) => <option key={key} value={key}>{name}</option>)}
              </Select>
            </Labelled>
            <Labelled label="Whose account">
              <Select value={values.ownedBy} onChange={e => set({ ownedBy: e.target.value })} className={field} aria-label="Whose account">
                <option value="client">{OWNER_LABEL.client}</option>
                <option value="cirqle">{OWNER_LABEL.cirqle}</option>
              </Select>
            </Labelled>
          </div>
          <Labelled label="Label (optional)">
            <input value={values.label} maxLength={LABEL_MAX} onChange={e => set({ label: e.target.value })} className={field} placeholder="e.g. Main page" />
          </Labelled>
          <Labelled label="Username or email">
            <input value={values.username} maxLength={USERNAME_MAX} required onChange={e => set({ username: e.target.value })} className={field} autoComplete="off" autoCapitalize="none" spellCheck={false} />
          </Labelled>
          <Labelled label="Password (optional)"
            hint={vaultProblem ? `${vaultProblem}. A password cannot be saved yet.` : hasPassword ? 'A password is saved. Leave this empty to keep it, or type a new one to replace it.' : undefined}>
            <div className="flex items-center gap-1.5">
              <input type={showPassword ? 'text' : 'password'} value={values.password} maxLength={PASSWORD_MAX} disabled={!!vaultProblem}
                onChange={e => { set({ password: e.target.value }); setGenerated(false) }} className={`${field} font-mono`}
                autoComplete={generated ? 'new-password' : 'off'} autoCapitalize="none" spellCheck={false} data-1p-ignore data-lpignore="true" />
              <button type="button" onClick={() => setShowPassword(s => !s)} className={iconBtn} aria-label={showPassword ? 'Hide what you typed' : 'Show what you typed'}>
                {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
              </button>
              <button type="button" disabled={!!vaultProblem} onClick={() => { set({ password: generatePassword() }); setGenerated(true); setShowPassword(true) }}
                className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-lg border border-border px-2.5 text-xs font-medium hover:bg-secondary disabled:opacity-50">
                <Wand2 className="h-3.5 w-3.5" /> Generate
              </button>
            </div>
          </Labelled>
          {login && hasPassword && (
            <button type="button" onClick={() => clear('password')} className="-mt-2 text-[11px] font-medium text-red-400 hover:opacity-80">Remove the saved password</button>
          )}
          <Labelled label="Login page (optional)">
            <input type="url" value={values.loginUrl} onChange={e => set({ loginUrl: e.target.value })} className={field} placeholder="https://" autoCapitalize="none" spellCheck={false} />
          </Labelled>
          <Labelled label="2FA note (optional)" hint="Where the code comes from, e.g. “owner’s phone”. Never the code itself.">
            <input value={values.twofaNote} maxLength={TWOFA_MAX} onChange={e => set({ twofaNote: e.target.value })} className={field} />
          </Labelled>
          <Labelled label="Secret notes (optional)"
            hint={hasNotes ? 'Notes are saved. Leave this empty to keep them, or type new notes to replace them.' : 'Stored encrypted, like the password. For recovery emails, security answers and the like.'}>
            <textarea value={values.notes} maxLength={NOTES_MAX} rows={3} disabled={!!vaultProblem} onChange={e => set({ notes: e.target.value })}
              className={`${field} resize-none`} autoComplete="off" spellCheck={false} />
          </Labelled>
          {login && hasNotes && (
            <button type="button" onClick={() => clear('notes')} className="-mt-2 text-[11px] font-medium text-red-400 hover:opacity-80">Remove the saved notes</button>
          )}

          {error && <p role="alert" className="text-xs leading-relaxed text-red-400">{error}</p>}
          <div className="flex justify-end gap-2 pt-1">
            <button type="button" onClick={onClose} className="h-9 rounded-lg border border-border px-4 text-sm font-medium hover:bg-secondary">Cancel</button>
            <button type="submit" disabled={saving || !values.username.trim()} className="inline-flex h-9 items-center gap-1.5 rounded-lg gradient-bg px-4 text-sm font-medium text-white hover:opacity-90 disabled:opacity-60">
              {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Check className="h-3.5 w-3.5" />} Save
            </button>
          </div>
        </form>
      </div>
    </ModalOverlay>
  )
}

// ── Access history ───────────────────────────────────────────────────────────

function HistoryDialog({ clientId, onClose }: { clientId: string; onClose: () => void }) {
  const [events, setEvents] = useState<LoginEventView[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    let live = true
    listLoginEvents(clientId).then(
      res => { if (!live) return; if (res.ok) setEvents(res.data); else { setError(res.error); setEvents([]) } },
      () => { if (live) { setError('The history could not be loaded.'); setEvents([]) } },
    )
    return () => { live = false }
  }, [clientId])
  return (
    <ModalOverlay onClose={onClose} sheetOnMobile>
      <div className="max-h-[80dvh] w-full overflow-y-auto rounded-t-2xl border border-border bg-card p-5 shadow-2xl sm:max-w-md sm:rounded-2xl">
        <div className="mb-3 flex items-start justify-between gap-3">
          <h3 className="text-sm font-semibold">Access history</h3>
          <button type="button" onClick={onClose} aria-label="Close" className="-m-1 p-1 text-muted-foreground hover:text-foreground"><X className="h-4 w-4" /></button>
        </div>
        {error && <p role="alert" className="text-xs text-red-400">{error}</p>}
        {events === null ? (
          <p className="flex items-center gap-2 text-xs text-muted-foreground"><Loader2 className="h-3.5 w-3.5 animate-spin" /> Loading…</p>
        ) : events.length === 0 && !error ? (
          <p className="text-xs text-muted-foreground">Nothing yet.</p>
        ) : (
          <ul className="space-y-2.5">
            {events.map(e => (
              <li key={e.id} className="text-xs leading-relaxed">
                <span className="font-mono font-medium">{e.who}</span> {EVENT_LABEL[e.action] ?? e.action} <span className="text-foreground/90">{e.what}</span>
                <span className="block text-[11px] text-muted-foreground">{formatDateTime(e.at)}</span>
              </li>
            ))}
          </ul>
        )}
        <p className="mt-4 text-[11px] text-muted-foreground">The last 50 entries. This record cannot be edited or deleted.</p>
      </div>
    </ModalOverlay>
  )
}
