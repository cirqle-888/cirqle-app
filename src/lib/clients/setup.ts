/**
 * Client setup: everything gathered once, when a client signs.
 *
 * Where each thing is kept, so nothing is stored twice:
 *   - the clients row      name, contact, phone, email, address, GSTIN, Drive folder
 *   - the Client Card      what Prompt Studio writes prompts from: business, offer,
 *                          audience, look, colours, logo, competitors' pages
 *   - client_setup.profile what neither has a place for (this file's Profile)
 *   - client_assets        files and links
 *
 * This file is the part with no React and no server in it, so it can be tested.
 */

export interface SetupContact { name: string; role: string; phone: string; email: string; approves: boolean }
export interface SetupNamedLink { name: string; link: string; note: string }
export interface SetupColor { hex: string; name: string }

export interface ClientSetupProfile {
  legalName: string
  website: string
  contacts: SetupContact[]
  agreement: {
    signedOn: string; startDate: string; endDate: string
    renewal: '' | 'none' | 'monthly' | 'quarterly' | 'yearly'
    scope: string; billingNote: string
  }
  fonts: string
  audience: { age: string; gender: string; places: string; interests: string }
  competitors: SetupNamedLink[]
  benchmarks: SetupNamedLink[]
  access: string
  notes: string
}

export const RENEWALS = ['', 'none', 'monthly', 'quarterly', 'yearly'] as const
export const RENEWAL_LABEL: Record<ClientSetupProfile['agreement']['renewal'], string> = {
  '': 'Not decided', none: 'One time, no renewal', monthly: 'Renews monthly', quarterly: 'Renews every 3 months', yearly: 'Renews yearly',
}

export const EMPTY_PROFILE: ClientSetupProfile = {
  legalName: '', website: '', contacts: [],
  agreement: { signedOn: '', startDate: '', endDate: '', renewal: '', scope: '', billingNote: '' },
  fonts: '', audience: { age: '', gender: '', places: '', interests: '' },
  competitors: [], benchmarks: [], access: '', notes: '',
}

const str = (v: unknown, max: number): string => (typeof v === 'string' ? v.trim().slice(0, max) : '')
const date = (v: unknown): string => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : '')
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {})
const list = (v: unknown, max: number): unknown[] => (Array.isArray(v) ? v.slice(0, max) : [])

/** A web address someone typed: "example.com" becomes https://example.com. '' when it is not one. */
export function cleanUrl(v: unknown, max = 500): string {
  const raw = str(v, max)
  if (!raw) return ''
  const withScheme = /^https?:\/\//i.test(raw) ? raw : /^[\w-]+(\.[\w-]+)+([/?#].*)?$/.test(raw) ? `https://${raw}` : ''
  if (!withScheme) return ''
  try { const u = new URL(withScheme); return u.protocol === 'http:' || u.protocol === 'https:' ? u.toString() : '' } catch { return '' }
}

function namedLinks(v: unknown): SetupNamedLink[] {
  return list(v, 30).map(row => {
    const r = obj(row)
    return { name: str(r.name, 120), link: cleanUrl(r.link) || str(r.link, 200), note: str(r.note, 300) }
  }).filter(r => r.name || r.link)
}

/**
 * Whatever arrives (from the browser, from the database, from the AI) becomes
 * a well-formed profile: only known keys, trimmed, capped, empty rows dropped.
 */
export function normalizeProfile(raw: unknown): ClientSetupProfile {
  const p = obj(raw), a = obj(p.agreement), au = obj(p.audience)
  const renewal = (RENEWALS as readonly string[]).includes(a.renewal as string) ? a.renewal as ClientSetupProfile['agreement']['renewal'] : ''
  return {
    legalName: str(p.legalName, 200),
    website: cleanUrl(p.website),
    contacts: list(p.contacts, 20).map(row => {
      const r = obj(row)
      return { name: str(r.name, 120), role: str(r.role, 120), phone: str(r.phone, 40), email: str(r.email, 200), approves: r.approves === true }
    }).filter(c => c.name || c.phone || c.email),
    agreement: {
      signedOn: date(a.signedOn), startDate: date(a.startDate), endDate: date(a.endDate), renewal,
      scope: str(a.scope, 4000), billingNote: str(a.billingNote, 1000),
    },
    fonts: str(p.fonts, 300),
    audience: { age: str(au.age, 80), gender: str(au.gender, 80), places: str(au.places, 300), interests: str(au.interests, 500) },
    competitors: namedLinks(p.competitors),
    benchmarks: namedLinks(p.benchmarks),
    access: str(p.access, 2000),
    notes: str(p.notes, 4000),
  }
}

