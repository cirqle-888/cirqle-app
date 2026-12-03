'use client'

/**
 * Settings → Name visibility.
 *
 * Left: every person (CQID and real name — this page is the admin's mapping
 * tool, so names are shown here and nowhere else). Pick one, and on the right
 * tick whose names they may see. "Add department" ticks a whole department
 * at once. Nothing ticked means they see CQIDs only, as everyone does by
 * default.
 */

import { useMemo, useState } from 'react'
import Link from 'next/link'
import { ArrowLeft, Building2, Check, Eye, Loader2, Search, X } from 'lucide-react'
import Header from '@/components/layout/header'
import { saveNameVisibility, type NameVisibilitySettings, type NameVisibilityPerson } from './actions'

export default function NameVisibilityClient({ settings, error }: { settings: NameVisibilitySettings | null; error: string | null }) {
  const people = useMemo(() => settings?.people ?? [], [settings])
  const departments = useMemo(() => settings?.departments ?? [], [settings])
  const [mapping, setMapping] = useState<Record<string, string[]>>(settings?.mapping ?? {})
  const [savedMapping, setSavedMapping] = useState<Record<string, string[]>>(settings?.mapping ?? {})
  const [viewerId, setViewerId] = useState<string | null>(null)
  const [q, setQ] = useState('')
  const [pickQ, setPickQ] = useState('')
  const [saving, setSaving] = useState(false)
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null)

  const viewer = people.find(p => p.id === viewerId) ?? null
  const chosen = useMemo(() => new Set(viewerId ? mapping[viewerId] ?? [] : []), [mapping, viewerId])
  const saved = useMemo(() => new Set(viewerId ? savedMapping[viewerId] ?? [] : []), [savedMapping, viewerId])
  const dirty = viewerId !== null && (chosen.size !== saved.size || [...chosen].some(id => !saved.has(id)))

  const label = (p: NameVisibilityPerson) => p.name ? `${p.cqid} · ${p.name}` : p.cqid
  const matches = (p: NameVisibilityPerson, text: string) => {
    const t = text.trim().toLowerCase()
    return !t || p.cqid.toLowerCase().includes(t) || p.name.toLowerCase().includes(t)
  }
  const deptName = (id: string) => departments.find(d => d.id === id)?.name ?? 'Department'

  const setChosen = (next: Set<string>) => {
    if (!viewerId) return
    setMapping(m => ({ ...m, [viewerId]: [...next] }))
  }
  const toggle = (id: string) => { const n = new Set(chosen); if (n.has(id)) n.delete(id); else n.add(id); setChosen(n) }
  const addDepartment = (deptId: string) => {
    const n = new Set(chosen)
    for (const p of people) if (p.id !== viewerId && p.departmentIds.includes(deptId)) n.add(p.id)
    setChosen(n)
  }
  const save = async () => {
    if (!viewerId) return
    setSaving(true); setMessage(null)
    const res = await saveNameVisibility(viewerId, [...chosen])
    setSaving(false)
    if (res.ok) {
      setSavedMapping(m => ({ ...m, [viewerId]: [...chosen] }))
      setMessage({ ok: true, text: `Saved. ${viewer?.cqid} now sees ${chosen.size === 0 ? 'CQIDs only' : `${chosen.size} name${chosen.size === 1 ? '' : 's'}`}.` })
    } else setMessage({ ok: false, text: res.error })
  }

  return (
    <>
      <Header title="Name visibility" subtitle="Who may see whose real name instead of a CQID" />
      <div className="mx-auto w-full max-w-5xl px-4 pb-16 pt-4">
        <Link href="/dashboard/settings" className="mb-4 inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground">
          <ArrowLeft className="h-4 w-4" /> Settings
        </Link>
        {error && <p role="alert" className="mb-4 rounded-xl border border-destructive/30 bg-destructive/5 px-4 py-3 text-sm text-destructive">{error}</p>}
        {settings && !settings.ready && (
          <p role="alert" className="mb-4 rounded-xl border border-amber-500/30 bg-amber-500/5 px-4 py-3 text-sm">
            Run migration <code className="rounded bg-muted px-1">20261203150000_employee_name_visibility.sql</code> first. Until then everyone sees CQIDs only.
          </p>
        )}
        <p className="mb-4 text-sm text-muted-foreground">
          By default everyone sees CQIDs. Pick a person, then tick whose names they may see. It applies everywhere that person is shown: chat, tasks, approvals, reports.
        </p>

        <div className="grid gap-4 md:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)]">
          {/* Who is looking */}
          <section className="rounded-2xl border border-border">
            <div className="flex items-center gap-2 border-b border-border px-3 py-2">
              <Search className="h-4 w-4 text-muted-foreground" />
              <input value={q} onChange={e => setQ(e.target.value)} placeholder="Find a person" aria-label="Find a person"
                className="w-full bg-transparent text-sm outline-none placeholder:text-muted-foreground" />
            </div>
            <ul className="max-h-[70dvh] overflow-y-auto py-1">
              {people.filter(p => matches(p, q)).map(p => {
                const count = (mapping[p.id] ?? []).length
                return (
                  <li key={p.id}>
                    <button type="button" onClick={() => { setViewerId(p.id); setMessage(null); setPickQ('') }} aria-pressed={viewerId === p.id}
                      className={`flex w-full items-center gap-3 px-3 py-2 text-left text-sm hover:bg-muted ${viewerId === p.id ? 'bg-primary/10' : ''}`}>
                      <span className="min-w-0 flex-1 truncate">{label(p)}</span>
                      <span className={`shrink-0 text-xs ${count ? 'text-foreground' : 'text-muted-foreground'}`}>
                        {count ? <span className="inline-flex items-center gap-1"><Eye className="h-3.5 w-3.5" /> {count}</span> : 'CQIDs only'}
                      </span>
                    </button>
                  </li>
                )
              })}
              {people.length === 0 && <li className="px-3 py-6 text-center text-sm text-muted-foreground">No people yet.</li>}
            </ul>
          </section>

          {/* Whose names they see */}
          <section className="rounded-2xl border border-border">
            {!viewer ? (
              <p className="px-4 py-10 text-center text-sm text-muted-foreground">Choose a person on the left.</p>
            ) : (
              <>
                <div className="border-b border-border px-4 py-3">
                  <p className="text-sm"><span className="font-semibold">{label(viewer)}</span> may see the names of</p>
                  <div className="mt-2 flex flex-wrap items-center gap-1.5">
                    {departments.map(d => (
                      <button key={d.id} type="button" onClick={() => addDepartment(d.id)}
                        className="inline-flex items-center gap-1 rounded-full border border-border px-2.5 py-1 text-xs hover:bg-muted">
                        <Building2 className="h-3 w-3" /> {d.name}
                      </button>
                    ))}
                    <button type="button" onClick={() => setChosen(new Set(people.filter(p => p.id !== viewer.id).map(p => p.id)))}
                      className="rounded-full border border-border px-2.5 py-1 text-xs hover:bg-muted">Everyone</button>
                    {chosen.size > 0 && (
                      <button type="button" onClick={() => setChosen(new Set())}
                        className="inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-xs text-muted-foreground hover:text-foreground">
                        <X className="h-3 w-3" /> Clear
                      </button>
                    )}
                  </div>
                </div>
                <div className="flex items-center gap-2 border-b border-border px-3 py-2">
                  <Search className="h-4 w-4 text-muted-foreground" />
                  <input value={pickQ} onChange={e => setPickQ(e.target.value)} placeholder="Find" aria-label="Find a person to show"
                    className="w-full bg-transparent text-sm outline-none placeholder:text-muted-foreground" />
                </div>
                <ul className="max-h-[50dvh] overflow-y-auto py-1">
                  {people.filter(p => p.id !== viewer.id && matches(p, pickQ)).map(p => (
                    <li key={p.id}>
                      <label className="flex cursor-pointer items-center gap-3 px-3 py-2 text-sm hover:bg-muted">
                        <input type="checkbox" checked={chosen.has(p.id)} onChange={() => toggle(p.id)} className="h-4 w-4 accent-primary" />
                        <span className="min-w-0 flex-1 truncate">{label(p)}</span>
                        {p.departmentIds.length > 0 && (
                          <span className="hidden shrink-0 truncate text-xs text-muted-foreground sm:inline">{p.departmentIds.map(deptName).join(', ')}</span>
                        )}
                      </label>
                    </li>
                  ))}
                </ul>
                <div className="flex items-center justify-between gap-3 border-t border-border px-4 py-3">
                  <span className={`text-sm ${message ? (message.ok ? 'text-emerald-600' : 'text-destructive') : 'text-muted-foreground'}`}>
                    {message ? message.text : `${chosen.size} selected`}
                  </span>
                  <button type="button" onClick={() => void save()} disabled={!dirty || saving || !settings?.ready}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-primary px-4 py-2 text-sm font-medium text-primary-foreground disabled:opacity-50">
                    {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Check className="h-4 w-4" />} Save
                  </button>
                </div>
              </>
            )}
          </section>
        </div>
      </div>
    </>
  )
}
