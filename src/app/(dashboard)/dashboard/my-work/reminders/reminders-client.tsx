'use client'

/**
 * Reminders — the list of people with their pending counts, the message each
 * would get, and the buttons that send it.
 *
 * Nothing is sent until a button is pressed: one person's Send, or "Send to
 * everyone" (which asks first, then sends one person at a time so the row
 * shows who has been reached).
 *
 * The preview is built here by the same functions the server uses to build
 * the message (lib/reminders), from what was pending when the page loaded.
 * The server builds it again at the moment of sending.
 */
import { useEffect, useMemo, useState } from 'react'
import { useRouter } from 'next/navigation'
import { Bell, Check, ChevronDown, Loader2, MessageCircle, MessagesSquare, RefreshCw, Send } from 'lucide-react'
import Header from '@/components/layout/header'
import Select from '@/components/ui/select'
import { ConfirmDialog } from '@/components/ui/confirm-dialog'
import { useToast, ToastContainer } from '@/components/ui/toast'
import {
  CHANNEL_LABEL, NOTE_LIMIT, cleanNote, hasPending, reminderNotification, reminderText,
  type LastReminder, type PersonPending, type ReminderChannel,
} from '@/lib/reminders/pending'
import { MY_WORK_PATH, chatReminderBody } from '@/lib/reminders/send'
import { whatsappUrl } from '@/lib/requests/my-work-share'
import { employeeWhatsAppNumber } from '../actions'
import { sendPendingReminder, setDailyReminders } from './actions'

export interface ReminderRow {
  pending: PersonPending
  lastReminded: LastReminder | null
}

interface Props {
  rows: ReminderRow[]
  myEmployeeId: string
  myCqid: string
  /** "https://app.cirqle.work" — for the link in the message. */
  appUrl: string
  isAdmin: boolean
  dailyOn: boolean
}

const IST = 'Asia/Kolkata'
const timeOf = (iso: string) =>
  new Date(iso).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', hour12: true, timeZone: IST })

/** Busiest-late first, the order My Work's team switch uses. */
const byUrgency = (a: ReminderRow, b: ReminderRow) =>
  b.pending.counts.overdue - a.pending.counts.overdue
  || b.pending.counts.dueToday - a.pending.counts.dueToday
  || b.pending.counts.total - a.pending.counts.total
  || a.pending.cqid.localeCompare(b.pending.cqid)

