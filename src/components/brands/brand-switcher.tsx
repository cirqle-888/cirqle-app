'use client'

/**
 * Brand switcher — "All brands", one of Cirqle's brands, or one team of it.
 *
 * Sits under the workspace switcher in the sidebar. Picking a brand narrows
 * the pages that honour the lens (Tasks, Clients, Requests, Leads, Invoices,
 * Cash Book, Social, Advertising) to that brand's work; picking a team (a
 * department of the brand) narrows them to that team's alone. "All brands"
 * shows everything together. A view, never a permission: it can only
 * hide things, not reveal them. Hidden while there is only one brand.
 */

import { useBackClose } from '@/lib/mobile/back-stack'
import { useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { Check, ChevronsUpDown, Layers, Loader2, Settings2 } from 'lucide-react'
import { useBrandOptions } from './brand-select'
import { listLensBrandIds, listTeamOptions, setBrandLens } from '@/app/(dashboard)/dashboard/cirqle-accounts/actions'
import { useWorkspace } from '@/contexts/workspace-context'

const COOKIE = 'cq_brand'
const TEAM_COOKIE = 'cq_team'

function readCookie(name: string = COOKIE): string | null {
  if (typeof document === 'undefined') return null
  const m = document.cookie.match(new RegExp(`(?:^|; )${name}=([^;]*)`))
  return m ? decodeURIComponent(m[1]) : null
}

interface TeamOption { id: string; name: string; brandId: string }
let teamCache: Promise<TeamOption[]> | null = null
function loadTeams(): Promise<TeamOption[]> {
  teamCache ??= listTeamOptions().then(r => (r.ok && r.data ? r.data : []), () => [])
  return teamCache
}

// null = every brand; otherwise the brands of this person's own departments.
let lensBrandCache: Promise<string[] | null> | null = null
function loadLensBrands(): Promise<string[] | null> {
  lensBrandCache ??= listLensBrandIds().then(r => (r.ok ? r.data ?? null : []), () => [])
  return lensBrandCache
}

export function BrandSwitcher({ isCollapsed }: { isCollapsed: boolean }) {
  const allOptions = useBrandOptions()
  const [allowedBrands, setAllowedBrands] = useState<string[] | null | undefined>(undefined)
  useEffect(() => { let live = true; void loadLensBrands().then(b => { if (live) setAllowedBrands(b) }); return () => { live = false } }, [])
  // Nothing is offered until it is known what this person may see; then only
  // their own brands (admins and "view all" roles see every brand).
  const options = allowedBrands === undefined ? [] : allowedBrands === null ? allOptions : allOptions.filter(o => allowedBrands.includes(o.id))
  const router = useRouter()
  // A workspace that belongs to a brand decides the brand; the switcher shows
  // it and stays put until you leave that workspace.
  const { current: workspace } = useWorkspace()
  const lockedTo = workspace.brandId ?? null
  const [current, setCurrent] = useState<string | null>(null)
  const [team, setTeam] = useState<string | null>(null)
  const [teams, setTeams] = useState<TeamOption[]>([])
  const [open, setOpen] = useState(false)
  // The phone's Back button closes this before it leaves the page.
  useBackClose(open, () => setOpen(false))
  const [busy, setBusy] = useState(false)
  const ref = useRef<HTMLDivElement>(null)

  useEffect(() => { setCurrent(readCookie()); setTeam(readCookie(TEAM_COOKIE)) }, [])
  useEffect(() => { let live = true; void loadTeams().then(t => { if (live) setTeams(t) }); return () => { live = false } }, [])
  useEffect(() => {
    if (!open) return
    const onClick = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false) }
    document.addEventListener('mousedown', onClick)
    return () => document.removeEventListener('mousedown', onClick)
  }, [open])

  if (options.length < 2) return null
  const active = options.find(o => o.id === (lockedTo ?? current)) ?? null
  // A team shows only under its own brand, and only when the brand has more than one.
  const teamsOf = (brandId: string) => { const t = teams.filter(x => x.brandId === brandId); return t.length > 1 ? t : [] }
  const activeTeam = active && !lockedTo ? teams.find(t => t.id === team && t.brandId === active.id) ?? null : null

  async function pick(id: string | null, teamId: string | null = null) {
    setOpen(false); setBusy(true)
    const res = await setBrandLens(id, teamId)
    setBusy(false)
    if (res.ok) { setCurrent(id); setTeam(teamId); router.refresh() }
  }

  const swatch = (color: string | null | undefined, cls = 'h-6 w-6') => (
    <span className={`flex ${cls} shrink-0 items-center justify-center rounded-md text-white`} style={{ background: color || '#64748b' }}>
      {busy ? <Loader2 className="h-3 w-3 animate-spin" /> : <Layers className="h-3.5 w-3.5" />}
    </span>
  )

  return (
    <div ref={ref} className={`relative px-3 pb-2 ${isCollapsed ? 'px-2' : ''}`}>
      <button
        type="button"
        onClick={() => { if (!lockedTo) setOpen(o => !o) }}
        aria-disabled={!!lockedTo}
        title={lockedTo ? `Brand set by the ${workspace.name} workspace` : isCollapsed ? (active ? `Brand: ${active.name}${activeTeam ? ` · ${activeTeam.name}` : ''}` : 'All brands') : undefined}
        aria-haspopup="listbox"
        aria-expanded={open}
        className={`flex w-full items-center gap-2 rounded-lg border transition-colors hover:bg-sidebar-accent ${
          active ? 'border-primary/40 bg-primary/10' : 'border-sidebar-border bg-sidebar-accent/40'
        } ${isCollapsed ? 'justify-center p-2' : 'px-2.5 py-2'}`}
      >
        {swatch(active?.color ?? null)}
        {!isCollapsed && (
          <>
            <span className="min-w-0 flex-1 text-left">
              <span className="block text-[10px] uppercase tracking-wide text-muted-foreground leading-none">{lockedTo ? 'Brand · by workspace' : 'Brand'}</span>
              <span className="block truncate text-sm font-medium text-sidebar-foreground">{active ? `${active.name}${activeTeam ? ` · ${activeTeam.name}` : ''}` : 'All brands'}</span>
            </span>
            {!lockedTo && <ChevronsUpDown className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />}
          </>
        )}
      </button>

      {open && !lockedTo && (
        <div role="listbox" aria-label="Brand"
          className={`menu-pop absolute top-full z-30 mt-1 w-64 overflow-hidden rounded-xl border border-border bg-popover shadow-xl ${isCollapsed ? 'left-2' : 'left-3 right-3 w-auto'}`}>
          <div className="max-h-[min(28rem,70dvh)] overflow-y-auto p-1">
            <button type="button" role="option" aria-selected={!active} onClick={() => void pick(null)}
              className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-sm hover:bg-muted">
              <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-slate-500 text-white"><Layers className="h-3.5 w-3.5" /></span>
              <span className="min-w-0 flex-1 truncate">All brands</span>
              {!active && <Check className="h-4 w-4 shrink-0" />}
            </button>
            {options.map(o => (
              <div key={o.id}>
                <button type="button" role="option" aria-selected={active?.id === o.id && !activeTeam} onClick={() => void pick(o.id)}
                  className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-sm hover:bg-muted">
                  <span className="h-6 w-6 shrink-0 rounded-md" style={{ background: o.color || '#64748b' }} />
                  <span className="min-w-0 flex-1 truncate">{o.name}</span>
                  {active?.id === o.id && !activeTeam && <Check className="h-4 w-4 shrink-0" />}
                </button>
                {/* The brand's teams, one step in. */}
                {teamsOf(o.id).map(t => (
                  <button key={t.id} type="button" role="option" aria-selected={activeTeam?.id === t.id} onClick={() => void pick(o.id, t.id)}
                    className="flex w-full items-center gap-2 rounded-lg py-1.5 pl-11 pr-2.5 text-left text-xs text-muted-foreground hover:bg-muted hover:text-foreground">
                    <span className="min-w-0 flex-1 truncate">{t.name}</span>
                    {activeTeam?.id === t.id && <Check className="h-3.5 w-3.5 shrink-0 text-foreground" />}
                  </button>
                ))}
              </div>
            ))}
          </div>
          <Link href="/dashboard/cirqle-accounts" onClick={() => setOpen(false)}
            className="flex items-center gap-2 border-t border-border px-3 py-2 text-xs font-medium text-muted-foreground hover:bg-muted hover:text-foreground">
            <Settings2 className="h-3.5 w-3.5" /> Brands overview
          </Link>
        </div>
      )}
    </div>
  )
}
