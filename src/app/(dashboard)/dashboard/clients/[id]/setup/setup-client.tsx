'use client'

/**
 * Client setup — one page to fill once, when a client signs.
 *
 * Text fields are kept on the page and saved together with Save. Files and
 * links are saved the moment they are added, so a long upload is never lost
 * to a forgotten Save. Fields marked "Client Card" are the Client Card's own
 * fields: Prompt Studio writes every prompt from them, so they are edited
 * here and stored there, never copied.
 */

import { useEffect, useMemo, useRef, useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import {
  ArrowLeft, Check, ExternalLink, FileText, Folder, Image as ImageIcon, Link2, Loader2, Plus, Sparkles, Trash2, Upload, X,
} from 'lucide-react'
import Header from '@/components/layout/header'
import Select from '@/components/ui/select'
import { ModalOverlay } from '@/components/ui/modal-overlay'
import { ToastContainer, useToast } from '@/components/ui/toast'
import { CLIENT_CARD_FIELDS } from '@/lib/prompt-studio/client-card'
import { cardFillPrompt, parseCardAnswer } from '@/lib/prompt-studio/card-fill'
import {
  ASSET_KIND_HINT, ASSET_KIND_LABEL, colorsFromText, colorsToText, describeLink, RENEWALS, RENEWAL_LABEL, setupProgress,
  suggestionCount, uploadProblem,
  type AssetKind, type ClientAsset, type ClientSetupProfile, type SetupColor, type SetupContact, type SetupNamedLink, type SetupSuggestion,
} from '@/lib/clients/setup'
import { prepareLogoUpload, saveClientCard } from '../../../prompt-studio/actions'
import {
  addClientLink, addClientMetaPosts, addClientUpload, listClientMetaPosts, prepareClientUpload, removeClientAsset,
  saveClientSetup, suggestClientSetup, type MetaPost,
} from './actions'

type ClientFields = {
  id: string; code: string; name: string; contact_name: string; phone: string; email: string
  address: string; country: string; gstin: string; partner_since: string; drive_folder_link: string
}
type CardKey = 'business' | 'offer' | 'audience' | 'look' | 'colors' | 'colorUse' | 'logo' | 'mustShow' | 'neverShow' | 'language' | 'goal' | 'competitors' | 'links' | 'history'

const INPUT = 'h-10 w-full rounded-lg border border-input bg-background px-3 text-sm shadow-sm outline-none placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-primary/20 disabled:opacity-60'
const AREA = 'w-full rounded-lg border border-input bg-background px-3 py-2 text-sm shadow-sm outline-none placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-primary/20 disabled:opacity-60'
const GHOST = 'inline-flex items-center gap-1.5 rounded-lg border border-border px-3 py-2 text-xs font-medium hover:bg-muted disabled:opacity-50'
const optionsOf = (key: string) => CLIENT_CARD_FIELDS.find(f => f.key === key)?.options ?? []

function bytes(n: number | null): string {
  if (!n) return ''
  return n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`
}

export default function ClientSetupClient(props: {
  client: ClientFields
  /** null when this person may not see Client Cards. */
  card: { values: Record<string, string>; updatedAt: string | null } | null
  profile: ClientSetupProfile
  assets: ClientAsset[]
  /** False until the client-setup database step has been run. */
  installed: boolean
  canEdit: boolean
  canEditCard: boolean
  canOpenStudio: boolean
}) {
  const { installed, canEdit, canEditCard, canOpenStudio } = props
  const router = useRouter()
  const { toasts, dismiss, success, error: toastError } = useToast()
  const [client, setClient] = useState(props.client)
  const [card, setCard] = useState<Record<string, string>>(props.card?.values ?? {})
  const [cardAt, setCardAt] = useState(props.card?.updatedAt ?? null)
  const [profile, setProfile] = useState(props.profile)
  const [assets, setAssets] = useState(props.assets)
  const [dirty, setDirty] = useState({ main: false, card: false })
  const [saving, setSaving] = useState(false)
  const [showAi, setShowAi] = useState(false)
  const [showMeta, setShowMeta] = useState(false)
  const hasCard = props.card !== null
  const cardLocked = !canEditCard
  const mainLocked = !canEdit
  const profileLocked = !canEdit || !installed

  const setC = (key: keyof ClientFields, value: string) => { setClient(c => ({ ...c, [key]: value })); setDirty(d => ({ ...d, main: true })) }
  const setK = (key: CardKey, value: string) => { setCard(c => ({ ...c, [key]: value })); setDirty(d => ({ ...d, card: true })) }
  const setP = (patch: Partial<ClientSetupProfile>) => { setProfile(p => ({ ...p, ...patch })); setDirty(d => ({ ...d, main: true })) }
  const setAgreement = (patch: Partial<ClientSetupProfile['agreement']>) => setP({ agreement: { ...profile.agreement, ...patch } })
  const setAudience = (patch: Partial<ClientSetupProfile['audience']>) => setP({ audience: { ...profile.audience, ...patch } })

  const anyDirty = dirty.main || dirty.card
  useEffect(() => {
    if (!anyDirty) return
    const warn = (e: BeforeUnloadEvent) => { e.preventDefault() }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [anyDirty])

  const progress = useMemo(() => setupProgress({ client, card: hasCard ? card : null, profile, assets }), [client, card, hasCard, profile, assets])

  async function save() {
    if (saving || !anyDirty) return
    if (!client.name.trim()) { toastError('A client needs a name.'); return }
    setSaving(true)
    try {
      let saved = { main: !dirty.main, card: !dirty.card }
      if (dirty.main && canEdit) {
        const { id: _id, code: _code, ...fields } = client
        void _id; void _code
        const res = await saveClientSetup(client.id, { client: fields, profile })
        if (!res.ok) { toastError('Could not save', res.error); return }
        setProfile(res.data.profile)
        saved = { ...saved, main: true }
      }
      if (dirty.card && canEditCard) {
        // A card must carry the brand; a new one takes the client's name.
        const res = await saveClientCard(client.id, { ...card, brand: card.brand?.trim() || client.name.trim() }, cardAt)
        if (!res.ok || !res.data) { toastError('The Client Card was not saved', res.error ?? 'Try again.'); setDirty(d => ({ ...d, main: !saved.main })); return }
        setCard(res.data.card); setCardAt(res.data.updated_at)
        saved = { ...saved, card: true }
      }
      setDirty({ main: !saved.main, card: !saved.card })
      success('Saved')
      router.refresh()
    } catch {
      toastError('Could not save', 'Check the connection and try again.')
    } finally { setSaving(false) }
  }

  // ── What the AI found, put into the form (nothing is saved until Save) ──
  function applySuggestion(s: SetupSuggestion) {
    if (Object.keys(s.client).length && canEdit) {
      setClient(c => ({ ...c, ...s.client }))
    }
    if (hasCard && canEditCard && Object.keys(s.card).length) {
      setCard(c => ({ ...c, ...s.card }))
      setDirty(d => ({ ...d, card: true }))
    }
    if (canEdit) {
      setProfile(p => ({
        ...p,
        ...(s.profile.legalName ? { legalName: s.profile.legalName } : {}),
        ...(s.profile.website ? { website: s.profile.website } : {}),
        contacts: [...p.contacts, ...(s.profile.contacts ?? []).filter(n => !p.contacts.some(o => o.name.toLowerCase() === n.name.toLowerCase()))],
        competitors: [...p.competitors, ...(s.profile.competitors ?? []).filter(n => !p.competitors.some(o => o.name.toLowerCase() === n.name.toLowerCase()))],
        agreement: { ...p.agreement, ...(s.profile.agreement ?? {}) },
      }))
      setDirty(d => ({ ...d, main: true }))
    }
  }

  const onAdded = (added: ClientAsset[]) => setAssets(prev => [...added, ...prev])
  const onRemoved = (id: string) => setAssets(prev => prev.filter(a => a.id !== id))
  const assetProps = { clientId: client.id, assets, locked: profileLocked, onAdded, onRemoved, notify: toastError }

  return (
    <>
      <Header
        title={`Set up ${props.client.name}`}
        subtitle={`${progress.percent}% complete · everything about this client, in one place`}
        actions={
          <>
            <Link href={`/dashboard/clients/${client.id}`} className={GHOST}><ArrowLeft className="h-3.5 w-3.5" /> Client page</Link>
            {canEdit && (
              <button type="button" onClick={() => setShowAi(true)} className={GHOST}><Sparkles className="h-3.5 w-3.5" /> Fill with AI</button>
            )}
            {(canEdit || canEditCard) && (
              <button type="button" onClick={save} disabled={saving || !anyDirty}
                className="inline-flex items-center gap-1.5 rounded-lg gradient-bg px-4 py-2 text-sm font-medium text-white hover:opacity-90 disabled:opacity-50">
                {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Check className="h-4 w-4" />}
                {saving ? 'Saving…' : anyDirty ? 'Save' : 'Saved'}
              </button>
            )}
          </>
        }
      />

      <div className="mx-auto flex max-w-6xl gap-6 p-4 md:p-6">
        {/* The checklist: where things stand, and a way to jump. */}
        <nav aria-label="Setup sections" className="sticky top-4 hidden h-fit w-52 shrink-0 space-y-3 lg:block">
          <div className="h-1.5 overflow-hidden rounded-full bg-muted"><div className="h-full rounded-full bg-primary transition-[width]" style={{ width: `${progress.percent}%` }} /></div>
          <ul className="space-y-0.5">
            {progress.steps.map(s => (
              <li key={s.key}>
                <a href={`#setup-${s.key}`} className="flex items-center gap-2 rounded-lg px-2 py-1.5 text-sm hover:bg-muted">
                  <span className={`flex h-4 w-4 shrink-0 items-center justify-center rounded-full border ${s.done === s.total ? 'border-primary bg-primary text-primary-foreground' : 'border-border'}`}>
                    {s.done === s.total && <Check className="h-2.5 w-2.5" />}
                  </span>
                  <span className="flex-1">{s.label}</span>
                  <span className="text-xs tabular-nums text-muted-foreground">{s.done}/{s.total}</span>
                </a>
              </li>
            ))}
          </ul>
        </nav>

        <div className="min-w-0 flex-1 space-y-5">
          {!installed && (
            <p role="status" className="rounded-xl border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-sm">
              People, agreement, competitor lists, and files and links need one database step that has not been run yet:
              <code className="mx-1 rounded bg-background px-1 py-0.5 text-xs">supabase/migrations/20261130100000_client_setup.sql</code>.
              Until then those parts are switched off. Business details and the brand fields save as usual.
            </p>
          )}
          {mainLocked && <p role="status" className="rounded-xl border border-border bg-muted/40 px-4 py-3 text-sm text-muted-foreground">You can read this page. Changing it needs permission to edit clients.</p>}

          <Section id="business" title="Business" note="Who they are and where to reach them.">
            <Grid>
              <Field label="Client name"><input className={INPUT} value={client.name} disabled={mainLocked} onChange={e => setC('name', e.target.value)} /></Field>
              <Field label="Registered name" hint="As on the agreement and invoices, if different">
                <input className={INPUT} value={profile.legalName} disabled={profileLocked} onChange={e => setP({ legalName: e.target.value })} /></Field>
              <Field label="Phone"><input className={INPUT} inputMode="tel" value={client.phone} disabled={mainLocked} onChange={e => setC('phone', e.target.value)} /></Field>
              <Field label="Email"><input className={INPUT} type="email" value={client.email} disabled={mainLocked} onChange={e => setC('email', e.target.value)} /></Field>
              <Field label="Address" wide><textarea className={AREA} rows={2} value={client.address} disabled={mainLocked} onChange={e => setC('address', e.target.value)} placeholder="Building, street, town, district, PIN" /></Field>
              <Field label="Country"><input className={INPUT} value={client.country} disabled={mainLocked} onChange={e => setC('country', e.target.value)} /></Field>
              <Field label="GSTIN"><input className={INPUT} value={client.gstin} disabled={mainLocked} onChange={e => setC('gstin', e.target.value.toUpperCase())} /></Field>
              <Field label="Website"><input className={INPUT} inputMode="url" value={profile.website} disabled={profileLocked} onChange={e => setP({ website: e.target.value })} placeholder="example.com" /></Field>
              {hasCard && <Field label="Their pages" card hint="Instagram, Facebook, Google Maps: one line, commas between">
                <input className={INPUT} value={card.links ?? ''} disabled={cardLocked} onChange={e => setK('links', e.target.value)} placeholder="instagram.com/…, facebook.com/…" /></Field>}
            </Grid>
          </Section>

          <Section id="agreement" title="Agreement" note="What was agreed, and from when.">
            <Grid>
              <Field label="Signed on"><input className={INPUT} type="date" value={profile.agreement.signedOn} disabled={profileLocked} onChange={e => setAgreement({ signedOn: e.target.value })} /></Field>
              <Field label="Client since"><input className={INPUT} type="date" value={client.partner_since} disabled={mainLocked} onChange={e => setC('partner_since', e.target.value)} /></Field>
              <Field label="Work starts"><input className={INPUT} type="date" value={profile.agreement.startDate} disabled={profileLocked} onChange={e => setAgreement({ startDate: e.target.value })} /></Field>
              <Field label="Ends or renews on"><input className={INPUT} type="date" value={profile.agreement.endDate} disabled={profileLocked} onChange={e => setAgreement({ endDate: e.target.value })} /></Field>
              <Field label="Renewal">
                <Select className={INPUT} value={profile.agreement.renewal} disabled={profileLocked} aria-label="Renewal"
                  onChange={e => setAgreement({ renewal: e.target.value as ClientSetupProfile['agreement']['renewal'] })}>
                  {RENEWALS.map(r => <option key={r || 'unset'} value={r}>{RENEWAL_LABEL[r]}</option>)}
                </Select>
              </Field>
              <Field label="What we will deliver" wide><textarea className={AREA} rows={3} value={profile.agreement.scope} disabled={profileLocked} onChange={e => setAgreement({ scope: e.target.value })} placeholder="12 posts and 4 reels a month, one offer flyer a week, ad management…" /></Field>
              <Field label="Price and payment terms" wide hint="A note for the team. The price itself is set in Packages or service pricing.">
                <textarea className={AREA} rows={2} value={profile.agreement.billingNote} disabled={profileLocked} onChange={e => setAgreement({ billingNote: e.target.value })} /></Field>
            </Grid>
            <AssetGroup kind="agreement" {...assetProps} />
          </Section>

          <Section id="people" title="People" note="Who to talk to, and who says yes to the work.">
            <ContactsEditor contacts={profile.contacts} locked={profileLocked} onChange={contacts => setP({ contacts })} />
            <Grid>
              <Field label="Main contact on the client record" hint="Shown on the client page and invoices">
                <input className={INPUT} value={client.contact_name} disabled={mainLocked} onChange={e => setC('contact_name', e.target.value)} /></Field>
            </Grid>
          </Section>

          <Section id="brand" title="Brand" note="How they look. Prompt Studio writes every prompt from these.">
            {hasCard ? (
              <>
                <LogoField clientId={client.id} value={card.logo ?? ''} locked={cardLocked} onChange={v => setK('logo', v)} notify={toastError} />
                <ColorsEditor value={card.colors ?? ''} locked={cardLocked} onChange={v => setK('colors', v)} />
                <Grid>
                  <Field label="How to use colour" card>
                    <Select className={INPUT} value={card.colorUse ?? ''} disabled={cardLocked} aria-label="How to use colour" onChange={e => setK('colorUse', e.target.value)}>
                      <option value="">Not set</option>
                      {optionsOf('colorUse').map(o => <option key={o} value={o}>{o}</option>)}
                    </Select>
                  </Field>
                  <Field label="Language for voice and text" card>
                    <Select className={INPUT} value={card.language ?? ''} disabled={cardLocked} aria-label="Language" onChange={e => setK('language', e.target.value)}>
                      <option value="">Not set</option>
                      {optionsOf('language').map(o => <option key={o} value={o}>{o}</option>)}
                    </Select>
                  </Field>
                  <Field label="Look and feel" card wide><textarea className={AREA} rows={2} value={card.look ?? ''} disabled={cardLocked} onChange={e => setK('look', e.target.value)} placeholder="Clean and premium, lots of white space, real food photos…" /></Field>
                  <Field label="Always show" card><input className={INPUT} value={card.mustShow ?? ''} disabled={cardLocked} onChange={e => setK('mustShow', e.target.value)} placeholder="Logo, phone number, location" /></Field>
                  <Field label="Never show" card><input className={INPUT} value={card.neverShow ?? ''} disabled={cardLocked} onChange={e => setK('neverShow', e.target.value)} /></Field>
                </Grid>
              </>
            ) : <p className="text-sm text-muted-foreground">The brand fields live on the Client Card, which needs Prompt Studio access.</p>}
            <Grid>
              <Field label="Fonts" hint="Names of the fonts they use; add the font files below">
                <input className={INPUT} value={profile.fonts} disabled={profileLocked} onChange={e => setP({ fonts: e.target.value })} placeholder="Poppins for headings, Manjari for Malayalam" /></Field>
            </Grid>
            <AssetGroup kind="logo" {...assetProps} />
            <AssetGroup kind="brand" {...assetProps} />
          </Section>

          <Section id="files" title="Files and links" note="Drop files here, or paste a link to a file or a whole folder. Big things belong in Drive: add the link.">
            <Grid>
              <Field label="Main Drive folder" wide hint="The one folder everything for this client lives in. Also shown on the client page.">
                <div className="flex gap-2">
                  <input className={INPUT} inputMode="url" value={client.drive_folder_link} disabled={mainLocked} onChange={e => setC('drive_folder_link', e.target.value)} placeholder="https://drive.google.com/drive/folders/…" />
                  {client.drive_folder_link && <a href={client.drive_folder_link} target="_blank" rel="noopener noreferrer" className={GHOST}><ExternalLink className="h-3.5 w-3.5" /> Open</a>}
                </div>
              </Field>
            </Grid>
            <AssetGroup kind="photo" {...assetProps} />
            <AssetGroup kind="document" {...assetProps} />
          </Section>

          <Section id="work" title="Past work" note="What they already posted or printed, so new work starts from what exists.">
            {hasCard && <Grid>
              <Field label="Existing designs, in words" card wide><textarea className={AREA} rows={2} value={card.history ?? ''} disabled={cardLocked} onChange={e => setK('history', e.target.value)} placeholder="Red and yellow offer posters, a logo in the top left, price in a round badge…" /></Field>
            </Grid>}
            <AssetGroup kind="reference" {...assetProps}
              extra={<button type="button" disabled={profileLocked} onClick={() => setShowMeta(true)} className={GHOST}><ImageIcon className="h-3.5 w-3.5" /> Take from their Meta page</button>} />
          </Section>

          <Section id="market" title="Market" note="Who they sell to, who they are up against, and who to measure against.">
            {hasCard && <Grid>
              <Field label="What they sell or do" card wide><input className={INPUT} value={card.business ?? ''} disabled={cardLocked} onChange={e => setK('business', e.target.value)} /></Field>
              <Field label="Why people choose them" card wide><textarea className={AREA} rows={2} value={card.offer ?? ''} disabled={cardLocked} onChange={e => setK('offer', e.target.value)} /></Field>
              <Field label="Audience" card wide><input className={INPUT} value={card.audience ?? ''} disabled={cardLocked} onChange={e => setK('audience', e.target.value)} placeholder="Families in Kozhikode town, 25 to 45" /></Field>
              <Field label="Main goal" card>
                <Select className={INPUT} value={card.goal ?? ''} disabled={cardLocked} aria-label="Main goal" onChange={e => setK('goal', e.target.value)}>
                  <option value="">Not set</option>
                  {optionsOf('goal').map(o => <option key={o} value={o}>{o}</option>)}
                </Select>
              </Field>
              <Field label="Pages they like or compete with" card><input className={INPUT} value={card.competitors ?? ''} disabled={cardLocked} onChange={e => setK('competitors', e.target.value)} placeholder="@handle, @handle" /></Field>
            </Grid>}
            <Grid>
              <Field label="Age"><input className={INPUT} value={profile.audience.age} disabled={profileLocked} onChange={e => setAudience({ age: e.target.value })} placeholder="25 to 45" /></Field>
              <Field label="Gender"><input className={INPUT} value={profile.audience.gender} disabled={profileLocked} onChange={e => setAudience({ gender: e.target.value })} placeholder="All, mostly women…" /></Field>
              <Field label="Places"><input className={INPUT} value={profile.audience.places} disabled={profileLocked} onChange={e => setAudience({ places: e.target.value })} placeholder="Kozhikode, Malappuram, Gulf Malayalis" /></Field>
              <Field label="Interests"><input className={INPUT} value={profile.audience.interests} disabled={profileLocked} onChange={e => setAudience({ interests: e.target.value })} /></Field>
            </Grid>
            <NamedLinksEditor title="Competitors" addLabel="Add competitor" rows={profile.competitors} locked={profileLocked} onChange={competitors => setP({ competitors })} notePlaceholder="What they do well" />
            <NamedLinksEditor title="Benchmarks" hint="Brands to measure against or learn from, here or anywhere" addLabel="Add benchmark" rows={profile.benchmarks} locked={profileLocked} onChange={benchmarks => setP({ benchmarks })} notePlaceholder="What to match: followers, look, reach" />
          </Section>

          <Section id="handover" title="Handover notes" note="What the team needs to know that fits nowhere else.">
            <Grid>
              <Field label="Access" wide hint="Who holds page, ad account and website access, and who gave it. Never write a password here.">
                <textarea className={AREA} rows={2} value={profile.access} disabled={profileLocked} onChange={e => setP({ access: e.target.value })} placeholder="Instagram: added as editor by the owner. Ad account: partner access requested." /></Field>
              <Field label="Notes" wide><textarea className={AREA} rows={3} value={profile.notes} disabled={profileLocked} onChange={e => setP({ notes: e.target.value })} placeholder="Best time to call, festivals that matter to them, things to avoid…" /></Field>
            </Grid>
          </Section>

          {canOpenStudio && <p className="text-xs text-muted-foreground">
            The Client Card has more fields (posting rhythm, platforms, feed style). <Link href="/dashboard/prompt-studio" className="underline underline-offset-2 hover:text-foreground">Open it in Prompt Studio</Link>.
          </p>}
        </div>
      </div>

      {showAi && <AiFill clientId={client.id} clientName={client.name} card={hasCard ? card : null} links={[card.links, profile.website].filter(Boolean).join(', ')}
        canFillCard={hasCard && canEditCard}
        onClose={() => setShowAi(false)}
        onSuggestion={s => { applySuggestion(s); setShowAi(false); success(`Filled ${suggestionCount(s)} details`, 'Check them, then press Save.') }}
        onCardFields={values => { setCard(c => ({ ...c, ...values })); setDirty(d => ({ ...d, card: true })); setShowAi(false); success(`Filled ${Object.keys(values).length} Client Card fields`, 'Check them, then press Save.') }} />}
      {showMeta && <MetaPicker clientId={client.id} onClose={() => setShowMeta(false)} onAdded={added => { onAdded(added); setShowMeta(false); success(`Added ${added.length} post${added.length === 1 ? '' : 's'}`) }} />}
      <ToastContainer toasts={toasts} onDismiss={dismiss} />
    </>
  )
}