function Chip({ n, label, tone }: { n: number; label: string; tone: 'late' | 'today' | 'plain' }) {
  if (!n) return null
  const look = tone === 'late'
    ? 'border-red-500/30 bg-red-500/10 text-red-600 dark:text-red-400'
    : tone === 'today'
      ? 'border-amber-500/30 bg-amber-500/10 text-amber-600 dark:text-amber-400'
      : 'border-border bg-secondary text-muted-foreground'
  return (
    <span className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs ${look}`}>
      <b className="font-semibold tabular-nums">{n}</b> {label}
    </span>
  )
}

export default function RemindersClient({ rows, myEmployeeId, myCqid, appUrl, isAdmin, dailyOn: dailyInitial }: Props) {
  const router = useRouter()
  const toast = useToast()
  const [channel, setChannel] = useState<ReminderChannel>('notify')
  const [note, setNote] = useState('')
  const [onlyPending, setOnlyPending] = useState(true)
  const [open, setOpen] = useState<string | null>(null)
  /** Employee ids being sent to right now. */
  const [sending, setSending] = useState<Set<string>>(new Set())
  /** Reminders sent from this screen since it loaded, over what the server knew. */
  const [sentNow, setSentNow] = useState<Map<string, LastReminder>>(new Map())
  const [confirm, setConfirm] = useState<null | { kind: 'again'; row: ReminderRow } | { kind: 'all' }>(null)
  const [bulk, setBulk] = useState<null | { done: number; total: number }>(null)
  const [daily, setDaily] = useState(dailyInitial)
  const [savingDaily, setSavingDaily] = useState(false)
  /** WhatsApp numbers looked up when a row is opened: undefined = not asked yet, null = none saved. */
  const [phones, setPhones] = useState<Map<string, string | null>>(new Map())

  const ordered = useMemo(() => [...rows].sort(byUrgency), [rows])
  const withPending = useMemo(() => ordered.filter(r => hasPending(r.pending)), [ordered])
  const shown = onlyPending ? withPending : ordered
  const lastOf = (r: ReminderRow) => sentNow.get(r.pending.employeeId) ?? r.lastReminded
  // A chat message to yourself is not possible, so "everyone" leaves you out on that channel.
  const bulkTargets = withPending.filter(r => !lastOf(r) && !(channel === 'chat' && r.pending.employeeId === myEmployeeId))
  const busy = sending.size > 0 || !!bulk

  // The person's own WhatsApp number, for the hand-sent option. Asked once, when their row is opened.
  useEffect(() => {
    if (!open || phones.has(open)) return
    let alive = true
    employeeWhatsAppNumber(open)
      .then(r => { if (alive) setPhones(m => new Map(m).set(open, r.ok ? r.data ?? null : null)) })
      .catch(() => { if (alive) setPhones(m => new Map(m).set(open, null)) })
    return () => { alive = false }
  }, [open, phones])

  const previewOf = (p: PersonPending): { title?: string; body: string } => {
    if (channel === 'notify') {
      const n = reminderNotification(p, note)
      return { title: n.title, body: n.message }
    }
    return { body: chatReminderBody(p, { note, appUrl, senderCqid: myCqid }) }
  }

  async function sendOne(row: ReminderRow, o: { quiet?: boolean; skipIfRemindedToday?: boolean } = {}): Promise<'sent' | 'skipped' | 'failed'> {
    const id = row.pending.employeeId
    setSending(s => new Set(s).add(id))
    try {
      const r = await sendPendingReminder({ employeeId: id, channel, note: cleanNote(note), skipIfRemindedToday: o.skipIfRemindedToday })
      if (!r.ok || !r.data) {
        if (!o.quiet) toast.error(`${row.pending.cqid}: not sent`, r.error || 'Something went wrong.')
        return 'failed'
      }
      const out = r.data
      if (out.result === 'sent') {
        setSentNow(m => new Map(m).set(id, { at: out.at, channel: out.channel }))
        if (!o.quiet) toast.success(`Sent to ${row.pending.cqid}`, `${CHANNEL_LABEL[out.channel]} · ${out.headline}`)
        return 'sent'
      }
      if (out.result === 'skipped') {
        if (!o.quiet) toast.info(`${row.pending.cqid}: nothing sent`, out.reason === 'nothing-pending' ? 'They have nothing pending now.' : 'They were already reminded today.')
        return 'skipped'
      }
      if (!o.quiet) toast.error(`${row.pending.cqid}: not sent`, out.error)
      return 'failed'
    } catch {
      if (!o.quiet) toast.error(`${row.pending.cqid}: not sent`, 'The connection dropped. Check before sending again.')
      return 'failed'
    } finally {
      setSending(s => { const n = new Set(s); n.delete(id); return n })
    }
  }

  async function sendAll() {
    const targets = bulkTargets
    setBulk({ done: 0, total: targets.length })
    let sent = 0, skipped = 0, failed = 0
    for (const [i, row] of targets.entries()) {
      const r = await sendOne(row, { quiet: true, skipIfRemindedToday: true })
      if (r === 'sent') sent++
      else if (r === 'skipped') skipped++
      else failed++
      setBulk({ done: i + 1, total: targets.length })
    }
    setBulk(null)
    const parts = [`${sent} sent`, skipped ? `${skipped} skipped` : '', failed ? `${failed} not sent` : ''].filter(Boolean).join(' · ')
    if (failed) toast.error('Some reminders were not sent', parts)
    else toast.success('Reminders sent', parts)
  }

  function pressSend(row: ReminderRow) {
    if (lastOf(row)) setConfirm({ kind: 'again', row })
    else void sendOne(row)
  }

  async function toggleDaily() {
    const next = !daily
    setSavingDaily(true)
    const r = await setDailyReminders(next).catch(() => ({ ok: false, error: 'The connection dropped.' }))
    setSavingDaily(false)
    if (!r.ok) { toast.error('Could not change it', r.error); return }
    setDaily(next)
    toast.success(next ? 'Automatic reminder switched on' : 'Automatic reminder switched off')
  }

  const control = 'h-10 rounded-lg border border-border bg-secondary px-3 text-sm'

  return (
    <div className="space-y-5 pb-10">
      <Header
        title="Reminders"
        subtitle="Send each person a message about their own pending work. Nothing goes out until you press Send."
      />

      <div className="flex flex-wrap items-center gap-2">
        <Select
          aria-label="How to send"
          value={channel}
          onChange={e => setChannel(e.target.value as ReminderChannel)}
          className={`${control} min-w-[11rem]`}
        >
          <option value="notify">Notification (bell and phone)</option>
          <option value="chat">Chat message</option>
        </Select>
        <input
          aria-label="A line to add to the message"
          value={note}
          onChange={e => setNote(e.target.value.slice(0, NOTE_LIMIT))}
          placeholder="Add a line (optional)"
          className={`${control} flex-1 min-w-[12rem] placeholder:text-muted-foreground`}
        />
        <button
          type="button"
          aria-pressed={onlyPending}
          onClick={() => setOnlyPending(v => !v)}
          className={`${control} inline-flex items-center gap-1.5 ${onlyPending ? 'text-foreground' : 'text-muted-foreground'}`}
          title={onlyPending ? 'Showing only people with pending work' : 'Showing everyone'}
        >
          {onlyPending && <Check className="w-4 h-4" />} With pending work
        </button>
        <button
          type="button"
          onClick={() => router.refresh()}
          className={`${control} inline-flex items-center gap-1.5 text-muted-foreground hover:text-foreground`}
          title="Read the counts again"
        >
          <RefreshCw className="w-4 h-4" /> <span className="hidden sm:inline">Refresh</span>
        </button>
        <button
          type="button"
          disabled={busy || bulkTargets.length === 0}
          onClick={() => setConfirm({ kind: 'all' })}
          className="inline-flex items-center gap-1.5 h-10 px-3 rounded-lg text-sm font-medium gradient-bg text-white disabled:opacity-50"
        >
          {bulk ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}
          {bulk ? `Sending ${bulk.done} of ${bulk.total}…` : `Send to everyone with pending work (${bulkTargets.length})`}
        </button>
      </div>

      <p className="text-xs text-muted-foreground">
        {channel === 'notify'
          ? 'Notification: appears on the person\'s bell in Cirqle and is pushed to their phone and browser if they have alerts switched on.'
          : 'Chat message: posted from "System" in your direct chat with the person, with the full list.'}
        {' '}People are named by CQID only. WhatsApp is not sent from here: the WhatsApp listener only reads messages.
      </p>

      {shown.length === 0 ? (
        <div className="rounded-xl border border-border bg-card px-5 py-10 text-center text-sm text-muted-foreground">
          {rows.length === 0 ? 'There is nobody on your team to remind.' : 'Nobody has pending work right now.'}
        </div>
      ) : (
        <ul className="rounded-xl border border-border bg-card divide-y divide-border overflow-hidden">
          {shown.map(row => {
            const p = row.pending
            const c = p.counts
            const mine = p.employeeId === myEmployeeId
            const last = lastOf(row)
            const isOpen = open === p.employeeId
            const isSending = sending.has(p.employeeId)
            const selfChat = channel === 'chat' && mine
            const preview = isOpen ? previewOf(p) : null
            const phone = phones.get(p.employeeId)
            return (
              <li key={p.employeeId}>
                <div className="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-3">
                  <button
                    type="button"
                    onClick={() => setOpen(isOpen ? null : p.employeeId)}
                    aria-expanded={isOpen}
                    className="flex items-center gap-2 min-w-[7.5rem] text-left"
                    title={isOpen ? 'Hide the message' : 'Show the message'}
                  >
                    <ChevronDown className={`w-4 h-4 text-muted-foreground transition-transform ${isOpen ? '' : '-rotate-90'}`} />
                    <span className="font-medium tabular-nums">{p.cqid}</span>
                    {mine && <span className="text-xs text-muted-foreground">you</span>}
                  </button>

                  <div className="flex flex-1 flex-wrap items-center gap-1.5 min-w-[12rem]">
                    {hasPending(p) ? (
                      <>
                        <Chip n={c.overdue} label="overdue" tone="late" />
                        <Chip n={c.dueToday} label="due today" tone="today" />
                        <Chip n={c.open} label="open" tone="plain" />
                        <Chip n={c.approvals} label={c.approvals === 1 ? 'approval' : 'approvals'} tone="plain" />
                        <Chip n={c.chats} label={c.chats === 1 ? 'client chat item' : 'client chat items'} tone="plain" />
                      </>
                    ) : (
                      <span className="text-xs text-muted-foreground">Nothing pending</span>
                    )}
                  </div>

                  {last && (
                    <span className="inline-flex items-center gap-1 text-xs text-green-600 dark:text-green-500">
                      <Check className="w-3.5 h-3.5" /> Reminded today {timeOf(last.at)} · {CHANNEL_LABEL[last.channel].toLowerCase()}
                    </span>
                  )}

                  <button
                    type="button"
                    disabled={!hasPending(p) || isSending || !!bulk || selfChat}
                    onClick={() => pressSend(row)}
                    title={selfChat ? 'You cannot send yourself a chat message. Use Notification.' : !hasPending(p) ? 'Nothing pending to remind about' : undefined}
                    className="inline-flex items-center gap-1.5 h-9 px-3 rounded-lg border border-border bg-secondary text-sm hover:bg-secondary/70 disabled:opacity-50"
                  >
                    {isSending ? <Loader2 className="w-4 h-4 animate-spin" /> : channel === 'notify' ? <Bell className="w-4 h-4" /> : <MessagesSquare className="w-4 h-4" />}
                    {last ? 'Send again' : 'Send'}
                  </button>
                </div>

                {isOpen && preview && (
                  <div className="px-4 pb-4 pl-10 space-y-2">
                    <p className="text-xs text-muted-foreground">
                      {hasPending(p)
                        ? `What ${p.cqid} would get as a ${CHANNEL_LABEL[channel].toLowerCase()}:`
                        : `${p.cqid} has nothing pending, so no reminder is sent.`}
                    </p>
                    {hasPending(p) && (
                      <div className="rounded-xl border border-border bg-secondary/50 p-3">
                        {preview.title && <p className="text-sm font-semibold mb-1">{preview.title}</p>}
                        <pre className="whitespace-pre-wrap break-words text-[13px] leading-relaxed font-sans">{preview.body}</pre>
                      </div>
                    )}
                    {hasPending(p) && (
                      <div className="flex flex-wrap items-center gap-2">
                        <a
                          href={whatsappUrl(reminderText(p, { style: 'whatsapp', note, link: `${appUrl}${MY_WORK_PATH}` }), phone)}
                          target="_blank" rel="noopener noreferrer"
                          className="inline-flex items-center gap-1.5 h-9 px-3 rounded-lg text-sm font-medium bg-[#25D366] text-white hover:bg-[#1fb257]"
                        >
                          <MessageCircle className="w-4 h-4" /> Open in WhatsApp
                        </a>
                        <span className="text-[11px] text-muted-foreground">
                          Opens WhatsApp on this device with the full list ready
                          {phone ? `, in ${p.cqid}'s chat` : ' (pick the chat there; no number is saved for this person)'}.
                          You press send there yourself, and it is not recorded here.
                        </span>
                      </div>
                    )}
                  </div>
                )}
              </li>
            )
          })}
        </ul>
      )}

      {isAdmin && (
        <div className="rounded-xl border border-border bg-card px-4 py-3 flex flex-wrap items-center gap-3">
          <div className="flex-1 min-w-[16rem]">
            <p className="text-sm font-medium">Automatic morning reminder: {daily ? 'On' : 'Off'}</p>
            <p className="text-xs text-muted-foreground mt-0.5">
              Every morning at 9:00 except Sunday, one notification to each person who has overdue work, work due
              that day, an approval waiting or a client chat item waiting. Off until you switch it on.
            </p>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={daily}
            aria-label="Automatic morning reminder"
            disabled={savingDaily}
            onClick={toggleDaily}
            className={`relative h-6 w-11 rounded-full transition-colors disabled:opacity-50 ${daily ? 'bg-primary' : 'bg-muted-foreground/30'}`}
          >
            <span className={`absolute top-0.5 left-0.5 h-5 w-5 rounded-full bg-white shadow transition-transform ${daily ? 'translate-x-5' : ''}`} />
          </button>
        </div>
      )}

      {confirm?.kind === 'again' && (() => {
        const row = confirm.row
        const last = lastOf(row)
        return (
          <ConfirmDialog
            title={`Remind ${row.pending.cqid} again?`}
            body={`${row.pending.cqid} was already reminded today${last ? ` at ${timeOf(last.at)}` : ''}. This sends another ${CHANNEL_LABEL[channel].toLowerCase()}.`}
            confirmLabel="Send again"
            onCancel={() => setConfirm(null)}
            onConfirm={() => { setConfirm(null); void sendOne(row) }}
          />
        )
      })()}
      {confirm?.kind === 'all' && (
        <ConfirmDialog
          title={`Send to ${bulkTargets.length} ${bulkTargets.length === 1 ? 'person' : 'people'}?`}
          body={`Each gets a ${CHANNEL_LABEL[channel].toLowerCase()} about their own pending work (${bulkTargets.map(r => r.pending.cqid).join(', ')}). Anyone already reminded today is left out.`}
          confirmLabel="Send"
          onCancel={() => setConfirm(null)}
          onConfirm={() => { setConfirm(null); void sendAll() }}
        />
      )}

      <ToastContainer toasts={toast.toasts} onDismiss={toast.dismiss} />
    </div>
  )
}