// ── Colours: a list on screen, one line of text on the Client Card ───────────

const HEX = /#(?:[0-9a-f]{6}|[0-9a-f]{3})\b/gi
const fullHex = (h: string) => (h.length === 4 ? `#${h[1]}${h[1]}${h[2]}${h[2]}${h[3]}${h[3]}` : h).toUpperCase()

/** "Deep red #B91C1C, gold #f5b301" → [{ hex: '#B91C1C', name: 'Deep red' }, …]. */
export function colorsFromText(text: string | null | undefined): SetupColor[] {
  const out: SetupColor[] = []
  const source = text ?? ''
  let last = 0
  for (const m of source.matchAll(HEX)) {
    const name = source.slice(last, m.index).replace(/^[\s,;:/|()&-]+|[\s,;:/|()&-]+$/g, '').replace(/^and(\s+|$)/i, '').slice(0, 40)
    const hex = fullHex(m[0])
    if (!out.some(c => c.hex === hex)) out.push({ hex, name })
    last = (m.index ?? 0) + m[0].length
  }
  return out.slice(0, 12)
}

/** The other way: what goes on the Client Card's "Brand colors" line. */
export function colorsToText(colors: SetupColor[]): string {
  return colors.filter(c => /^#[0-9a-f]{6}$/i.test(c.hex))
    .map(c => (c.name.trim() ? `${c.name.trim()} ${c.hex.toUpperCase()}` : c.hex.toUpperCase())).join(', ')
}

// ── Files and links ──────────────────────────────────────────────────────────

export const ASSET_KINDS = ['logo', 'brand', 'photo', 'reference', 'document', 'agreement'] as const
export type AssetKind = typeof ASSET_KINDS[number]
export const ASSET_KIND_LABEL: Record<AssetKind, string> = {
  logo: 'Logo files', brand: 'Brand guide and fonts', photo: 'Photos and videos',
  reference: 'Past designs', document: 'Documents', agreement: 'Signed agreement',
}
export const ASSET_KIND_HINT: Record<AssetKind, string> = {
  logo: 'The originals: SVG, AI, EPS, PDF, transparent PNG',
  brand: 'Brand book, colour sheet, font files',
  photo: 'Shop, product, team and event pictures',
  reference: 'What they posted or printed before, and what they liked',
  document: 'Menus, price lists, licences, anything else',
  agreement: 'The signed copy',
}

export interface ClientAsset {
  id: string
  kind: AssetKind
  title: string
  source: 'upload' | 'link' | 'meta'
  /** Where it opens: the link itself, or a short-lived address for an upload. */
  openUrl: string | null
  thumbUrl: string | null
  mimeType: string | null
  sizeBytes: number | null
  note: string | null
  createdAt: string
}

/** Largest single upload. Bigger things (video shoots, whole folders) go in as a link. */
export const MAX_ASSET_BYTES = 25 * 1024 * 1024
/** Never stored, whatever it is called: things a browser or a computer would run. */
const BLOCKED_EXT = new Set(['exe', 'msi', 'bat', 'cmd', 'com', 'scr', 'js', 'mjs', 'vbs', 'ps1', 'sh', 'app', 'dmg', 'pkg', 'jar', 'apk', 'html', 'htm', 'php'])

export function fileExt(name: string): string {
  const m = /\.([a-z0-9]{1,8})$/i.exec(name.trim())
  return m ? m[1].toLowerCase() : ''
}

/** Why this file cannot be uploaded, or null when it can. */
export function uploadProblem(file: { name: string; size: number }): string | null {
  const ext = fileExt(file.name)
  if (!ext) return `"${file.name}" has no file type in its name.`
  if (BLOCKED_EXT.has(ext)) return `.${ext} files cannot be stored here.`
  if (file.size <= 0) return `"${file.name}" is empty.`
  if (file.size > MAX_ASSET_BYTES) return `"${file.name}" is larger than 25 MB. Put it in Drive and add the link instead.`
  return null
}

/** A safe name for storage: the original, without anything a path could misread. */
export function storageName(name: string): string {
  const ext = fileExt(name)
  const base = name.trim().replace(/\.[a-z0-9]{1,8}$/i, '').replace(/[^\w.\- ]+/g, '_').replace(/\s+/g, ' ').slice(0, 80) || 'file'
  return ext ? `${base}.${ext}` : base
}

export interface LinkInfo { url: string; provider: string; isFolder: boolean; title: string }

/**
 * What a pasted address is: whose it is, whether it is a folder, and a title
 * to show until someone types a better one. null when it is not an address.
 */
export function describeLink(input: string): LinkInfo | null {
  const url = cleanUrl(input, 1000)
  if (!url) return null
  const u = new URL(url)
  const host = u.hostname.replace(/^www\./, '')
  const path = u.pathname
  let provider = host, isFolder = false
  if (host === 'drive.google.com' || host === 'docs.google.com') {
    provider = 'Google Drive'
    isFolder = /\/folders\//.test(path)
    if (host === 'docs.google.com') provider = /\/spreadsheets\//.test(path) ? 'Google Sheets' : /\/presentation\//.test(path) ? 'Google Slides' : 'Google Docs'
  } else if (host.endsWith('dropbox.com')) { provider = 'Dropbox'; isFolder = /\/(sh|scl\/fo)\//.test(path) }
  else if (host.endsWith('figma.com')) provider = 'Figma'
  else if (host.endsWith('canva.com')) provider = 'Canva'
  else if (host.endsWith('instagram.com')) provider = 'Instagram'
  else if (host.endsWith('facebook.com') || host === 'fb.com') provider = 'Facebook'
  else if (host.endsWith('youtube.com') || host === 'youtu.be') provider = 'YouTube'
  else if (host.endsWith('wetransfer.com') || host === 'we.tl') provider = 'WeTransfer'
  else if (host.endsWith('onedrive.live.com') || host.endsWith('sharepoint.com') || host === '1drv.ms') { provider = 'OneDrive'; isFolder = /folder/i.test(url) }
  const last = decodeURIComponent(path.split('/').filter(Boolean).pop() ?? '')
  const named = /\.[a-z0-9]{2,5}$/i.test(last) ? last : ''
  return { url, provider, isFolder, title: named || `${provider} ${isFolder ? 'folder' : 'link'}` }
}

// ── How far along the setup is ───────────────────────────────────────────────

export interface SetupSnapshot {
  client: { name?: string | null; contact_name?: string | null; phone?: string | null; email?: string | null; address?: string | null; drive_folder_link?: string | null }
  card: Record<string, string> | null
  profile: ClientSetupProfile
  assets: Pick<ClientAsset, 'kind'>[]
}
export interface SetupStep { key: string; label: string; done: number; total: number }

const has = (v: unknown) => typeof v === 'string' && v.trim().length > 0

/** Each section's count of the things that matter most, for the checklist and the bar. */
export function setupProgress(s: SetupSnapshot): { steps: SetupStep[]; percent: number } {
  const card = s.card ?? {}
  const kinds = new Set(s.assets.map(a => a.kind))
  const count = (flags: boolean[]) => ({ done: flags.filter(Boolean).length, total: flags.length })
  const steps: SetupStep[] = [
    { key: 'business', label: 'Business', ...count([has(s.client.name), has(s.client.phone) || has(s.client.email), has(s.client.address), has(s.profile.website) || has(card.links)]) },
    { key: 'agreement', label: 'Agreement', ...count([has(s.profile.agreement.startDate), has(s.profile.agreement.scope), kinds.has('agreement')]) },
    { key: 'people', label: 'People', ...count([s.profile.contacts.length > 0 || has(s.client.contact_name), s.profile.contacts.some(c => c.approves)]) },
    { key: 'brand', label: 'Brand', ...count([has(card.logo) || kinds.has('logo'), has(card.colors), has(card.look)]) },
    { key: 'files', label: 'Files and links', ...count([has(s.client.drive_folder_link), kinds.has('logo') || kinds.has('brand') || kinds.has('photo') || kinds.has('document')]) },
    { key: 'work', label: 'Past work', ...count([kinds.has('reference') || has(card.history)]) },
    { key: 'market', label: 'Market', ...count([has(card.business), has(card.audience), s.profile.competitors.length > 0 || has(card.competitors)]) },
  ]
  const done = steps.reduce((n, x) => n + x.done, 0), total = steps.reduce((n, x) => n + x.total, 0)
  return { steps, percent: total ? Math.round((done / total) * 100) : 0 }
}

// ── What the AI is asked for, and what is kept of its answer ─────────────────

export interface SetupSuggestion {
  client: Partial<Record<'name' | 'contact_name' | 'phone' | 'email' | 'address' | 'country' | 'gstin', string>>
  card: Partial<Record<'business' | 'offer' | 'audience' | 'look' | 'colors' | 'competitors' | 'links' | 'history' | 'location', string>>
  profile: Partial<Pick<ClientSetupProfile, 'legalName' | 'website' | 'contacts' | 'competitors'>> & { agreement?: Partial<ClientSetupProfile['agreement']> }
}

export const SETUP_AI_SYSTEM = `You read text about a business that has just become a client of a marketing agency (an agreement, a chat message, an email, a website's text, a visiting card) and pull out the details.
Reply with ONE JSON object and nothing else. Use only what the text states. Leave out anything it does not say; never guess, never invent.
Keys (all optional):
"name" trading name, "legal_name" registered name, "contact_name" main contact person, "phone", "email", "address" full postal address on one line, "country", "gstin", "website",
"business" what they sell or do in one line, "offer" what makes them worth choosing, "audience" who buys from them, "look" how their brand looks or should look,
"colors" array of {"hex": "#RRGGBB", "name": "..."} only when hex codes are given,
"links" array of their own page addresses (website, Instagram, Facebook, maps),
"contacts" array of {"name","role","phone","email"} for each person named,
"competitors" array of {"name","link"},
"agreement" {"start_date": "YYYY-MM-DD", "end_date": "YYYY-MM-DD", "scope": "what the agency will deliver, as written", "billing_note": "price and payment terms, as written"},
"past_work" a sentence on designs or posts they already have.`

/** The AI's JSON, cut down to what the form has a place for. Never trusted beyond that. */
export function suggestionFromAi(raw: unknown): SetupSuggestion {
  const r = obj(raw), a = obj(r.agreement)
  const client: SetupSuggestion['client'] = {}, card: SetupSuggestion['card'] = {}
  const put = <T extends Record<string, string | undefined>>(target: T, key: keyof T, value: string) => { if (value) target[key] = value as T[keyof T] }
  put(client, 'name', str(r.name, 200)); put(client, 'contact_name', str(r.contact_name, 120)); put(client, 'phone', str(r.phone, 40))
  put(client, 'email', str(r.email, 200)); put(client, 'address', str(r.address, 500)); put(client, 'country', str(r.country, 80)); put(client, 'gstin', str(r.gstin, 20).toUpperCase())
  put(card, 'business', str(r.business, 300)); put(card, 'offer', str(r.offer, 600)); put(card, 'audience', str(r.audience, 400)); put(card, 'look', str(r.look, 400))
  put(card, 'history', str(r.past_work, 600)); put(card, 'location', str(r.address, 200))
  const colors = list(r.colors, 12).map(c => ({ hex: str(obj(c).hex, 9), name: str(obj(c).name, 40) })).filter(c => /^#[0-9a-f]{6}$/i.test(c.hex))
  put(card, 'colors', colorsToText(colors))
  const links = list(r.links, 10).map(l => cleanUrl(l)).filter(Boolean)
  put(card, 'links', links.join(', '))
  const competitors = namedLinks(r.competitors)
  put(card, 'competitors', competitors.map(c => c.name).filter(Boolean).join(', '))
  const base = normalizeProfile({
    legalName: r.legal_name, website: r.website, contacts: r.contacts, competitors: r.competitors,
    agreement: { startDate: a.start_date, endDate: a.end_date, scope: a.scope, billingNote: a.billing_note },
  })
  const profile: SetupSuggestion['profile'] = {}
  if (base.legalName) profile.legalName = base.legalName
  if (base.website) profile.website = base.website
  if (base.contacts.length) profile.contacts = base.contacts
  if (base.competitors.length) profile.competitors = base.competitors
  const agreement: Partial<ClientSetupProfile['agreement']> = {}
  if (base.agreement.startDate) agreement.startDate = base.agreement.startDate
  if (base.agreement.endDate) agreement.endDate = base.agreement.endDate
  if (base.agreement.scope) agreement.scope = base.agreement.scope
  if (base.agreement.billingNote) agreement.billingNote = base.agreement.billingNote
  if (Object.keys(agreement).length) profile.agreement = agreement
  return { client, card, profile }
}

/** How many separate things a suggestion holds, for "Found 7 details". */
export function suggestionCount(s: SetupSuggestion): number {
  return Object.keys(s.client).length + Object.keys(s.card).length
    + Object.keys(s.profile).filter(k => k !== 'agreement').length + Object.keys(s.profile.agreement ?? {}).length
}