// ── Layout pieces ─────────────────────────────────────────────────────────────

function Section({ id, title, note, children }: { id: string; title: string; note: string; children: React.ReactNode }) {
  return (
    <section id={`setup-${id}`} className="scroll-mt-4 space-y-4 rounded-2xl border border-border bg-card p-4 md:p-5">
      <div>
        <h2 className="text-base font-semibold">{title}</h2>
        <p className="text-sm text-muted-foreground">{note}</p>
      </div>
      {children}
    </section>
  )
}
function Grid({ children }: { children: React.ReactNode }) {
  return <div className="grid gap-3 sm:grid-cols-2">{children}</div>
}
function Field({ label, hint, wide, card, children }: { label: string; hint?: string; wide?: boolean; card?: boolean; children: React.ReactNode }) {
  return (
    <label className={`block space-y-1 ${wide ? 'sm:col-span-2' : ''}`}>
      <span className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
        {label}
        {card && <span className="rounded border border-border px-1 py-px text-[9px] uppercase tracking-wider" title="Stored on the Client Card, which Prompt Studio writes prompts from">Client Card</span>}
      </span>
      {children}
      {hint && <span className="block text-xs text-muted-foreground">{hint}</span>}
    </label>
  )
}

// ── People ────────────────────────────────────────────────────────────────────

