'use client'
/* eslint-disable @next/next/no-img-element -- previews are short-lived signed URLs, not optimisable assets */

/**
 * The Schedule sheet: one panel, opened in place from an approved design.
 * Right-side panel on desktop, full-width bottom sheet on phones.
 *
 * Order: approved preview → destinations → format → copy → time → footer
 * with ONE clear final action ("Schedule 2 posts · Today 7:30 PM IST").
 * The footer numbers come from the same planBatch() the server uses.
 *
 * Nothing here is authorisation to post until the final button, and the
 * bubble shows "Scheduled" only after the server confirms it.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { X, Sparkles, Scissors, Languages, RefreshCw, ChevronDown, AlertTriangle, Loader2, Send, Save, Zap, ExternalLink, Ban, RotateCcw, CheckCircle2 } from 'lucide-react'
import { InstagramIcon, FacebookIcon } from '@/components/social-hub/platform-icon'
import { planBatch, type TargetChoice } from '@/lib/social-publish/plan'
import { checkCopy, normalizeHashtags } from '@/lib/social-publish/copy'
import { formatWhen, zonedToUtc, localDate, zoneAbbrev } from '@/lib/social-publish/time'
import type { Placement } from '@/lib/social-publish/capabilities'
import { restoreDraft, type DeviceDraft } from '@/lib/social-publish/device-draft'
import type { SheetData, DeliveryView } from '@/lib/social-publish/service'
import { canSchedule, scheduleBlockedNote, type SchedulerHealth } from '@/lib/social-publish/health'
import { bestCropY, canFit45, cutsDetail, fitHeight, rowDetail } from '@/lib/social-publish/fit'
import { publishApi } from './api'
import { setStatus } from './status-store'
import Select from '@/components/ui/select'

type Data = SheetData & { pickable?: { id: string; name: string; own?: boolean }[]; scheduler: SchedulerHealth; previews: Record<string, string> }

const PLACEMENT_LABEL: Record<Placement, string> = { feed: 'Post', carousel: 'Carousel', reel: 'Reel', story: 'Story' }
const LANGS = ['Malayalam', 'English', 'Manglish', 'Malayalam + English', 'Arabic', 'Arabic + English', 'Hindi', 'Tamil']
const DRAFT_KEY = (id: string) => `cirqle:publish-draft:${id}`

type Draft = DeviceDraft

function newKey(): string {
  return typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`
}

export function PublishSheet({ messageId, onClose }: { messageId: string; onClose: () => void }) {
  const [data, setData] = useState<Data | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [pickedClient, setPickedClient] = useState<string | null>(null)
  const [d, setD] = useState<Draft | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [announce, setAnnounce] = useState('')
  const [gen, setGen] = useState<{ running: boolean; suggestion: { caption: string; hashtags: string; fb: string } | null; previous: { caption: string; hashtags: string } | null; warnings: string[] }>({ running: false, suggestion: null, previous: null, warnings: [] })
  const [confirmNow, setConfirmNow] = useState(false)
  const [repostOk, setRepostOk] = useState(false)
  const [signedOff, setSignedOff] = useState(false)
  const [customize, setCustomize] = useState(false)
  const [expanded, setExpanded] = useState(false)
  // Fit to 4:5 (lib/social-publish/fit): on by default for a poster taller
  // than 4:5; where the crop sits per picture, and each picture's row detail.
  const [fitOn, setFitOn] = useState(true)
  const [fitY, setFitY] = useState<Record<string, number>>({})
  const [fitAuto, setFitAuto] = useState<Record<string, number>>({})
  const [fitRows, setFitRows] = useState<Record<string, { rows: number[]; keep: number } | null>>({})
  const commandKey = useRef<string | null>(null)
  const editedAt = useRef(0)
  const panelRef = useRef<HTMLDivElement>(null)
  const now = useMemo(() => new Date(), [])

  // ── Load ──────────────────────────────────────────────────────────────────
  useEffect(() => {
    let live = true
    void publishApi.openPublishSheet(messageId, pickedClient).then(res => {
      if (!live) return
      if (!res.ok) { setLoadError(res.error); return }
      setData(res.data)
      const saved = typeof window !== 'undefined' ? window.localStorage.getItem(DRAFT_KEY(messageId)) : null
      const fromServer: Draft = {
        forId: res.data.client?.id ?? null,
        selected: res.data.selectedAccountIds,
        placement: res.data.openGroup?.deliveries.find(x => x.status !== 'cancelled' && !x.content_type.startsWith('story'))
          ? placementOf(res.data.openGroup!.deliveries.find(x => !x.content_type.startsWith('story'))!.content_type) : res.data.suggestedPlacement,
        alsoStory: !!res.data.openGroup?.deliveries.some(x => x.status !== 'cancelled' && x.content_type.startsWith('story')) && res.data.suggestedPlacement !== 'story',
        caption: res.data.copy.caption, hashtags: res.data.copy.hashtags,
        fbOwn: false, fbCaption: '', altText: '', firstComment: '',
        timeKey: res.data.openGroup ? 'custom' : (res.data.times[0]?.key ?? 'custom'),
        customLocal: initialCustom(res.data),
        expiresOn: '',
      }
      // A draft kept on this device wins only when the server has none, and
      // only for who it was made for: see device-draft.ts.
      if (saved && !res.data.openGroup) {
        try {
          setD(restoreDraft(fromServer, JSON.parse(saved), { accountIds: res.data.accounts.map(a => a.id), timeKeys: res.data.times.map(t => t.key) }))
        } catch { setD(fromServer) }
      } else setD(fromServer)
    })
    return () => { live = false }
  }, [messageId, pickedClient])

  // Fit to 4:5: find where each tall poster is plainest, from a small copy of it.
  useEffect(() => {
    if (!data) return
    let live = true
    for (const m of data.media) {
      if (m.kind !== 'image' || !canFit45(m.width, m.height) || fitRows[m.attachmentId] !== undefined) continue
      const url = data.previews[m.attachmentId]
      const done = (r: { rows: number[]; keep: number } | null) => {
        if (!live) return
        const y = r ? bestCropY(r.rows, r.keep) : 0.5
        setFitRows(prev => ({ ...prev, [m.attachmentId]: r }))
        setFitAuto(prev => ({ ...prev, [m.attachmentId]: y }))
        setFitY(prev => (m.attachmentId in prev ? prev : { ...prev, [m.attachmentId]: y }))
      }
      if (!url) { done(null); continue }
      const img = new Image()
      img.crossOrigin = 'anonymous'
      img.onload = () => {
        try {
          const w = 120
          const h = Math.max(1, Math.round((img.naturalHeight / img.naturalWidth) * w))
          const c = document.createElement('canvas')
          c.width = w; c.height = h
          const ctx = c.getContext('2d', { willReadFrequently: true })
          if (!ctx) return done(null)
          ctx.drawImage(img, 0, 0, w, h)
          const rows = rowDetail(ctx.getImageData(0, 0, w, h).data, w, h)
          const keep = Math.round(h * (fitHeight(m.width, m.height)! / (m.height as number)))
          done({ rows, keep })
        } catch { done(null) } // a picture the browser may not read: the even cut
      }
      img.onerror = () => done(null)
      img.src = url
    }
    return () => { live = false }
  }, [data, fitRows])

  // Keep a recoverable draft on this device while the sheet is open.
  useEffect(() => {
    if (!d || !data || data.openGroup) return
    try { window.localStorage.setItem(DRAFT_KEY(messageId), JSON.stringify(d)) } catch { /* storage full */ }
  }, [d, data, messageId])

  // Escape closes; focus starts inside the panel.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && !busy) onClose() }
    window.addEventListener('keydown', onKey)
    panelRef.current?.focus()
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose, busy])

  const update = useCallback((patch: Partial<Draft>, typed = false) => {
    if (typed) editedAt.current = Date.now()
    commandKey.current = null // a changed choice is a new command
    setD(prev => (prev ? { ...prev, ...patch } : prev))
  }, [])

  // ── Copy generation: started on open only when there is no reviewed copy ──
  const runGenerate = useCallback(async (mode: 'generate' | 'shorter' | 'language' | 'regenerate', language?: string) => {
    if (!data || !d) return
    const startedAt = Date.now()
    setGen(g => ({ ...g, running: true }))
    const placements: Placement[] = [d.placement, ...(d.alsoStory ? ['story' as const] : [])]
    const res = await publishApi.generatePublishCopy({ messageId, placements, mode, language: language ?? null, base: { caption: d.caption, hashtags: d.hashtags } })
    if (!res.ok) { setGen(g => ({ ...g, running: false, warnings: [res.error] })); return }
    const suggestion = { caption: res.data.instagram.caption, hashtags: res.data.instagram.hashtags, fb: res.data.facebook.caption }
    // Never replace what a person typed after asking: offer it instead.
    if (editedAt.current > startedAt) {
      setGen({ running: false, suggestion, previous: null, warnings: res.data.warnings })
      setAnnounce('A suggested caption is ready.')
      return
    }
    setGen({ running: false, suggestion: null, previous: { caption: d.caption, hashtags: d.hashtags }, warnings: res.data.warnings })
    setD(prev => prev ? { ...prev, caption: suggestion.caption, hashtags: suggestion.hashtags, fbCaption: prev.fbOwn ? prev.fbCaption : suggestion.fb } : prev)
    setAnnounce('Caption written.')
  }, [data, d, messageId])

  const autoStarted = useRef(false)
  useEffect(() => {
    if (!data || !d || autoStarted.current) return
    autoStarted.current = true
    if (data.copy.source === 'none' && !d.caption && data.aiCaptions && data.permissions.prepare && data.client) queueMicrotask(() => { void runGenerate('generate') })
  }, [data, d, runGenerate])

  // ── Derived: the exact batch the server will be asked for ────────────────
  const chosenAt = useMemo(() => {
    if (!data || !d) return null
    if (d.timeKey !== 'custom') return data.times.find(t => t.key === d.timeKey)?.at ?? null
    if (!d.customLocal) return null
    const [date, time] = d.customLocal.split('T')
    return date && time ? zonedToUtc(date, time.slice(0, 5), data.timezone).toISOString() : null
  }, [data, d])

  const targets: TargetChoice[] = useMemo(() => {
    if (!data || !d) return []
    const out: TargetChoice[] = []
    for (const id of d.selected) {
      out.push({ accountId: id, placement: d.placement, caption: d.fbOwn && data.accounts.find(a => a.id === id)?.platform === 'facebook_page' ? d.fbCaption : undefined })
      if (d.alsoStory && d.placement !== 'story') out.push({ accountId: id, placement: 'story' })
    }
    return out
  }, [data, d])

  const planInput = useMemo(() => {
    if (!data || !d) return null
    return {
      choice: { targets, at: chosenAt, timezone: data.timezone, caption: d.caption, hashtags: d.hashtags, altText: d.altText, firstComment: d.firstComment, expiresOn: d.expiresOn || null, fit: fitOn ? fitY : null },
      accounts: data.accounts.filter(a => a.state === 'ready').map(a => ({ id: a.id, platform: a.platform, label: a.label })),
      media: data.media.map(m => ({ attachmentId: m.attachmentId, kind: m.kind, width: m.width, height: m.height, durationS: m.durationS })),
      flags: { facebookPageStories: false }, // display only; the server decides with its real flags
      expiresOn: d.expiresOn || null,
    }
  }, [data, d, targets, chosenAt, fitOn, fitY])
  const plan = useMemo(() => (planInput ? planBatch({ ...planInput, now: new Date(), mode: 'schedule' }) : null), [planInput])
  // "Publish now" has no time to pick: it is planned the way the server plans
  // it, so a missing or too-early schedule time does not switch it off.
  const planNow = useMemo(() => (planInput ? planBatch({ ...planInput, now: new Date(), mode: 'publish_now' }) : null), [planInput])

  // ── Save ─────────────────────────────────────────────────────────────────
  async function save(mode: 'draft' | 'approval' | 'schedule' | 'publish_now') {
    if (!data || !d) return
    setBusy(mode); setError(null)
    commandKey.current = commandKey.current ?? newKey()
    const res = await publishApi.savePublish(mode, {
      messageId, approvalAt: data.approvalAt, commandKey: commandKey.current,
      groupId: data.openGroup?.id ?? null, groupUpdatedAt: data.openGroup?.updatedAt ?? null,
      pickedClientId: pickedClient,
      choice: { targets, at: chosenAt, timezone: data.timezone, caption: d.caption, hashtags: normalizeHashtags(d.hashtags), altText: d.altText || null, firstComment: d.firstComment || null, expiresOn: d.expiresOn || null, fit: fitOn ? fitY : null },
      allowRepost: repostOk, clientSignedOff: signedOff,
    })
    setBusy(null)
    if (!res.ok) {
      setError(res.error)
      if (res.code === 'duplicate') setRepostOk(false)
      setAnnounce(res.error)
      return
    }
    try { window.localStorage.removeItem(DRAFT_KEY(messageId)) } catch { /* ignore */ }
    if (res.data.bubble) setStatus(messageId, res.data.bubble)
    setAnnounce(mode === 'schedule' ? 'Scheduled.' : mode === 'publish_now' ? 'Publishing.' : 'Saved.')
    onClose()
  }

  async function deliveryAction(kind: 'cancel' | 'retry' | 'retry_confirmed' | 'posted', row: DeliveryView) {
    setBusy(`${kind}:${row.id}`); setError(null)
    const res = kind === 'cancel' ? await publishApi.cancelPublishDelivery(row.id)
      : kind === 'posted' ? await publishApi.markDeliveryPostedManually(row.id)
        : await publishApi.retryPublishDelivery(row.id, kind === 'retry_confirmed')
    setBusy(null)
    if (!res.ok) { setError(res.error); return }
    const again = await publishApi.openPublishSheet(messageId, pickedClient)
    if (again.ok) setData(again.data)
  }

  // ── Render ───────────────────────────────────────────────────────────────
  const igCheck = d ? checkCopy('instagram', d.caption, d.hashtags) : null
  const fbCheck = d ? checkCopy('facebook_page', d.fbOwn ? d.fbCaption : d.caption, d.hashtags) : null
  const anySelected = (d?.selected.length ?? 0) > 0
  const blocked = !plan || plan.problems.length > 0 || !anySelected || !data?.client
  const blockedNow = !planNow || planNow.problems.length > 0 || !anySelected || !data?.client
  // One line per problem: a batch of two accounts used to say "Pick a time." twice.
  const footerProblems = [...new Set((plan?.problems ?? []).filter(p => !p.placement).map(p => p.message))]
  const primaryLabel = plan ? `${plan.actionLabel}${plan.whenLabel ? ` · ${plan.whenLabel}` : ''}` : 'Schedule'
  const schedulerOk = !!data && canSchedule(data.scheduler.state)

  return (
    <div className="fixed inset-0 z-[70] flex items-end justify-end bg-black/30 sm:items-stretch" onMouseDown={e => { if (e.target === e.currentTarget && !busy) onClose() }}>
      <div ref={panelRef} tabIndex={-1} role="dialog" aria-modal="true" aria-labelledby="publish-sheet-title"
        className="flex max-h-[92dvh] w-full flex-col rounded-t-2xl border border-border bg-background shadow-2xl outline-none sm:max-h-none sm:h-full sm:w-[440px] sm:rounded-none sm:rounded-l-2xl">
        <div className="flex items-center justify-between border-b border-border px-4 py-3">
          <h2 id="publish-sheet-title" className="text-sm font-semibold">{data?.openGroup ? 'Manage post' : data?.posted.length ? 'Posted · post again' : 'Schedule post'}</h2>
          <button type="button" onClick={onClose} aria-label="Close" className="rounded-full p-2 hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-500"><X className="h-4 w-4" /></button>
        </div>
        <p className="sr-only" aria-live="polite">{announce}</p>

        <div className="flex-1 space-y-4 overflow-y-auto px-4 py-3 text-sm">
          {loadError && <p className="rounded-lg bg-red-500/10 p-3 text-red-700 dark:text-red-300">{loadError}</p>}
          {!data && !loadError && <div className="flex items-center gap-2 text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" /> Loading…</div>}

          {data && d && (
            <>
              {/* Preview + client */}
              <section className="flex gap-3">
                <button type="button" onClick={() => setExpanded(true)} aria-label="Expand preview"
                  className="relative h-20 w-16 shrink-0 overflow-hidden rounded-lg border border-border bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-500">
                  {data.media[0] && data.previews[data.media[0].attachmentId] && (data.media[0].kind === 'video'
                    ? <video src={data.previews[data.media[0].attachmentId]} className="h-full w-full object-cover" muted playsInline />
                    : <img src={data.previews[data.media[0].attachmentId]} alt="" className="h-full w-full object-cover" />)}
                  {data.media.length > 1 && <span className="absolute bottom-0.5 right-0.5 rounded bg-black/70 px-1 text-[10px] text-white">{data.media.length}</span>}
                </button>
                <div className="min-w-0 flex-1">
                  <p className="truncate font-medium" dir="auto">{data.client?.name ?? 'Nobody linked yet'}{data.client && data.ownPages && <span className="ml-1.5 text-xs font-normal text-muted-foreground">· Cirqle’s own pages</span>}</p>
                  <p className="text-xs text-muted-foreground">Approved by {data.approvedBy || 'reviewer'} · {formatWhen(new Date(data.approvalAt), data.timezone, now)}</p>
                  <button type="button" onClick={onClose} className="text-xs text-violet-700 underline underline-offset-2 dark:text-violet-300">Back to the message</button>
                  {data.media.some(m => m.compressed) && <p className="mt-1 text-xs text-amber-700 dark:text-amber-300">Only the chat copy of this picture was kept, so it may look softer. Ask the designer to send the original for best quality.</p>}
                  {data.mediaProblems.map(p => <p key={p.attachmentId} className="mt-1 text-xs text-amber-700 dark:text-amber-300" dir="auto">{p.fileName}: {p.message}</p>)}
                </div>
              </section>

              {!schedulerOk && <p className="flex gap-2 rounded-lg bg-amber-500/10 p-2.5 text-xs text-amber-800 dark:text-amber-200"><AlertTriangle className="h-4 w-4 shrink-0" />{data.scheduler.message}</p>}

              {/* Client */}
              {data.clientResolution === 'conflict' && <p className="rounded-lg bg-red-500/10 p-2.5 text-xs text-red-700 dark:text-red-300">This chat is linked to two different clients. Fix the client on the task or plan, then open Schedule again.</p>}
              {data.clientResolution === 'pick' && (
                <label className="block text-xs">
                  <span className="mb-1 block font-medium">Who is this for?</span>
                  <Select value={pickedClient ?? ''} onChange={e => { setData(null); setPickedClient(e.target.value || null) }}
                    className="h-10 w-full rounded-lg border border-border bg-background px-2">
                    <option value="">Pick a client or one of Cirqle’s own pages…</option>
                    {(data.pickable ?? []).some(c => !c.own) && (
                      <optgroup label="Clients">
                        {(data.pickable ?? []).filter(c => !c.own).map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
                      </optgroup>
                    )}
                    {(data.pickable ?? []).some(c => c.own) && (
                      <optgroup label="Cirqle’s own pages">
                        {(data.pickable ?? []).filter(c => c.own).map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
                      </optgroup>
                    )}
                  </Select>
                </label>
              )}

              {/* Manage: what is already saved */}
              {data.openGroup && (
                <section aria-label="Saved destinations" className="space-y-1.5">
                  {data.openGroup.deliveries.filter(x => x.status !== 'cancelled').map(row => {
                    const acc = data.accounts.find(a => a.id === row.account_id)
                    return (
                      <div key={row.id} className="flex flex-wrap items-center gap-2 rounded-lg border border-border px-2.5 py-2 text-xs">
                        {acc?.platform === 'instagram' ? <InstagramIcon className="h-3.5 w-3.5" /> : <FacebookIcon className="h-3.5 w-3.5" />}
                        <span className="min-w-0 flex-1 truncate" dir="auto">{acc?.label ?? 'Account'} · {PLACEMENT_LABEL[placementOf(row.content_type)]}</span>
                        <span className="font-medium">{rowLabel(row)}</span>
                        {row.scheduled_at && row.status === 'scheduled' && <span className="text-muted-foreground">{formatWhen(new Date(row.scheduled_at), data.timezone, now)}</span>}
                        {row.publish_error && <span className="w-full text-amber-700 dark:text-amber-300" dir="auto">{row.publish_error}</span>}
                        <span className="flex w-full justify-end gap-1">
                          {row.permalink && <a href={row.permalink} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 rounded-full px-2 py-1 hover:bg-muted"><ExternalLink className="h-3 w-3" />View</a>}
                          {['draft', 'awaiting_approval', 'scheduled', 'needs_review', 'manual_required', 'failed'].includes(row.status) && <button type="button" disabled={!!busy} onClick={() => deliveryAction('cancel', row)} className="inline-flex items-center gap-1 rounded-full px-2 py-1 hover:bg-muted"><Ban className="h-3 w-3" />Cancel</button>}
                          {row.status === 'failed' && data.permissions.approve && <button type="button" disabled={!!busy} onClick={() => deliveryAction('retry', row)} className="inline-flex items-center gap-1 rounded-full px-2 py-1 hover:bg-muted"><RotateCcw className="h-3 w-3" />Retry this one</button>}
                          {row.status === 'needs_review' && row.needs_review_reason === 'unconfirmed' && data.permissions.approve && <button type="button" disabled={!!busy} onClick={() => deliveryAction('retry_confirmed', row)} className="inline-flex items-center gap-1 rounded-full px-2 py-1 hover:bg-muted">I checked: not live, retry</button>}
                          {(row.status === 'manual_required' || (row.status === 'needs_review' && row.needs_review_reason === 'unconfirmed')) && <button type="button" disabled={!!busy} onClick={() => deliveryAction('posted', row)} className="inline-flex items-center gap-1 rounded-full px-2 py-1 hover:bg-muted"><CheckCircle2 className="h-3 w-3" />Mark as posted</button>}
                        </span>
                      </div>
                    )
                  })}
                </section>
              )}

              {/* Already out: where, and the link */}
              {!data.openGroup && data.posted.length > 0 && (
                <section aria-labelledby="posted-h" className="space-y-1.5">
                  <h3 id="posted-h" className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Already posted</h3>
                  {data.posted.map(row => (
                    <div key={row.id} className="rounded-lg border border-border px-2.5 py-2 text-xs">
                      <div className="flex items-center gap-2">
                        {row.platform === 'instagram' ? <InstagramIcon className="h-3.5 w-3.5 shrink-0" /> : row.platform === 'facebook_page' ? <FacebookIcon className="h-3.5 w-3.5 shrink-0" /> : null}
                        <span className="min-w-0 flex-1 truncate" dir="auto">{row.accountLabel} · {PLACEMENT_LABEL[placementOf(row.content_type)]}</span>
                        <span className="shrink-0 font-medium">{rowLabel(row)}</span>
                      </div>
                      <div className="mt-0.5 flex items-center justify-between gap-2">
                        <span className="text-muted-foreground">{row.published_at ? formatWhen(new Date(row.published_at), data.timezone, now) : ''}</span>
                        {row.permalink && <a href={row.permalink} target="_blank" rel="noreferrer" className="inline-flex min-h-8 items-center gap-1 rounded-full px-2 py-1 font-medium hover:bg-muted"><ExternalLink className="h-3 w-3" aria-hidden />View</a>}
                      </div>
                    </div>
                  ))}
                </section>
              )}

              {/* Destinations */}
              {data.client && (
                <section aria-labelledby="dest-h">
                  <h3 id="dest-h" className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Post to</h3>
                  {data.accounts.length === 0 && <p className="text-xs text-muted-foreground">{data.ownPages ? 'None of Cirqle’s own pages is connected for this brand.' : 'No connected accounts for this client.'} <a className="text-violet-700 underline dark:text-violet-300" href="/dashboard/social/connections">Connect Instagram or Facebook</a>.</p>}
                  <div className="flex flex-wrap gap-1.5">
                    {data.accounts.map(a => {
                      const on = d.selected.includes(a.id)
                      const disabled = a.state !== 'ready'
                      return (
                        <button key={a.id} type="button" aria-pressed={on} disabled={disabled}
                          onClick={() => update({ selected: on ? d.selected.filter(x => x !== a.id) : [...d.selected, a.id] })}
                          className={`inline-flex min-h-10 max-w-full items-center gap-1.5 rounded-full border px-2.5 text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-500 ${on ? 'border-violet-500 bg-violet-500/10 font-semibold text-violet-800 dark:text-violet-200' : 'border-border'} ${disabled ? 'opacity-60' : 'hover:bg-muted'}`}>
                          {a.picture ? <img src={a.picture} alt="" className="h-5 w-5 rounded-full" /> : null}
                          {a.platform === 'instagram' ? <InstagramIcon className="h-3.5 w-3.5 shrink-0" /> : <FacebookIcon className="h-3.5 w-3.5 shrink-0" />}
                          <span className="truncate" dir="auto">{a.label}</span>
                          {disabled && <span className="text-[10px] font-normal">· {a.state === 'reconnect' ? 'Reconnect' : 'Publishing off'}</span>}
                        </button>
                      )
                    })}
                  </div>
                  {data.needsChoice.length > 0 && !data.openGroup && <p className="mt-1 text-xs text-muted-foreground">{data.ownPages ? 'This brand' : 'This client'} has more than one {data.needsChoice.map(p => (p === 'instagram' ? 'Instagram account' : 'Facebook Page')).join(' and ')}. Pick the right one.</p>}
                </section>
              )}

              {/* Format */}
              {data.client && anySelected && (
                <section aria-labelledby="fmt-h">
                  <h3 id="fmt-h" className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Format</h3>
                  <div className="flex flex-wrap gap-1.5" role="radiogroup">
                    {(['feed', 'carousel', 'reel', 'story'] as Placement[]).map(p => {
                      const reasons = d.selected.map(id => data.placements[id]?.find(o => o.placement === p)).filter(Boolean)
                      const usable = (o: (typeof reasons)[number]) => !!o && (o.ok || (fitOn && !!o.fit45))
                      const okAll = reasons.length > 0 && reasons.every(usable)
                      if (!reasons.some(o => usable(o) || !!o?.fit45)) return null
                      return (
                        <button key={p} type="button" role="radio" aria-checked={d.placement === p} onClick={() => update({ placement: p, alsoStory: p === 'story' ? false : d.alsoStory })}
                          className={`min-h-10 rounded-full border px-3 text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-500 ${d.placement === p ? 'border-violet-500 bg-violet-500/10 font-semibold' : 'border-border hover:bg-muted'}`}>
                          {PLACEMENT_LABEL[p]}{!okAll ? ' *' : ''}
                        </button>
                      )
                    })}
                  </div>
                  {d.placement !== 'story' && data.media.length === 1 && (
                    <label className="mt-2 flex min-h-10 items-center gap-2 text-xs">
                      <input type="checkbox" checked={d.alsoStory} onChange={e => update({ alsoStory: e.target.checked })} className="h-4 w-4" />
                      Also share as a Story (same approved file, posted as-is)
                    </label>
                  )}
                  {(d.placement === 'feed' || d.placement === 'carousel') && d.selected.some(id => data.placements[id]?.find(o => o.placement === d.placement)?.fit45) && (
                    <FitCard
                      media={(d.placement === 'feed' ? data.media.slice(0, 1) : data.media).filter(m => m.kind === 'image' && canFit45(m.width, m.height))}
                      previews={data.previews} on={fitOn} y={fitY} auto={fitAuto} rows={fitRows}
                      onToggle={v => { commandKey.current = null; setFitOn(v) }}
                      onMove={(id, v) => { commandKey.current = null; setFitY(prev => ({ ...prev, [id]: v })) }}
                    />
                  )}
                  {plan?.problems.filter(p => p.placement).map((p, i) => <p key={i} className="mt-1 text-xs text-amber-700 dark:text-amber-300" dir="auto">{p.message}</p>)}
                  {(d.placement === 'story' || d.alsoStory) && <p className="mt-1 text-xs text-muted-foreground">Stories go out as the approved file only: no caption, stickers, links or music. A Story without an automatic option becomes a reminder with the file ready (Manual posting required).</p>}
                </section>
              )}

              {/* Copy */}
              {data.client && anySelected && (
                <section aria-labelledby="copy-h" className="space-y-1.5">
                  <div className="flex items-center justify-between">
                    <h3 id="copy-h" className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Caption</h3>
                    {gen.running && <span className="inline-flex items-center gap-1 text-xs text-muted-foreground"><Loader2 className="h-3 w-3 animate-spin" /> Writing… you can type meanwhile</span>}
                  </div>
                  <textarea value={d.caption} onChange={e => update({ caption: e.target.value }, true)} dir="auto" rows={6}
                    placeholder="Hook, details, call to action"
                    className="w-full rounded-lg border border-border bg-background p-2.5 text-sm leading-6 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-500" />
                  <input value={d.hashtags} onChange={e => update({ hashtags: e.target.value }, true)} onBlur={() => update({ hashtags: normalizeHashtags(d.hashtags) })} dir="auto"
                    placeholder="#hashtags (added once, at the end)" aria-label="Hashtags"
                    className="h-10 w-full rounded-lg border border-border bg-background px-2.5 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-500" />
                  <div className="flex flex-wrap gap-1">
                    {data.permissions.prepare && data.aiCaptions && <>
                      <ToolButton icon={Sparkles} label="Generate" onClick={() => runGenerate('generate')} disabled={gen.running} />
                      <ToolButton icon={Scissors} label="Shorter" onClick={() => runGenerate('shorter')} disabled={gen.running || !d.caption} />
                      <label className="inline-flex min-h-9 items-center gap-1 rounded-full border border-border px-2 text-xs">
                        <Languages className="h-3.5 w-3.5" aria-hidden />
                        <Select aria-label="Change language" className="bg-transparent" value="" onChange={e => e.target.value && runGenerate('language', e.target.value)}>
                          <option value="">Language</option>
                          {LANGS.map(l => <option key={l} value={l}>{l}</option>)}
                        </Select>
                      </label>
                      <ToolButton icon={RefreshCw} label="Regenerate" onClick={() => runGenerate('regenerate')} disabled={gen.running} />
                    </>}
                    {gen.previous && <ToolButton icon={RotateCcw} label="Restore previous" onClick={() => { update({ caption: gen.previous!.caption, hashtags: gen.previous!.hashtags }, true); setGen(g => ({ ...g, previous: null })) }} />}
                  </div>
                  {gen.suggestion && (
                    <div className="rounded-lg border border-violet-400/40 bg-violet-500/5 p-2 text-xs">
                      <p className="mb-1 font-medium">Suggested caption (your edits were kept)</p>
                      <p className="whitespace-pre-wrap" dir="auto">{gen.suggestion.caption}</p>
                      <div className="mt-1 flex gap-2">
                        <button type="button" className="font-semibold text-violet-700 underline dark:text-violet-300" onClick={() => { update({ caption: gen.suggestion!.caption, hashtags: gen.suggestion!.hashtags }, true); setGen(g => ({ ...g, suggestion: null })) }}>Use it</button>
                        <button type="button" className="underline" onClick={() => setGen(g => ({ ...g, suggestion: null }))}>Dismiss</button>
                      </div>
                    </div>
                  )}
                  {gen.warnings.map((w, i) => <p key={i} className="text-xs text-amber-700 dark:text-amber-300" dir="auto">{w}</p>)}
                  <div className="space-y-0.5 text-[11px] text-muted-foreground">
                    {d.selected.some(id => data.accounts.find(a => a.id === id)?.platform === 'instagram') && igCheck && <p>Instagram: {igCheck.length}/2200 · {igCheck.hashtags}/30 hashtags {igCheck.errors.map(e => <span key={e} className="block text-red-700 dark:text-red-300">{e}</span>)}</p>}
                    {d.selected.some(id => data.accounts.find(a => a.id === id)?.platform === 'facebook_page') && fbCheck && <p>Facebook: {fbCheck.length} characters {fbCheck.errors.map(e => <span key={e} className="block text-red-700 dark:text-red-300">{e}</span>)}</p>}
                  </div>

                  <button type="button" onClick={() => setCustomize(c => !c)} aria-expanded={customize} className="inline-flex min-h-9 items-center gap-1 text-xs font-medium">
                    <ChevronDown className={`h-3.5 w-3.5 transition-transform ${customize ? 'rotate-180' : ''}`} /> Customize
                  </button>
                  {customize && (
                    <div className="space-y-2 rounded-lg border border-border p-2.5 text-xs">
                      <label className="flex min-h-9 items-center gap-2"><input type="checkbox" checked={d.fbOwn} onChange={e => update({ fbOwn: e.target.checked, fbCaption: e.target.checked ? (d.fbCaption || d.caption) : d.fbCaption })} className="h-4 w-4" /> Different text for Facebook</label>
                      {d.fbOwn && <textarea value={d.fbCaption} onChange={e => update({ fbCaption: e.target.value }, true)} dir="auto" rows={4} aria-label="Facebook text" className="w-full rounded-lg border border-border bg-background p-2" />}
                      <label className="block">Alt text (Instagram feed picture)
                        <input value={d.altText} onChange={e => update({ altText: e.target.value }, true)} dir="auto" className="mt-1 h-9 w-full rounded-lg border border-border bg-background px-2" /></label>
                      <label className="block">First comment (Instagram)
                        <input value={d.firstComment} onChange={e => update({ firstComment: e.target.value }, true)} dir="auto" className="mt-1 h-9 w-full rounded-lg border border-border bg-background px-2" /></label>
                      <label className="block">Offer ends (nothing is posted after this day)
                        <input type="date" value={d.expiresOn} onChange={e => update({ expiresOn: e.target.value })} className="mt-1 h-9 w-full rounded-lg border border-border bg-background px-2" /></label>
                    </div>
                  )}
                </section>
              )}

              {/* Time */}
              {data.client && anySelected && (
                <section aria-labelledby="time-h">
                  <h3 id="time-h" className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground">When · {data.timezone} ({zoneAbbrev(data.timezone, now)})</h3>
                  <div className="flex flex-wrap gap-1.5" role="radiogroup">
                    {data.times.map(t => (
                      <button key={t.key} type="button" role="radio" aria-checked={d.timeKey === t.key} onClick={() => update({ timeKey: t.key })}
                        className={`min-h-10 rounded-xl border px-2.5 py-1 text-left text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-500 ${d.timeKey === t.key ? 'border-violet-500 bg-violet-500/10' : 'border-border hover:bg-muted'}`}>
                        <span className="block font-semibold">{t.label} <span className="font-normal text-muted-foreground">· {t.basis === 'Planned' ? 'Planned' : t.basis === 'Slot' ? 'Saved slot' : t.basis}</span></span>
                        <span className="block">{t.display}</span>
                      </button>
                    ))}
                    <button type="button" role="radio" aria-checked={d.timeKey === 'custom'} onClick={() => update({ timeKey: 'custom' })}
                      className={`min-h-10 rounded-xl border px-2.5 text-xs font-semibold ${d.timeKey === 'custom' ? 'border-violet-500 bg-violet-500/10' : 'border-border hover:bg-muted'}`}>Custom</button>
                  </div>
                  {d.timeKey === 'custom' && (
                    <input type="datetime-local" value={d.customLocal} onChange={e => update({ customLocal: e.target.value })} aria-label={`Date and time in ${data.timezone}`}
                      className="mt-2 h-10 w-full rounded-lg border border-border bg-background px-2 text-sm" />
                  )}
                </section>
              )}

              {data.approvalPolicy === 'client' && data.permissions.approve && (
                <label className="flex min-h-10 items-center gap-2 text-xs"><input type="checkbox" checked={signedOff} onChange={e => setSignedOff(e.target.checked)} className="h-4 w-4" /> The client signed off this post</label>
              )}
              {(data.publishedBefore && !data.openGroup) && (
                <label className="flex min-h-10 items-center gap-2 rounded-lg bg-amber-500/10 p-2 text-xs"><input type="checkbox" checked={repostOk} onChange={e => setRepostOk(e.target.checked)} className="h-4 w-4" /> This design was already posted. Post it again as a separate post.</label>
              )}
            </>
          )}
        </div>

        {/* Footer: always visible, above the keyboard */}
        {data && d && data.client && (
          <div className="sticky bottom-0 space-y-2 border-t border-border bg-background px-4 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
            {footerProblems.map(m => <p key={m} className="text-xs text-amber-700 dark:text-amber-300">{m}</p>)}
            {error && <p className="text-xs text-red-700 dark:text-red-300" role="alert" dir="auto">{error}</p>}
            {confirmNow ? (
              <div className="space-y-2 rounded-lg border border-red-400/50 bg-red-500/5 p-2.5 text-xs">
                <p className="font-semibold">Publish now to {d.selected.map(id => data.accounts.find(a => a.id === id)?.label).join(', ')}?</p>
                <p>This goes live immediately on {data.ownPages ? 'Cirqle’s own pages' : 'the client’s real accounts'}.</p>
                <div className="flex gap-2">
                  <button type="button" disabled={!!busy} onClick={() => save('publish_now')} className="min-h-10 flex-1 rounded-full bg-red-600 px-3 font-semibold text-white hover:bg-red-700">{busy === 'publish_now' ? 'Publishing…' : 'Publish now'}</button>
                  <button type="button" onClick={() => setConfirmNow(false)} className="min-h-10 rounded-full border border-border px-3">Back</button>
                </div>
              </div>
            ) : (
              <>
                {data.permissions.approve ? (
                  <button type="button" disabled={blocked || !!busy || !schedulerOk} onClick={() => save('schedule')}
                    className="min-h-11 w-full rounded-full bg-violet-600 px-4 text-sm font-semibold text-white hover:bg-violet-700 disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-500 focus-visible:ring-offset-2">
                    {busy === 'schedule' ? 'Scheduling…' : primaryLabel}
                  </button>
                ) : (
                  <button type="button" disabled={blocked || !!busy} onClick={() => save('approval')}
                    className="inline-flex min-h-11 w-full items-center justify-center gap-1.5 rounded-full bg-violet-600 px-4 text-sm font-semibold text-white hover:bg-violet-700 disabled:opacity-50">
                    <Send className="h-4 w-4" /> {busy === 'approval' ? 'Sending…' : 'Send for approval'}
                  </button>
                )}
                {!schedulerOk && data.permissions.approve && <p className="text-[11px] text-muted-foreground">{scheduleBlockedNote(data.scheduler.state)}</p>}
                <div className="flex gap-2">
                  <button type="button" disabled={!!busy || !anySelected} onClick={() => save('draft')} className="inline-flex min-h-10 flex-1 items-center justify-center gap-1 rounded-full border border-border text-xs font-medium hover:bg-muted disabled:opacity-50"><Save className="h-3.5 w-3.5" /> Save draft</button>
                  {data.permissions.approve && <button type="button" disabled={blockedNow || !!busy} onClick={() => setConfirmNow(true)} className="inline-flex min-h-10 flex-1 items-center justify-center gap-1 rounded-full border border-border text-xs font-medium hover:bg-muted disabled:opacity-50"><Zap className="h-3.5 w-3.5" /> Publish now…</button>}
                </div>
              </>
            )}
          </div>
        )}
      </div>

      {expanded && data?.media[0] && (
        <div className="fixed inset-0 z-[80] flex items-center justify-center bg-black/85 p-4" onClick={() => setExpanded(false)} role="dialog" aria-label="Approved design">
          {data.media.map(m => data.previews[m.attachmentId] && (m.kind === 'video'
            ? <video key={m.attachmentId} src={data.previews[m.attachmentId]} controls className="max-h-full max-w-full" onClick={e => e.stopPropagation()} />
            : <img key={m.attachmentId} src={data.previews[m.attachmentId]} alt={m.fileName} className="max-h-full max-w-full object-contain" />))}
        </div>
      )}
    </div>
  )
}

/**
 * Fit to 4:5: the poster as Instagram and Facebook will get it (a 4:5 crop,
 * never a strip added), with a control to move the crop. What is shown is
 * what the server cuts: the same `y`, the same rule (lib/social-publish/fit).
 */
export function FitCard({ media, previews, on, y, auto, rows, onToggle, onMove }: {
  media: SheetData['media']
  previews: Record<string, string>
  on: boolean
  y: Record<string, number>
  auto: Record<string, number>
  rows: Record<string, { rows: number[]; keep: number } | null>
  onToggle: (on: boolean) => void
  onMove: (attachmentId: string, y: number) => void
}) {
  if (media.length === 0) return null
  return (
    <div className="mt-2 space-y-2 rounded-lg border border-violet-400/40 bg-violet-500/5 p-2.5 text-xs">
      <label className="flex min-h-9 items-center gap-2 font-medium">
        <input type="checkbox" checked={on} onChange={e => onToggle(e.target.checked)} className="h-4 w-4" />
        Fit to 4:5 for Instagram
      </label>
      <p className="text-muted-foreground">
        {on
          ? 'Instagram takes posters up to 4:5. A thin band is trimmed from the plain top or bottom of the design. Nothing is added. Facebook gets the same picture; a Story keeps the whole design.'
          : 'Off: Instagram will refuse this poster in the feed. Post it as a Story, or ask the designer for a 4:5 version (1080 × 1350).'}
      </p>
      {on && (
        <div className="flex flex-wrap gap-3">
          {media.map(m => {
            const pos = y[m.attachmentId] ?? 0.5
            const r = rows[m.attachmentId]
            const measured = m.attachmentId in auto
            const lossy = r ? cutsDetail(r.rows, r.keep, pos) : false
            const cutPct = m.width && m.height ? Math.round((1 - fitHeight(m.width, m.height)! / m.height) * 100) : null
            return (
              <div key={m.attachmentId} className="w-44 space-y-1">
                <div className="relative aspect-[4/5] w-full overflow-hidden rounded-md border border-border bg-muted">
                  {previews[m.attachmentId] && (
                    <img src={previews[m.attachmentId]} alt={`${m.fileName} as it will be posted, 4:5`}
                      className="h-full w-full object-cover" style={{ objectPosition: `50% ${pos * 100}%` }} />
                  )}
                  <span className="absolute left-1 top-1 rounded bg-black/70 px-1 text-[10px] text-white">4:5 · as posted</span>
                </div>
                <label className="block text-[11px] text-muted-foreground">
                  Keep more of the {pos < 0.5 ? 'top' : pos > 0.5 ? 'bottom' : 'middle'}
                  <input type="range" min={0} max={100} step={1} value={Math.round(pos * 100)}
                    onChange={e => onMove(m.attachmentId, Number(e.target.value) / 100)}
                    aria-label={`Where to trim ${m.fileName}: left keeps the top, right keeps the bottom`}
                    className="mt-0.5 w-full" />
                </label>
                <div className="flex items-center justify-between text-[11px]">
                  <span className="text-muted-foreground">{cutPct != null ? `${cutPct}% trimmed` : ''}</span>
                  {measured && Math.abs(pos - auto[m.attachmentId]) > 0.005 && (
                    <button type="button" onClick={() => onMove(m.attachmentId, auto[m.attachmentId])} className="font-medium text-violet-700 underline dark:text-violet-300">Auto</button>
                  )}
                </div>
                {lossy && <p className="text-[11px] text-amber-700 dark:text-amber-300">Part of the design is trimmed here. Check the preview, move the trim, or ask the designer for a 4:5 version.</p>}
                {measured && r === null && <p className="text-[11px] text-muted-foreground">Trimmed evenly. Check the preview.</p>}
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}

function ToolButton({ icon: Icon, label, onClick, disabled }: { icon: typeof Sparkles; label: string; onClick: () => void; disabled?: boolean }) {
  return (
    <button type="button" onClick={onClick} disabled={disabled}
      className="inline-flex min-h-9 items-center gap-1 rounded-full border border-border px-2.5 text-xs hover:bg-muted disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-500">
      <Icon className="h-3.5 w-3.5" aria-hidden /> {label}
    </button>
  )
}

function placementOf(ct: string): Placement {
  if (ct === 'carousel') return 'carousel'
  if (ct === 'reel' || ct === 'video') return 'reel'
  if (ct.startsWith('story')) return 'story'
  return 'feed'
}

function rowLabel(r: DeliveryView): string {
  switch (r.status) {
    case 'scheduled': return 'Scheduled'
    case 'publishing': return r.dispatch_stage === 'checking' ? 'Checking publication' : 'Processing'
    case 'published': return r.posted_manually ? 'Posted manually' : 'Published'
    case 'failed': return 'Needs attention'
    case 'needs_review': return 'Needs review'
    case 'manual_required': return 'Manual posting required'
    case 'awaiting_approval': return 'Needs approval'
    case 'draft': return 'Draft'
    default: return r.status
  }
}

function initialCustom(data: SheetData): string {
  const at = data.openGroup?.deliveries.find(x => x.scheduled_at && x.status !== 'cancelled')?.scheduled_at ?? data.times[0]?.at
  if (!at) return ''
  const day = localDate(new Date(at), data.timezone)
  const t = new Intl.DateTimeFormat('en-GB', { timeZone: data.timezone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(at))
  return `${day}T${t}`
}
