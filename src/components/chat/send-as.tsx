'use client'

/**
 * Sending on someone's behalf, on screen (rules: lib/chat/send-as).
 *
 *   SendAsBar     above the message box of a chat where I may send as someone:
 *                 "Me" or that person. It always starts on "Me".
 *   SendAsDialog  who may send as ME: I allow a person, and stop them, here.
 */

import { useCallback, useEffect, useMemo, useState } from 'react'
import { UserCheck, X } from 'lucide-react'
import { ModalOverlay } from '@/components/ui/modal-overlay'
import { getSendAsSettings, setSendAsAllowed, type SendAsSettings } from '@/app/(dashboard)/dashboard/chat/send-as-actions'
import type { SendAsOwner } from '@/lib/chat/send-as'

const EMPTY: SendAsSettings = { canSendAs: [], allowed: [], ready: true }
const cacheKey = (meId: string) => `cirqle.chat.sendAs.${meId}`

function readCache(meId: string): SendAsSettings | null {
  try {
    const raw = localStorage.getItem(cacheKey(meId))
    const value = raw ? JSON.parse(raw) as SendAsSettings : null
    return value && Array.isArray(value.canSendAs) && Array.isArray(value.allowed) ? value : null
  } catch { return null }
}

/**
 * Who I may send as, and who may send as me. The last answer is kept on the
 * device, so the choice is still offered with no connection; the server checks
 * the permission again when the message actually leaves.
 */
export function useSendAsSettings(meId: string): { settings: SendAsSettings; reload: () => Promise<void> } {
  const [settings, setSettings] = useState<SendAsSettings>(EMPTY)
  const reload = useCallback(async () => {
    const res = await getSendAsSettings().catch(() => null)
    if (!res?.ok) return
    setSettings(res.data)
    try { localStorage.setItem(cacheKey(meId), JSON.stringify(res.data)) } catch { /* no room: asked again next time */ }
  }, [meId])
  useEffect(() => {
    const kept = readCache(meId)
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the device's copy is only readable after mount
    if (kept) setSettings(kept)
    void reload()
  }, [meId, reload])
  return { settings, reload }
}

export function SendAsBar({ choices, value, onChange, showName }: {
  choices: SendAsOwner[]
  value: SendAsOwner | null
  onChange: (owner: SendAsOwner | null) => void
  showName: (name?: string | null, cqid?: string | null) => string
}) {
  if (!choices.length) return null
  const pill = (on: boolean) => `rounded-full px-2.5 py-1 text-[11px] font-medium transition-colors ${on ? 'bg-primary text-primary-foreground' : 'bg-muted text-muted-foreground hover:text-foreground'}`
  return (
    <div className={`flex flex-wrap items-center gap-1.5 border-t border-border px-3 py-1.5 ${value ? 'bg-primary/5' : ''}`}>
      <span className="flex items-center gap-1 text-[11px] text-muted-foreground"><UserCheck className="h-3 w-3" /> Send as</span>
      <div role="radiogroup" aria-label="Send as" className="flex flex-wrap items-center gap-1">
        <button type="button" role="radio" aria-checked={!value} onClick={() => onChange(null)} className={pill(!value)}>Me</button>
        {choices.map(o => (
          <button key={o.employeeId} type="button" role="radio" aria-checked={value?.employeeId === o.employeeId}
            onClick={() => onChange(o)} className={pill(value?.employeeId === o.employeeId)}>{showName(null, o.cqid)}</button>
        ))}
      </div>
      {value && (
        <span role="status" className="min-w-0 text-[11px] text-muted-foreground">
          Others will see {showName(null, value.cqid)}. Only the two of you see it was you.
        </span>
      )}
    </div>
  )
}

export function SendAsDialog({ meId, people, settings, showName, onChanged, onClose }: {
  meId: string
  people: { id: string; name: string; cqid: string }[]
  settings: SendAsSettings
  showName: (name?: string | null, cqid?: string | null) => string
  onChanged: () => Promise<void>
  onClose: () => void
}) {
  const [query, setQuery] = useState('')
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const allowed = useMemo(() => new Set(settings.allowed.map(a => a.employeeId)), [settings.allowed])
  const label = useCallback((p: { name: string; cqid: string }) => showName(p.name, p.cqid), [showName])
  const rows = useMemo(() => {
    const q = query.trim().toLowerCase()
    return people
      .filter(p => p.id !== meId)
      .filter(p => !q || label(p).toLowerCase().includes(q) || p.cqid.toLowerCase().includes(q))
      // The people already allowed come first, so stopping one is never a search away.
      .sort((a, b) => Number(allowed.has(b.id)) - Number(allowed.has(a.id)) || label(a).localeCompare(label(b)))
  }, [people, meId, query, allowed, label])

  const toggle = async (id: string, allow: boolean) => {
    setBusy(id)
    setError(null)
    try {
      const res = await setSendAsAllowed(id, allow)
      if (!res.ok) { setError(res.error); return }
      await onChanged()
    } catch { setError('Could not save. Check your connection and try again.') }
    finally { setBusy(null) }
  }

  return (
    <ModalOverlay onClose={onClose} sheetOnMobile>
      <div className="flex max-h-[80vh] w-full max-w-sm flex-col rounded-2xl border border-border bg-background p-5 shadow-xl">
        <div className="mb-1 flex items-center justify-between">
          <h3 className="text-sm font-semibold">Who can send as me</h3>
          <button onClick={onClose} className="rounded p-1 text-muted-foreground hover:text-foreground" aria-label="Close"><X className="h-4 w-4" /></button>
        </div>
        <p className="text-xs text-muted-foreground">
          A person you allow can send messages and voice notes as you, in chats you are both in. Everyone else sees them as yours.
          Only you and that person see who really sent each one. You can stop it here at any time.
        </p>
        {!settings.ready && <p role="alert" className="mt-2 text-xs text-destructive">Not switched on yet: the database update for this has not been applied.</p>}
        <input value={query} onChange={e => setQuery(e.target.value)} placeholder="Search people" aria-label="Search people"
          className="mt-3 h-9 w-full rounded-lg border border-border bg-background px-3 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring" />
        {error && <p role="alert" className="mt-2 text-xs text-destructive">{error}</p>}
        <ul className="mt-2 min-h-0 flex-1 overflow-y-auto">
          {rows.map(p => {
            const on = allowed.has(p.id)
            return (
              <li key={p.id} className="flex items-center justify-between gap-3 py-1.5">
                <span className="min-w-0 truncate text-sm">{label(p)}</span>
                <button type="button" role="switch" aria-checked={on} aria-label={`${on ? 'Stop' : 'Allow'} ${label(p)} sending as me`}
                  disabled={busy === p.id || !settings.ready} onClick={() => void toggle(p.id, !on)}
                  className={`shrink-0 rounded-lg px-2.5 py-1 text-xs font-medium disabled:opacity-50 ${on ? 'bg-primary text-primary-foreground' : 'bg-muted text-muted-foreground hover:text-foreground'}`}>
                  {busy === p.id ? 'Saving…' : on ? 'Allowed' : 'Allow'}
                </button>
              </li>
            )
          })}
          {!rows.length && <li className="py-4 text-center text-xs text-muted-foreground">No one found.</li>}
        </ul>
      </div>
    </ModalOverlay>
  )
}