function ContactsEditor({ contacts, locked, onChange }: { contacts: SetupContact[]; locked: boolean; onChange: (next: SetupContact[]) => void }) {
  const patch = (i: number, p: Partial<SetupContact>) => onChange(contacts.map((c, j) => (j === i ? { ...c, ...p } : c)))
  return (
    <div className="space-y-2">
      {contacts.map((c, i) => (
        <div key={i} className="grid gap-2 rounded-xl border border-border p-3 sm:grid-cols-[1fr_1fr_1fr_1fr_auto]">
          <input className={INPUT} value={c.name} disabled={locked} onChange={e => patch(i, { name: e.target.value })} placeholder="Name" aria-label="Contact name" />
          <input className={INPUT} value={c.role} disabled={locked} onChange={e => patch(i, { role: e.target.value })} placeholder="Owner, manager, accounts…" aria-label="Role" />
          <input className={INPUT} inputMode="tel" value={c.phone} disabled={locked} onChange={e => patch(i, { phone: e.target.value })} placeholder="Phone / WhatsApp" aria-label="Phone" />
          <input className={INPUT} type="email" value={c.email} disabled={locked} onChange={e => patch(i, { email: e.target.value })} placeholder="Email" aria-label="Email" />
          <div className="flex items-center gap-2">
            <button type="button" role="switch" aria-checked={c.approves} disabled={locked} onClick={() => patch(i, { approves: !c.approves })}
              className={`rounded-full border px-2.5 py-1.5 text-xs font-medium ${c.approves ? 'border-primary bg-primary/10 text-primary' : 'border-border text-muted-foreground'}`}>
              {c.approves ? 'Approves work' : 'Approves?'}
            </button>
            <button type="button" disabled={locked} onClick={() => onChange(contacts.filter((_, j) => j !== i))} aria-label={`Remove ${c.name || 'this person'}`} className="rounded-lg p-2 text-muted-foreground hover:bg-muted hover:text-foreground"><Trash2 className="h-4 w-4" /></button>
          </div>
        </div>
      ))}
      <button type="button" disabled={locked} onClick={() => onChange([...contacts, { name: '', role: '', phone: '', email: '', approves: contacts.length === 0 }])} className={GHOST}><Plus className="h-3.5 w-3.5" /> Add a person</button>
    </div>
  )
}

function NamedLinksEditor({ title, hint, addLabel, rows, locked, onChange, notePlaceholder }: {
  title: string; hint?: string; addLabel: string; rows: SetupNamedLink[]; locked: boolean; onChange: (next: SetupNamedLink[]) => void; notePlaceholder: string
}) {
  const patch = (i: number, p: Partial<SetupNamedLink>) => onChange(rows.map((r, j) => (j === i ? { ...r, ...p } : r)))
  return (
    <div className="space-y-2">
      <p className="text-xs font-medium text-muted-foreground">{title}{hint && <span className="ml-1.5 font-normal">· {hint}</span>}</p>
      {rows.map((r, i) => (
        <div key={i} className="grid gap-2 sm:grid-cols-[1fr_1.2fr_1.5fr_auto]">
          <input className={INPUT} value={r.name} disabled={locked} onChange={e => patch(i, { name: e.target.value })} placeholder="Name" aria-label={`${title} name`} />
          <input className={INPUT} inputMode="url" value={r.link} disabled={locked} onChange={e => patch(i, { link: e.target.value })} placeholder="Page or website" aria-label={`${title} link`} />
          <input className={INPUT} value={r.note} disabled={locked} onChange={e => patch(i, { note: e.target.value })} placeholder={notePlaceholder} aria-label={`${title} note`} />
          <button type="button" disabled={locked} onClick={() => onChange(rows.filter((_, j) => j !== i))} aria-label={`Remove ${r.name || 'this row'}`} className="rounded-lg p-2 text-muted-foreground hover:bg-muted hover:text-foreground"><Trash2 className="h-4 w-4" /></button>
        </div>
      ))}
      <button type="button" disabled={locked} onClick={() => onChange([...rows, { name: '', link: '', note: '' }])} className={GHOST}><Plus className="h-3.5 w-3.5" /> {addLabel}</button>
    </div>
  )
}

// ── Brand ─────────────────────────────────────────────────────────────────────

function ColorsEditor({ value, locked, onChange }: { value: string; locked: boolean; onChange: (text: string) => void }) {
  const colors = colorsFromText(value)
  const write = (next: SetupColor[]) => onChange(colorsToText(next))
  return (
    <div className="space-y-2">
      <p className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">Brand colours
        <span className="rounded border border-border px-1 py-px text-[9px] uppercase tracking-wider">Client Card</span></p>
      <div className="flex flex-wrap gap-2">
        {colors.map((c, i) => (
          <div key={c.hex} className="flex items-center gap-2 rounded-xl border border-border p-1.5 pr-2">
            <input type="color" value={c.hex} disabled={locked} aria-label={`Colour ${i + 1}`}
              onChange={e => write(colors.map((x, j) => (j === i ? { ...x, hex: e.target.value.toUpperCase() } : x)))}
              className="h-8 w-8 cursor-pointer rounded-lg border-0 bg-transparent p-0" />
            <input value={c.name} disabled={locked} placeholder={c.hex} aria-label={`Name of colour ${i + 1}`}
              onChange={e => write(colors.map((x, j) => (j === i ? { ...x, name: e.target.value.replace(/[#,]/g, '') } : x)))}
              className="w-24 bg-transparent text-sm outline-none placeholder:text-muted-foreground" />
            <button type="button" disabled={locked} onClick={() => write(colors.filter((_, j) => j !== i))} aria-label={`Remove ${c.name || c.hex}`} className="text-muted-foreground hover:text-foreground"><X className="h-3.5 w-3.5" /></button>
          </div>
        ))}
        {colors.length < 12 && (
          <button type="button" disabled={locked} className={GHOST}
            onClick={() => { const free = ['#111827', '#F59E0B', '#DC2626', '#2563EB', '#16A34A', '#FFFFFF'].find(h => !colors.some(c => c.hex === h)) ?? '#888888'; write([...colors, { hex: free, name: '' }]) }}>
            <Plus className="h-3.5 w-3.5" /> Add colour
          </button>
        )}
      </div>
    </div>
  )
}

function LogoField({ clientId, value, locked, onChange, notify }: { clientId: string; value: string; locked: boolean; onChange: (url: string) => void; notify: (title: string, body?: string) => void }) {
  const [busy, setBusy] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  async function upload(file: File) {
    setBusy(true)
    try {
      const prep = await prepareLogoUpload(clientId, file.name, file.type)
      if (!prep.ok || !prep.data) { notify('Could not upload the logo', prep.error); return }
      const put = await fetch(prep.data.uploadUrl, { method: 'PUT', headers: { 'Content-Type': file.type }, body: file })
      if (!put.ok) { notify('Could not upload the logo', 'Try again.'); return }
      onChange(prep.data.publicUrl)
    } catch { notify('Could not upload the logo', 'Check the connection and try again.') } finally { setBusy(false) }
  }
  return (
    <div className="flex items-center gap-3">
      <span className="flex h-16 w-16 shrink-0 items-center justify-center overflow-hidden rounded-xl border border-border bg-muted/40">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        {value ? <img src={value} alt="Logo" className="max-h-full max-w-full object-contain" /> : <ImageIcon className="h-5 w-5 text-muted-foreground" />}
      </span>
      <div className="min-w-0 flex-1 space-y-1.5">
        <p className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">Logo for designs
          <span className="rounded border border-border px-1 py-px text-[9px] uppercase tracking-wider">Client Card</span></p>
        <div className="flex gap-2">
          <input className={INPUT} inputMode="url" value={value} disabled={locked} onChange={e => onChange(e.target.value)} placeholder="Upload a PNG, JPG or WebP, or paste a link" aria-label="Logo link" />
          <input ref={input} type="file" accept="image/png,image/jpeg,image/webp" hidden onChange={e => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void upload(f) }} />
          <button type="button" disabled={locked || busy} onClick={() => input.current?.click()} className={GHOST}>
            {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Upload className="h-3.5 w-3.5" />} Upload
          </button>
        </div>
        <p className="text-xs text-muted-foreground">The picture the AI tools are given. Keep the SVG, AI and PDF originals under Logo files below.</p>
      </div>
    </div>
  )
}

// ── Files and links: one group per kind ───────────────────────────────────────

function AssetGroup({ kind, clientId, assets, locked, onAdded, onRemoved, notify, extra }: {
  kind: AssetKind; clientId: string; assets: ClientAsset[]; locked: boolean
  onAdded: (added: ClientAsset[]) => void; onRemoved: (id: string) => void
  notify: (title: string, body?: string) => void; extra?: React.ReactNode
}) {
  const mine = assets.filter(a => a.kind === kind)
  const [link, setLink] = useState('')
  const [busy, setBusy] = useState<string | null>(null)
  const [over, setOver] = useState(false)
  const [removing, setRemoving] = useState<string | null>(null)
  const picker = useRef<HTMLInputElement>(null)
  const info = link.trim() ? describeLink(link) : null

  async function addLink() {
    if (!info || busy) return
    setBusy('Adding link…')
    try {
      const res = await addClientLink(clientId, { kind, url: info.url })
      if (res.ok) { onAdded([res.data]); setLink('') } else notify('Could not add the link', res.error)
    } catch { notify('Could not add the link', 'Check the connection and try again.') } finally { setBusy(null) }
  }

  async function uploadAll(files: File[]) {
    if (busy || !files.length) return
    const added: ClientAsset[] = []
    try {
      for (let i = 0; i < files.length; i++) {
        const file = files[i]
        const problem = uploadProblem(file)
        if (problem) { notify('Not uploaded', problem); continue }
        setBusy(files.length > 1 ? `Uploading ${i + 1} of ${files.length}…` : `Uploading ${file.name}…`)
        const prep = await prepareClientUpload(clientId, { name: file.name, size: file.size })
        if (!prep.ok) { notify(`Could not upload ${file.name}`, prep.error); continue }
        const put = await fetch(prep.data.uploadUrl, { method: 'PUT', headers: { 'Content-Type': file.type || 'application/octet-stream' }, body: file })
        if (!put.ok) { notify(`Could not upload ${file.name}`, 'The upload was refused. Try again.'); continue }
        const res = await addClientUpload(clientId, { kind, path: prep.data.path, name: file.name, mimeType: file.type })
        if (res.ok) added.push(res.data); else notify(`Could not save ${file.name}`, res.error)
      }
    } catch { notify('The upload stopped', 'Check the connection and try again.') } finally {
      setBusy(null)
      if (added.length) onAdded(added)
    }
  }

  async function remove(id: string) {
    setRemoving(id)
    try {
      const res = await removeClientAsset(clientId, id)
      if (res.ok) onRemoved(id); else notify('Could not remove it', res.error)
    } catch { notify('Could not remove it', 'Check the connection and try again.') } finally { setRemoving(null) }
  }

  return (
    <div
      onDragOver={e => { if (!locked && e.dataTransfer.types.includes('Files')) { e.preventDefault(); setOver(true) } }}
      onDragLeave={e => { if (e.currentTarget === e.target) setOver(false) }}
      onDrop={e => { if (locked || !e.dataTransfer.files.length) return; e.preventDefault(); setOver(false); void uploadAll([...e.dataTransfer.files]) }}
      className={`space-y-2 rounded-xl border border-dashed p-3 transition-colors ${over ? 'border-primary bg-primary/5' : 'border-border'}`}>
      <div className="flex flex-wrap items-baseline justify-between gap-x-3">
        <p className="text-sm font-medium">{ASSET_KIND_LABEL[kind]}{mine.length > 0 && <span className="ml-1.5 text-xs font-normal text-muted-foreground">{mine.length}</span>}</p>
        <p className="text-xs text-muted-foreground">{ASSET_KIND_HINT[kind]}</p>
      </div>

      {mine.length > 0 && (
        <ul className="grid gap-2 sm:grid-cols-2">
          {mine.map(a => (
            <li key={a.id} className="flex items-center gap-2.5 rounded-lg border border-border bg-background p-2">
              <span className="flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded-md bg-muted/60 text-muted-foreground">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                {a.thumbUrl ? <img src={a.thumbUrl} alt="" className="h-full w-full object-cover" loading="lazy" />
                  : a.source === 'upload' ? <FileText className="h-4 w-4" />
                  : describeLink(a.openUrl ?? '')?.isFolder ? <Folder className="h-4 w-4" /> : <Link2 className="h-4 w-4" />}
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm">{a.title}</span>
                <span className="block truncate text-xs text-muted-foreground">
                  {a.source === 'upload' ? ['Uploaded', bytes(a.sizeBytes)].filter(Boolean).join(' · ')
                    : a.source === 'meta' ? 'From their Meta page'
                    : describeLink(a.openUrl ?? '')?.provider ?? 'Link'}
                </span>
              </span>
              {a.openUrl && <a href={a.openUrl} target="_blank" rel="noopener noreferrer" aria-label={`Open ${a.title}`} className="rounded-lg p-2 text-muted-foreground hover:bg-muted hover:text-foreground"><ExternalLink className="h-4 w-4" /></a>}
              {!locked && <button type="button" disabled={removing === a.id} onClick={() => void remove(a.id)} aria-label={`Remove ${a.title}`} className="rounded-lg p-2 text-muted-foreground hover:bg-muted hover:text-foreground">
                {removing === a.id ? <Loader2 className="h-4 w-4 animate-spin" /> : <Trash2 className="h-4 w-4" />}
              </button>}
            </li>
          ))}
        </ul>
      )}

      {!locked && (
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex min-w-[14rem] flex-1 gap-2">
            <input className={INPUT} inputMode="url" value={link} onChange={e => setLink(e.target.value)}
              onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); void addLink() } }}
              placeholder="Paste a link: Drive file or folder, or any address" aria-label={`Link for ${ASSET_KIND_LABEL[kind]}`} />
            <button type="button" disabled={!info || !!busy} onClick={() => void addLink()} className={GHOST}><Link2 className="h-3.5 w-3.5" /> Add link</button>
          </div>
          <input ref={picker} type="file" multiple hidden onChange={e => { const files = [...(e.target.files ?? [])]; e.target.value = ''; void uploadAll(files) }} />
          <button type="button" disabled={!!busy} onClick={() => picker.current?.click()} className={GHOST}><Upload className="h-3.5 w-3.5" /> Upload</button>
          {extra}
        </div>
      )}
      {!locked && (busy
        ? <p role="status" className="flex items-center gap-1.5 text-xs text-muted-foreground"><Loader2 className="h-3 w-3 animate-spin" /> {busy}</p>
        : link.trim() && !info ? <p className="text-xs text-destructive">That is not a web address yet.</p>
        : info ? <p className="text-xs text-muted-foreground">{info.provider}{info.isFolder ? ' folder' : ''}. Make sure it is shared so the team can open it.</p>
        : <p className="text-xs text-muted-foreground">Or drop files here. Up to 25 MB each.</p>)}
    </div>
  )
}

// ── Past work from the client's own Meta page ─────────────────────────────────

function MetaPicker({ clientId, onClose, onAdded }: { clientId: string; onClose: () => void; onAdded: (added: ClientAsset[]) => void }) {
  const [state, setState] = useState<{ loading: boolean; error?: string; connected?: boolean; posts: MetaPost[] }>({ loading: true, posts: [] })
  const [picked, setPicked] = useState<Set<string>>(() => new Set())
  const [saving, setSaving] = useState(false)
  useEffect(() => {
    let alive = true
    listClientMetaPosts(clientId).then(
      res => { if (alive) setState(res.ok ? { loading: false, connected: res.data.connected, posts: res.data.posts } : { loading: false, error: res.error, posts: [] }) },
      () => { if (alive) setState({ loading: false, error: 'Could not load their posts.', posts: [] }) },
    )
    return () => { alive = false }
  }, [clientId])
  const toggle = (id: string) => setPicked(prev => { const next = new Set(prev); if (next.has(id)) next.delete(id); else if (next.size < 24) next.add(id); return next })
  async function add() {
    setSaving(true)
    try {
      const res = await addClientMetaPosts(clientId, [...picked])
      if (res.ok) onAdded(res.data); else setState(s => ({ ...s, error: res.error }))
    } catch { setState(s => ({ ...s, error: 'Could not add those posts.' })) } finally { setSaving(false) }
  }
  return (
    <ModalOverlay onClose={onClose} sheetOnMobile>
      <div className="flex h-[85dvh] w-full flex-col overflow-hidden rounded-t-2xl border border-border bg-card sm:h-auto sm:max-h-[80dvh] sm:w-[44rem] sm:rounded-2xl">
        <div className="flex items-center gap-2 border-b border-border px-4 py-3">
          <h2 className="flex-1 text-base font-semibold">Their best posts</h2>
          <button type="button" onClick={onClose} aria-label="Close" className="rounded-full p-2 text-muted-foreground hover:bg-muted"><X className="h-4 w-4" /></button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto p-4">
          {state.loading && <p role="status" className="flex items-center justify-center gap-2 py-10 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" /> Loading their posts…</p>}
          {state.error && <p role="alert" className="mb-3 rounded-lg bg-destructive/10 px-3 py-2 text-sm text-destructive">{state.error}</p>}
          {!state.loading && state.connected === false && (
            <p className="py-8 text-center text-sm text-muted-foreground">This client&apos;s Facebook or Instagram page is not connected yet. Connect it under Social on the client page, sync once, and their posts appear here. Until then, upload past designs or paste links to them.</p>
          )}
          {!state.loading && state.connected && state.posts.length === 0 && <p className="py-8 text-center text-sm text-muted-foreground">The page is connected but no posts have been synced yet.</p>}
          <ul className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            {state.posts.map(p => {
              const on = picked.has(p.id)
              return (
                <li key={p.id}>
                  <button type="button" role="checkbox" aria-checked={on} onClick={() => toggle(p.id)}
                    className={`relative block w-full overflow-hidden rounded-xl border text-left ${on ? 'border-primary ring-2 ring-primary/30' : 'border-border'}`}>
                    <span className="flex aspect-square items-center justify-center bg-muted/60 text-muted-foreground">
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      {p.thumbUrl ? <img src={p.thumbUrl} alt="" className="h-full w-full object-cover" loading="lazy" /> : <ImageIcon className="h-5 w-5" />}
                    </span>
                    <span className="block space-y-0.5 p-2">
                      <span className="block truncate text-xs">{p.caption || p.kind}</span>
                      <span className="block truncate text-[11px] text-muted-foreground">{[p.kind, p.interactions != null ? `${p.interactions} interactions` : '', p.account].filter(Boolean).join(' · ')}</span>
                    </span>
                    {on && <span className="absolute right-2 top-2 flex h-5 w-5 items-center justify-center rounded-full bg-primary text-primary-foreground"><Check className="h-3 w-3" /></span>}
                  </button>
                </li>
              )
            })}
          </ul>
        </div>
        <div className="flex items-center justify-between gap-3 border-t border-border px-4 py-3">
          <p className="text-xs text-muted-foreground">Each is kept as a link to the post. Up to 24 at a time.</p>
          <button type="button" disabled={!picked.size || saving} onClick={() => void add()}
            className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-4 py-2 text-sm font-medium text-primary-foreground disabled:opacity-40">
            {saving && <Loader2 className="h-4 w-4 animate-spin" />} Add {picked.size || ''}
          </button>
        </div>
      </div>
    </ModalOverlay>
  )
}

// ── Fill with AI ──────────────────────────────────────────────────────────────

const SUGGESTION_LABEL: Record<string, string> = {
  name: 'Client name', contact_name: 'Main contact', phone: 'Phone', email: 'Email', address: 'Address', country: 'Country', gstin: 'GSTIN',
  business: 'What they sell or do', offer: 'Why people choose them', audience: 'Audience', look: 'Look and feel', colors: 'Brand colours',
  competitors: 'Competitor pages', links: 'Their pages', history: 'Existing designs', location: 'Location',
  legalName: 'Registered name', website: 'Website', contacts: 'People', startDate: 'Work starts', endDate: 'Ends or renews on',
  scope: 'What we will deliver', billingNote: 'Price and payment terms',
}

/** A suggestion as rows a person can untick, and the same rows turned back into a suggestion. */
function rowsOf(s: SetupSuggestion): { id: string; label: string; text: string }[] {
  const rows: { id: string; label: string; text: string }[] = []
  for (const [k, v] of Object.entries(s.client)) rows.push({ id: `client.${k}`, label: SUGGESTION_LABEL[k] ?? k, text: v ?? '' })
  for (const [k, v] of Object.entries(s.card)) rows.push({ id: `card.${k}`, label: SUGGESTION_LABEL[k] ?? k, text: v ?? '' })
  if (s.profile.legalName) rows.push({ id: 'profile.legalName', label: SUGGESTION_LABEL.legalName, text: s.profile.legalName })
  if (s.profile.website) rows.push({ id: 'profile.website', label: SUGGESTION_LABEL.website, text: s.profile.website })
  if (s.profile.contacts?.length) rows.push({ id: 'profile.contacts', label: SUGGESTION_LABEL.contacts, text: s.profile.contacts.map(c => [c.name, c.role, c.phone].filter(Boolean).join(', ')).join(' · ') })
  if (s.profile.competitors?.length) rows.push({ id: 'profile.competitors', label: 'Competitors', text: s.profile.competitors.map(c => c.name || c.link).join(', ') })
  for (const [k, v] of Object.entries(s.profile.agreement ?? {})) rows.push({ id: `agreement.${k}`, label: SUGGESTION_LABEL[k] ?? k, text: String(v ?? '') })
  return rows
}
function keepOnly(s: SetupSuggestion, keep: Set<string>): SetupSuggestion {
  const pick = <T extends Record<string, unknown>>(o: T, prefix: string) => Object.fromEntries(Object.entries(o).filter(([k]) => keep.has(`${prefix}.${k}`))) as T
  const agreement = pick(s.profile.agreement ?? {}, 'agreement')
  return {
    client: pick(s.client, 'client'), card: pick(s.card, 'card'),
    profile: {
      ...(keep.has('profile.legalName') && s.profile.legalName ? { legalName: s.profile.legalName } : {}),
      ...(keep.has('profile.website') && s.profile.website ? { website: s.profile.website } : {}),
      ...(keep.has('profile.contacts') && s.profile.contacts ? { contacts: s.profile.contacts } : {}),
      ...(keep.has('profile.competitors') && s.profile.competitors ? { competitors: s.profile.competitors } : {}),
      ...(Object.keys(agreement).length ? { agreement } : {}),
    },
  }
}

function AiFill({ clientId, clientName, card, links, canFillCard, onClose, onSuggestion, onCardFields }: {
  clientId: string; clientName: string; card: Record<string, string> | null; links: string; canFillCard: boolean
  onClose: () => void; onSuggestion: (s: SetupSuggestion) => void; onCardFields: (values: Record<string, string>) => void
}) {
  const [tab, setTab] = useState<'paste' | 'web'>('paste')
  const [text, setText] = useState('')
  const [answer, setAnswer] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [found, setFound] = useState<SetupSuggestion | null>(null)
  const [keep, setKeep] = useState<Set<string>>(() => new Set())
  const [copied, setCopied] = useState(false)
  const rows = found ? rowsOf(found) : []

  async function read() {
    setBusy(true); setError(null)
    try {
      const res = await suggestClientSetup(clientId, text)
      if (!res.ok) { setError(res.error); return }
      const r = rowsOf(res.data)
      if (!r.length) { setError('Nothing to fill was found in that text.'); return }
      setFound(res.data); setKeep(new Set(r.map(x => x.id)))
    } catch { setError('Could not reach the AI. Check the connection and try again.') } finally { setBusy(false) }
  }
  async function copyPrompt() {
    const prompt = cardFillPrompt({ name: clientName, links, card })
    try { await navigator.clipboard.writeText(prompt); setCopied(true); setTimeout(() => setCopied(false), 2000) } catch { setError('Could not copy. Allow clipboard access and try again.') }
  }
  function useAnswer() {
    const parsed = parseCardAnswer(answer)
    if (!parsed.filled.length) { setError('No Client Card fields were found in that answer. Paste the whole answer, as the AI wrote it.'); return }
    onCardFields(parsed.card)
  }

  return (
    <ModalOverlay onClose={onClose} sheetOnMobile>
      <div className="flex h-[88dvh] w-full flex-col overflow-hidden rounded-t-2xl border border-border bg-card sm:h-auto sm:max-h-[85dvh] sm:w-[36rem] sm:rounded-2xl">
        <div className="flex items-center gap-2 px-4 pb-2 pt-3">
          <h2 className="flex-1 text-base font-semibold">Fill with AI</h2>
          <button type="button" onClick={onClose} aria-label="Close" className="rounded-full p-2 text-muted-foreground hover:bg-muted"><X className="h-4 w-4" /></button>
        </div>
        <div role="tablist" className="mx-4 flex gap-1 rounded-lg bg-muted p-0.5">
          {([['paste', 'Paste what you have'], ['web', 'Research on the web']] as const).map(([key, label]) => (
            <button key={key} type="button" role="tab" aria-selected={tab === key} onClick={() => { setTab(key); setError(null) }}
              className={`flex-1 rounded-md px-3 py-1.5 text-xs font-medium ${tab === key ? 'bg-background shadow-sm' : 'text-muted-foreground'}`}>{label}</button>
          ))}
        </div>
        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-4">
          {error && <p role="alert" className="rounded-lg bg-destructive/10 px-3 py-2 text-sm text-destructive">{error}</p>}
          {tab === 'paste' ? (found ? (
            <>
              <p className="text-sm text-muted-foreground">Found {rows.length} details. Untick anything that is wrong. Nothing is saved until you press Save on the page.</p>
              <ul className="space-y-1">
                {rows.map(r => {
                  const on = keep.has(r.id)
                  return (
                    <li key={r.id}>
                      <button type="button" role="checkbox" aria-checked={on}
                        onClick={() => setKeep(prev => { const next = new Set(prev); if (next.has(r.id)) next.delete(r.id); else next.add(r.id); return next })}
                        className="flex w-full items-start gap-2.5 rounded-lg px-2 py-1.5 text-left hover:bg-muted">
                        <span className={`mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded border ${on ? 'border-primary bg-primary text-primary-foreground' : 'border-border'}`}>{on && <Check className="h-3 w-3" />}</span>
                        <span className="min-w-0 flex-1"><span className="block text-xs font-medium text-muted-foreground">{r.label}</span><span className="block break-words text-sm">{r.text}</span></span>
                      </button>
                    </li>
                  )
                })}
              </ul>
            </>
          ) : (
            <>
              <p className="text-sm text-muted-foreground">Paste the agreement text, the client&apos;s WhatsApp message or email, their website&apos;s About page, or a visiting card typed out. The details are read out of it and put in the form for you to check.</p>
              <textarea className={AREA} rows={10} value={text} onChange={e => setText(e.target.value)} placeholder="Paste here…" aria-label="Text to read" />
              <p className="text-xs text-muted-foreground">The text is sent to the AI service the app already uses for AI Capture. Do not paste passwords or bank details.</p>
            </>
          )) : (
            <>
              <p className="text-sm text-muted-foreground">For a client you know little about. Copy the prompt, paste it into Claude, ChatGPT or Gemini with web search on, then paste its answer back here. It fills the Client Card fields: business, audience, look, colours, competitors.</p>
              <button type="button" onClick={() => void copyPrompt()} className={GHOST}>{copied ? <Check className="h-3.5 w-3.5" /> : <Sparkles className="h-3.5 w-3.5" />} {copied ? 'Copied' : 'Copy the research prompt'}</button>
              <textarea className={AREA} rows={9} value={answer} onChange={e => setAnswer(e.target.value)} placeholder="Paste the AI's answer here…" aria-label="The AI's answer" disabled={!canFillCard} />
              {!canFillCard && <p className="text-xs text-muted-foreground">Filling the Client Card needs Prompt Studio&apos;s manage permission.</p>}
            </>
          )}
        </div>
        <div className="flex items-center justify-end gap-2 border-t border-border px-4 py-3">
          {tab === 'paste' && found && <button type="button" onClick={() => setFound(null)} className={GHOST}>Back</button>}
          {tab === 'paste' && !found && <button type="button" disabled={busy || text.trim().length < 20} onClick={() => void read()}
            className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-4 py-2 text-sm font-medium text-primary-foreground disabled:opacity-40">
            {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Sparkles className="h-4 w-4" />} {busy ? 'Reading…' : 'Read it'}</button>}
          {tab === 'paste' && found && <button type="button" disabled={!keep.size} onClick={() => onSuggestion(keepOnly(found, keep))}
            className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-4 py-2 text-sm font-medium text-primary-foreground disabled:opacity-40">Fill the form</button>}
          {tab === 'web' && <button type="button" disabled={!canFillCard || answer.trim().length < 10} onClick={useAnswer}
            className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-4 py-2 text-sm font-medium text-primary-foreground disabled:opacity-40">Fill the Client Card</button>}
        </div>
      </div>
    </ModalOverlay>
  )
}
