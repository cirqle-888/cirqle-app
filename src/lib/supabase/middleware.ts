import { createServerClient } from '@supabase/ssr'
import { NATIVE_API_PREFIX, nativeBearer } from './native-bearer'
import { countingFetch } from './request-counter'
import { NextResponse, type NextRequest } from 'next/server'
import { safeNextPath } from '@/lib/safe-next-path'
import { PREVIEW_FILE_PATH_RE } from '@/lib/design-previews/rules'
import { UNIT_TEAM_HOME, unitTeamMayOpen } from '@/lib/units/access'

/**
 * Map of pathname prefix -> required permission key.
 * If a non-admin user visits a path with a required perm they lack, redirect to /dashboard.
 */
/**
 * A route's permission, or SEVERAL when more than one grant legitimately opens
 * it. Contributions is the case that forced this: view_own, view_unit and
 * view_all are three rungs of the same ladder, and Task Manager and Auditor
 * hold view_all WITHOUT view_own — a single-key rule would have bounced the
 * very people who can see everyone's contributions.
 */
/** A key, any one of several keys, or null for every signed-in employee. */
const ROUTE_PERMS: Array<[RegExp, string | string[] | null]> = [
  [/^\/dashboard\/prompt-studio/, 'prompt_studio.view'],
  [/^\/dashboard\/activity/,                'timeline.view_all'],
  [/^\/dashboard\/leads/,                   'leads.view'],
  [/^\/dashboard\/field-marketing/,         'field.view'],
  [/^\/dashboard\/agency/,                  'reports.view'],
  // More specific first: the planner has its own permission.
  [/^\/dashboard\/social\/feed/,           'social.plan_feed'],
  [/^\/dashboard\/social(?!-calendar)/,     'social.view_insights'],
  [/^\/dashboard\/portfolio/,              'portfolio.view'],
  // Platform connections (Meta OAuth, ad-account/campaign mapping). Moved out
  // of /dashboard/advertising/integrations — same permission as before.
  [/^\/dashboard\/connections/,             'advertising.manage_providers'],
  [/^\/dashboard\/assets/,                  'assets.assign'],
  [/^\/dashboard\/cirqle-accounts/,         'assets.view_cirqle'],
  [/^\/dashboard\/chat/,                    'chat.access'],
  [/^\/dashboard\/recruitment/,             'recruitment.view'],
  // The staff directory only. A single profile (/dashboard/employees/<id>) is
  // not gated here: everyone may open their own, and the page decides the rest.
  [/^\/dashboard\/employees\/?$/,          ['employees.view', 'employees.view_full', 'employees.edit', 'employees.create', 'employees.archive', 'employees.review_change_requests', 'employees.manage_agreements', 'payroll.view']],
  // More specific first — this list is first-match-wins, like the settings
  // entries below. Both of these screens exist to show money: Accounts is the
  // balance-and-ledger view and Reconciliation matches amounts against the
  // bank. Gating them on `cashbook.view` alone let anyone who could browse
  // entries — with the amount column deliberately stripped — read every balance
  // by typing the URL.
  //
  // Accounts is on `cashbook.view_totals`, not `cashbook.view_amounts`: a
  // balance is an aggregate across entries, the same distinction the summary
  // cards on the main page draw. Reconciliation stays on `view_amounts` — its
  // own page requires admin regardless, so the finer split does not matter.
  [/^\/dashboard\/cashbook\/accounts/,       'cashbook.view_totals'],
  [/^\/dashboard\/cashbook\/reconciliation/, 'cashbook.view_amounts'],
  // Card statements are the company's own spending line by line, so they get
  // their own key rather than riding on cashbook.view — see keys.ts.
  [/^\/dashboard\/cashbook\/cards/,          'card_reconciliation.view'],
  // A bank statement is every rupee that moved, with the running balance
  // beside it — the same reasoning as cards, and the same need for its own
  // key rather than riding on cashbook.view.
  [/^\/dashboard\/cashbook\/bank/,           'bank_reconciliation.view'],
  [/^\/dashboard\/cashbook/,                'cashbook.view'],
  // Three rungs of one ladder — any of them opens the page. The page itself
  // then strips the rows to what that rung actually allows.
  [/^\/dashboard\/contributions/,           ['contributions.view_own', 'contributions.view_unit', 'contributions.view_all']],
  [/^\/dashboard\/partners/,                'finance.partner.view'],
  [/^\/dashboard\/payroll/,                 'payroll.view'],
  // Admin only in this release; every page and action re-checks isAdmin too.
  [/^\/dashboard\/finance\/profit-sharing/, 'profit_sharing.view'],
  [/^\/dashboard\/performance/,             'performance.manage'],
  [/^\/dashboard\/packages/,                'packages.view'],
  [/^\/dashboard\/invoices/,                'billing.view_invoices'],
  // Statement of Account reads the same invoices; gated here too so it matches
  // every other finance route rather than relying on its page check alone.
  [/^\/dashboard\/statements/,              'billing.view_invoices'],
  [/^\/dashboard\/quotations/,              'billing.view_quotations'],
  [/^\/dashboard\/settings\/designations/,  'settings.manage_designations'],
  [/^\/dashboard\/settings\/change-requests/, 'employees.review_change_requests'],
  // Lives under /settings but is open to EVERY signed-in employee: managers
  // run the shared workspaces there, everyone else designs their own personal
  // ones (settings/workspaces/page.tsx; listWorkspaces scopes each person's
  // list and the actions enforce ownership). It used to require
  // workspaces.manage, which bounced every non-manager who chose "My
  // workspaces" in the sidebar's workspace menu. It still has to sit above
  // the general settings rule, which would otherwise catch it first.
  [/^\/dashboard\/settings\/workspaces/,   null],
  [/^\/dashboard\/settings/,                'settings.access'],
  [/^\/dashboard\/import/,                  'tasks.create'],
  // Note: /dashboard (root) is intentionally NOT gated here.
  // The page itself renders EmployeeDashboard (counts-only) for non-admins
  // and the full analytics dashboard for admins. Gating at the middleware
  // would force-bounce employees to /dashboard/tasks, breaking the redirect
  // from blocked routes like /dashboard/reports.
]

/**
 * Short-lived profile cache stored as an HttpOnly cookie.
 *
 * Why: middleware previously ran 2 DB round-trips on EVERY non-static request
 * (employees + designation_permissions). For an employee clicking around the
 * app, that's ~60-180 ms of pure DB latency per navigation that never changes
 * within a session.
 *
 * The cache:
 *  - Stores `{ authId, isAdmin, isArchived, designationId, allowedPerms[], exp }`
 *  - Signed via HMAC-SHA256 with SUPABASE_SERVICE_ROLE_KEY as the secret
 *  - HttpOnly, SameSite=Lax, Secure in prod; user can't read or tamper
 *  - TTL: 60 seconds (long enough to amortize hot-path navigations, short
 *    enough that role/permission changes propagate quickly)
 *  - Bound to the auth.getUser() result; if user changes, cookie is invalidated
 */
const PROFILE_COOKIE = 'cirqle.mw.profile'
const PROFILE_TTL_SEC = 60

interface ProfileCachePayload {
  authId: string
  isAdmin: boolean
  isArchived: boolean
  designationId: string | null
  /** Permission keys granted to this designation (empty for admins — they have all). */
  allowedPerms: string[]
  /**
   * A non-admin member of a business unit (lib/units): may open only the
   * unit-team pages (lib/units/access). Missing on cookies signed before this
   * field existed, which read as false for at most PROFILE_TTL_SEC.
   */
  /** On a unit's team: only the unit-team pages; 'staff' = the shorter staff list. */
  unitRoutesOnly?: boolean | 'staff'
  /** Unix seconds expiry. */
  exp: number
}

/** Lazy-loaded HMAC key. Edge runtime supports crypto.subtle natively. */
let cachedKey: CryptoKey | null = null
async function getHmacKey(): Promise<CryptoKey | null> {
  if (cachedKey) return cachedKey
  const secret = process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!secret) return null
  const enc = new TextEncoder()
  cachedKey = await crypto.subtle.importKey(
    'raw',
    enc.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign', 'verify'],
  )
  return cachedKey
}

function b64url(bytes: Uint8Array): string {
  let s = ''
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i])
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}
function b64urlDecode(s: string): ArrayBuffer {
  s = s.replace(/-/g, '+').replace(/_/g, '/')
  while (s.length % 4) s += '='
  const bin = atob(s)
  // Allocate a dedicated ArrayBuffer (not SharedArrayBuffer) so the result is
  // directly usable by Web Crypto without TypeScript type-widening complaints.
  const buf = new ArrayBuffer(bin.length)
  const view = new Uint8Array(buf)
  for (let i = 0; i < bin.length; i++) view[i] = bin.charCodeAt(i)
  return buf
}

async function signProfile(payload: ProfileCachePayload): Promise<string | null> {
  const key = await getHmacKey()
  if (!key) return null
  const enc = new TextEncoder()
  const body = b64url(enc.encode(JSON.stringify(payload)))
  const bodyBytes = enc.encode(body)
  const sig = await crypto.subtle.sign('HMAC', key, bodyBytes.buffer.slice(bodyBytes.byteOffset, bodyBytes.byteOffset + bodyBytes.byteLength))
  return `${body}.${b64url(new Uint8Array(sig))}`
}

async function verifyProfile(cookie: string | undefined, authId: string): Promise<ProfileCachePayload | null> {
  if (!cookie) return null
  const [body, sig] = cookie.split('.')
  if (!body || !sig) return null
  const key = await getHmacKey()
  if (!key) return null
  try {
    const enc = new TextEncoder()
    const bodyBytes = enc.encode(body)
    const ok = await crypto.subtle.verify(
      'HMAC',
      key,
      b64urlDecode(sig),
      bodyBytes.buffer.slice(bodyBytes.byteOffset, bodyBytes.byteOffset + bodyBytes.byteLength),
    )
    if (!ok) return null
    const json = new TextDecoder().decode(b64urlDecode(body))
    const payload = JSON.parse(json) as ProfileCachePayload
    if (payload.authId !== authId) return null
    if (payload.exp < Math.floor(Date.now() / 1000)) return null
    return payload
  } catch {
    return null
  }
}

/**
 * The same profile, held in this server instance's memory.
 *
 * Exists for Server Actions, which may not be handed a cookie (see
 * `isServerAction` in updateSession). Same payload, same 60 s expiry and the
 * same binding to the auth id as the cookie, so it can never outlive or widen
 * what the cookie would have allowed. Per instance, so a cold one simply
 * reads the database once.
 */
const PROFILE_MEMO = new Map<string, ProfileCachePayload>()

export function recallProfile(authId: string, nowSec = Math.floor(Date.now() / 1000)): ProfileCachePayload | null {
  const hit = PROFILE_MEMO.get(authId)
  if (!hit) return null
  if (hit.exp < nowSec || hit.authId !== authId) {
    PROFILE_MEMO.delete(authId)
    return null
  }
  return hit
}

export function rememberProfile(profile: ProfileCachePayload, nowSec = Math.floor(Date.now() / 1000)): void {
  // Bounded: one entry per signed-in person, swept when it grows past any
  // plausible head-count so a long-lived instance cannot leak.
  if (PROFILE_MEMO.size >= 500) {
    for (const [k, v] of PROFILE_MEMO) if (v.exp < nowSec) PROFILE_MEMO.delete(k)
    if (PROFILE_MEMO.size >= 500) PROFILE_MEMO.clear()
  }
  PROFILE_MEMO.set(profile.authId, profile)
}

// ── Rate Limiter ─────────────────────────────────────────────────────────────
// The WhatsApp gateway (OpenWA on the MacBook) sends every message from one
// address, and after a restart it replays its whole backlog at once: hundreds
// in a minute. The 60-a-minute budget answered most of them with 429 and those
// messages were never captured (21 and 28 Dec 2026). Each call is checked
// against OPENWA_WEBHOOK_SECRET in the route, so the budget adds nothing there.
export function isSignedWebhookBurst(pathname: string): boolean {
  return pathname === '/api/webhooks/openwa'
}

const rateLimitMap = new Map<string, { count: number; resetAt: number }>()
const RATE_LIMIT = 60 // requests
const RATE_LIMIT_WINDOW = 60 * 1000 // 1 minute

function checkRateLimit(request: NextRequest): boolean {
  // NextRequest.ip was removed in Next 15+ — on Vercel the client address
  // arrives as the FIRST entry of x-forwarded-for (later entries are proxies),
  // with x-real-ip as a fallback. Taking the whole header would let a caller
  // append values and get a fresh bucket per request.
  const forwarded = request.headers.get('x-forwarded-for')
  const ip = forwarded?.split(',')[0]?.trim()
    || request.headers.get('x-real-ip')?.trim()
    || 'unknown'
  if (ip === 'unknown') return true

  const now = Date.now()
  const record = rateLimitMap.get(ip)

  // Lazy cleanup to prevent memory leaks in long-lived isolates
  if (rateLimitMap.size > 10000) {
    for (const [k, v] of rateLimitMap.entries()) {
      if (v.resetAt < now) rateLimitMap.delete(k)
    }
  }

  if (!record || record.resetAt < now) {
    rateLimitMap.set(ip, { count: 1, resetAt: now + RATE_LIMIT_WINDOW })
    return true
  }

  if (record.count >= RATE_LIMIT) {
    return false
  }

  record.count++
  return true
}

export async function updateSession(request: NextRequest) {
  // The real path, on EVERY request, for the dashboard layout's unit-team
  // check. (`x-pathname` below is only set when the session cookie is
  // refreshed, so the layout's older guard usually sees '/dashboard'; a unit
  // check reading it would bounce a unit member on every page.)
  request.headers.set('x-request-path', request.nextUrl.pathname)
  let supabaseResponse = NextResponse.next({ request })

  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      // Dev-only request tally (off unless SUPABASE_REQUEST_COUNT=1, never in production).
      global: { fetch: countingFetch() },
      cookies: {
        getAll() { return request.cookies.getAll() },
        setAll(cookiesToSet: { name: string, value: string, options: any }[]) {
          cookiesToSet.forEach(({ name, value }) => request.cookies.set(name, value))
          request.headers.set('x-pathname', request.nextUrl.pathname)
          supabaseResponse = NextResponse.next({ request })
          cookiesToSet.forEach(({ name, value, options }) =>
            supabaseResponse.cookies.set(name, value, options)
          )
        },
      },
    }
  )

  // WHO IS THIS, without a network hop.
  //
  // `getUser()` asks the Supabase Auth server on every single request — every
  // page, every RSC navigation, every server action, every prefetch. Measured
  // at 270–1,200 ms per request in proxy.ts, which was the single largest
  // fixed cost of every click in the app.
  //
  // `getClaims()` verifies the session JWT's signature locally instead. The
  // project signs with an asymmetric ES256 key (see its JWKS at
  // /auth/v1/.well-known/jwks.json), so the public key is fetched once per
  // isolate and every verification after that is a few microseconds of
  // WebCrypto. An expired token is still refreshed through the cookie
  // handlers above exactly as before; a forged or tampered token fails
  // signature verification and is treated as signed out.
  //
  // The trade: a user banned or deleted mid-session stays recognised until
  // their access token expires (one hour by default) rather than instantly.
  // That is the documented trade-off Supabase recommends taking in
  // middleware, and the 60 s profile cookie below already accepted a smaller
  // version of it.
  const pathname = request.nextUrl.pathname
  // The phone app has no cookies: it sends its token in a header (./native-bearer).
  const phoneToken = nativeBearer(request.headers, pathname)
  const { data: claimsData } = phoneToken
    // Asked about a token by name, the library throws once it has expired. Expired is signed out.
    ? await supabase.auth.getClaims(phoneToken).catch(() => ({ data: null }))
    : await supabase.auth.getClaims()
  const user = claimsData?.claims?.sub ? { id: claimsData.claims.sub } : null

  const isAuthPage = pathname.startsWith('/login')
                  || pathname.startsWith('/forgot-password')
                  || pathname.startsWith('/reset-password')
                  || pathname.startsWith('/register')
  const isPublic   = pathname === '/'
                  || pathname.startsWith('/portal')
                  || pathname.startsWith('/intake')   // client/agency request portal — tokenized, no login
                  || pathname.startsWith('/reports/shared/') // scoped, expiring report token checked by route
                  || pathname.startsWith('/i/')        // public hosted invoice — tokenized, no login
                  || pathname.startsWith('/feed/')     // client feed approval — tokenized, no login
                  || pathname.startsWith('/preview/')  // client design preview — the viewer, its feedback action and
                                                         // the design's files. The token in the URL is the credential,
                                                         // checked (hashed) by the page, the action and the file route.
                  || pathname.startsWith('/start/')    // client hub — single link to all that client's intake apps
                  || pathname.startsWith('/careers')   // public job application form — no login
                  || pathname === '/privacy'           // privacy policy and account deletion: Google Play links
                  || pathname === '/delete-account'    // to both from the store listing; its reviewers have no account
                  || pathname === '/terms'             // terms of use: Play asks a trader account for this link too
                  || pathname === '/download'          // where to get the Mac and Android apps — a new team
                                                         // member has no session on the machine they install onto
                  || pathname.startsWith('/api/shop/')   // The Memoura website's public price list (gifts that are on, banner,
                                                         // sizes, delivery charges). Read-only, nothing personal; the static
                                                         // site has no session, and a redirect to /login would fail its CORS.
                  || pathname.startsWith('/api/health') // Uptime monitoring — must answer without a session, or the
                                                         // monitor only ever sees the 307 to /login and reports "up"
                                                         // while the database is unreachable. Returns booleans only.
                  || pathname.startsWith('/api/shortcut') // iOS Shortcuts API — its own bearer-token auth
                  || pathname === '/api/chat/push-fetch' // Android app's background service, app closed: no session. The
                                                         // short-lived signed link in the push (lib/push/fetch-link) is the
                                                         // credential, checked in the route; one person, one chat.
                  || pathname.startsWith('/api/ad-library') // Cirqle Ad Saver Chrome extension — its own per-person connect key (hashed), checked in the route
                  || pathname.startsWith('/api/mcp')      // MCP server — its own MCP_API_TOKEN bearer auth, fail-closed in the route (no Supabase session).
                  || pathname.startsWith('/api/oauth/')   // MCP OAuth: client registration and the token endpoint. Called by AI apps'
                                                         // servers with no session; the codes they redeem were approved on
                                                         // /oauth/authorize, which is NOT public (a signed-in admin approves).
                  || pathname.startsWith('/.well-known/oauth-') // OAuth discovery documents for the MCP endpoint: public metadata only.
                  || pathname.startsWith('/api/calendar/') // Subscribed posting calendars — the token in the URL IS the
                                                         // auth (the route fails closed on an unknown one). A calendar
                                                         // client sends no cookie and no header: iOS Calendar follows
                                                         // the 307, gets /login's HTML, and silently shows an empty
                                                         // calendar — the exact failure the whole feature exists to
                                                         // prevent, and the same bug class as /api/cron/ below.
                  || pathname.startsWith('/api/cron/')  // Vercel Cron — its own CRON_SECRET bearer-token auth, no Supabase session.
                                                         // Pre-existing bug fixed here: this prefix was missing, so every cron
                                                         // request (including the original cleanup-product-images) was getting
                                                         // 307-redirected to /login before reaching the route's own auth check —
                                                         // i.e. silently never executing in production.
                  || pathname.startsWith('/api/webhooks/') // Provider webhooks (Meta leadgen etc.) — authenticated by
                                                         // X-Hub-Signature-256 HMAC (app secret) inside the route itself.
                                                         // Meta's servers carry no session cookie; without this exemption
                                                         // every delivery would be 307-redirected to /login and dropped.
                  || pathname.startsWith('/api/figma/')
                  || pathname.startsWith('/api/logo')
                  || pathname.startsWith('/api/favicon')
                  || pathname.startsWith('/api/invoice-logo') // Cirqle Studio Figma plugin — its own offer_sheet_secret bearer auth
                                                         // (fail-closed in the routes). Same bug class as /api/cron/ above: the
                                                         // plugin's iframe carries no session cookies, so without this exemption
                                                         // its CORS preflight was 307-redirected to /login — and browsers reject
                                                         // any redirected preflight ("Redirect is not allowed for a preflight
                                                         // request"), making the API unreachable from Figma despite valid auth.

  // A design preview's own files (/preview/<token>/site/…) are not counted.
  // One page view asks for every script, stylesheet and font of the design at
  // once, and everyone in a client's office shares an address: the 60-a-minute
  // budget would answer part of a design with 429 and leave it half drawn.
  // (Its images never reach this code at all: the proxy matcher skips them.)
  // The viewer page and its feedback action at /preview/<token> stay counted.
  const isPreviewFile = PREVIEW_FILE_PATH_RE.test(pathname)

  if ((isPublic || isAuthPage) && !isPreviewFile && !isSignedWebhookBurst(pathname)) {
    if (!checkRateLimit(request)) {
      return new NextResponse('Too Many Requests', { status: 429 })
    }
  }

  if (!user && !isAuthPage && !isPublic) {
    // The phone app cannot use a login page: a plain "signed out" makes it renew and ask again.
    if (pathname.startsWith(NATIVE_API_PREFIX)) {
      return NextResponse.json({ ok: false, error: 'Signed out.' }, { status: 401, headers: { 'Cache-Control': 'private, no-store' } })
    }
    // Server Action POSTs cannot follow an HTML redirect. `fetch` auto-follows
    // the 307, receives /login's text/html, and Next's server-action-reducer
    // throws the opaque "An unexpected response was received from the server."
    // — which is what surfaces as an unhandled rejection on the dashboard.
    // Answer them with an honest status instead. Auth is NOT relaxed here: the
    // request is still refused, it just fails legibly. Public/tokenized action
    // surfaces (intake, careers, portal) are already excluded by isPublic above.
    if (request.method === 'POST' && request.headers.has('next-action')) {
      return new NextResponse('Unauthorized', { status: 401 })
    }
    const url = request.nextUrl.clone()
    url.pathname = '/login'
    url.search = ''
    // Remember the page. A reload that lands here with no usable session (an
    // expired token, a refresh that lost a race) used to come back from /login
    // on the dashboard, whatever page it started on. Only a plain page load
    // is worth returning to.
    const back = request.method === 'GET' ? safeNextPath(pathname + request.nextUrl.search) : null
    if (back) url.searchParams.set('next', back)
    return NextResponse.redirect(url)
  }

  // Signed-in users hitting login are bounced back to the page they came from,
  // else the dashboard (forgot/reset/register stay accessible)
  if (user && pathname.startsWith('/login')) {
    const back = safeNextPath(request.nextUrl.searchParams.get('next'))
    if (back) return NextResponse.redirect(new URL(back, request.url))
    const url = request.nextUrl.clone()
    url.pathname = '/dashboard'
    return NextResponse.redirect(url)
  }

  // Permission gating for dashboard subroutes.
  // Missing profiles are rejected. Missing designations get no permissions;
  // they may still open the dashboard while an admin assigns their access.
  if (user && pathname.startsWith('/dashboard')) {
    // A Server Action POST must never be answered with a cookie from here.
    //
    // Next copies every cookie this proxy sets into the action's own cookie
    // jar, and it cannot tell that apart from the action itself calling
    // `cookies().set()` — so it marks the path revalidated, RE-RENDERS THE
    // WHOLE PAGE into the action's response, and tells the browser to drop its
    // entire router cache (request-store.js `mergeMiddlewareCookies` →
    // request-cookies.js `pathWasRevalidated`).
    //
    // The profile cookie lives 60 s and the presence heartbeat fires every
    // 60 s, so the cookie was always expired when the heartbeat arrived:
    // every open tab re-ran every query on its page once a minute and
    // downloaded the result again — measured 15 Nov 2026 on the dashboard,
    // 720 KB and 5.2 s per minute per tab, 2.7 MB on Contributions — and the
    // 30 s / 5 min client cache in next.config.ts was wiped each time. The
    // same happened to the first thing a person clicked after a minute's
    // pause.
    //
    // So an action reads the profile from the cookie, then from this
    // instance's memory, then from the database — and never writes the
    // cookie. The next ordinary page request renews it as before. Only
    // actions consult the memory: every other request keeps exactly the
    // cookie-or-database behaviour it had.
    const isServerAction = request.method === 'POST' && request.headers.has('next-action')

    // Fast path: profile already cached this session?
    const cached = await verifyProfile(
      request.cookies.get(PROFILE_COOKIE)?.value,
      user.id,
    ) ?? (isServerAction ? recallProfile(user.id) : null)
    let profile: ProfileCachePayload | null = cached

    if (!profile) {
      // Slow path: fetch employee + designation + permissions
      let emp: any = null
      let queryFailed = false

      try {
        const { data, error } = await supabase
          .from('employees')
          .select('id, is_archived, designation:designation_id(id, name, is_admin)')
          .eq('auth_id', user.id)
          .maybeSingle()
        if (error) queryFailed = true
        else emp = data
      } catch {
        queryFailed = true
      }

      if (queryFailed || !emp) {
        const url = request.nextUrl.clone()
        url.pathname = '/login'
        url.searchParams.set('error', 'profile')
        return NextResponse.redirect(url)
      }
      const designation = Array.isArray(emp.designation) ? emp.designation[0] : emp.designation
      const isAdmin = designation?.is_admin === true

      // The unit-team question (see below, where it is answered) needs only
      // the caller's session — nothing from the permission read. So it is
      // ASKED here and awaited there, and the two travel together: this path
      // was three reads in a row and is now two.
      //
      // Asked only once the employee read has said "not an Admin", exactly as
      // before — an Admin is never asked. Nothing about the answer changes:
      // it is read at the same statement as it always was, by the same
      // branches. A request that somehow REJECTS (supabase-js normally answers
      // with `error` instead) is rethrown by that `await`, where it would have
      // thrown before; the empty handler below only keeps the runtime from
      // reporting it as unhandled in the meantime, it swallows nothing.
      const levelRead = isAdmin ? null : (async () => supabase.rpc('my_unit_route_level'))()
      levelRead?.catch(() => {})

      // Pre-fetch allowed permission keys (single query — replaces the per-route
      // lookup that previously fired on every navigation to a gated page).
      // Admins always pass; we skip the query entirely for them.
      let allowedPerms: string[] = []
      if (designation?.id && !isAdmin) {
        try {
          const { data: dp } = await supabase
            .from('designation_permissions')
            .select('permission:permission_id(key)')
            .eq('designation_id', designation.id)
            .eq('allowed', true)
          allowedPerms = (dp ?? [])
            .map((r: any) => {
              const perm = Array.isArray(r.permission) ? r.permission[0] : r.permission
              return perm?.key
            })
            .filter(Boolean)
        } catch {
          // Permissions table missing — admin-by-flag still works
        }
      }

      // Is this person on a unit's team (Social Media, Cirqle Flyers,
      // Memoura…)? Then they may open only their unit's pages. Asked with
      // their own session through a function that answers for the caller
      // alone. Before the migration the function does not exist: nobody is a
      // unit member yet. Any other failure fails CLOSED, like the profile read
      // above — a unit member must never be let loose by a hiccup.
      // Unit STAFF (own work only) get a shorter list; my_unit_route_level()
      // says which. Before its migration it does not exist and the older
      // yes/no lock answers instead (nobody can be staff before it anyway).
      let unitRoutesOnly: boolean | 'staff' = false
      // `levelRead` is set exactly when the viewer is not an Admin (above).
      if (levelRead) {
        const isMissing = (e: { code?: string; message?: string }) =>
          e.code === 'PGRST202' || e.code === '42883' || /could not find the function|does not exist/i.test(e.message ?? '')
        const failClosed = () => {
          const url = request.nextUrl.clone()
          url.pathname = '/login'
          url.searchParams.set('error', 'profile')
          return NextResponse.redirect(url)
        }
        const { data: level, error: levelErr } = await levelRead
        if (!levelErr) {
          unitRoutesOnly = level === 'staff' ? 'staff' : level === 'team' || level === true
        } else if (!isMissing(levelErr)) {
          return failClosed()
        } else {
          const { data: locked, error: lockErr } = await supabase.rpc('my_unit_route_lock')
          if (lockErr) {
            if (!isMissing(lockErr)) return failClosed()
          } else {
            unitRoutesOnly = locked === true
          }
        }
      }

      profile = {
        authId: user.id,
        isAdmin,
        isArchived: emp.is_archived === true,
        designationId: designation?.id ?? null,
        allowedPerms,
        unitRoutesOnly,
        exp: Math.floor(Date.now() / 1000) + PROFILE_TTL_SEC,
      }

      rememberProfile(profile)

      // Persist cache on the outgoing response. The signed cookie lets the
      // next request skip both DB queries entirely. Not on a Server Action —
      // see `isServerAction` above.
      const signed = isServerAction ? null : await signProfile(profile)
      if (signed) {
        supabaseResponse.cookies.set(PROFILE_COOKIE, signed, {
          httpOnly: true,
          sameSite: 'lax',
          secure: process.env.NODE_ENV === 'production',
          path: '/',
          maxAge: PROFILE_TTL_SEC,
        })
      }
    }

    // Archived employees: sign out + redirect
    if (profile.isArchived) {
      await supabase.auth.signOut()
      const url = request.nextUrl.clone()
      url.pathname = '/login'
      url.searchParams.set('archived', '1')
      // Clear the profile cookie too so the next login starts clean
      supabaseResponse.cookies.delete(PROFILE_COOKIE)
      return NextResponse.redirect(url)
    }

    // Admin designation → no gating
    if (profile.isAdmin) return supabaseResponse

    // A unit team member opens only the unit-team pages — an allow-list, so a
    // page added later is closed to them until it is made safe for units.
    if (profile.unitRoutesOnly && !unitTeamMayOpen(pathname, profile.unitRoutesOnly)) {
      const url = request.nextUrl.clone()
      url.pathname = UNIT_TEAM_HOME
      url.search = ''
      if (pathname !== '/dashboard') url.searchParams.set('denied', '1')
      return NextResponse.redirect(url)
    }

    // Regular designation → check route permission
    const matched = ROUTE_PERMS.find(([re]) => re.test(pathname))
    if (!matched || matched[1] === null) return supabaseResponse
    const requiredKeys = Array.isArray(matched[1]) ? matched[1] : [matched[1]]

    if (!requiredKeys.some(k => profile.allowedPerms.includes(k))) {
      const url = request.nextUrl.clone()
      if (pathname === '/dashboard') {
        url.pathname = '/dashboard/tasks'
      } else {
        url.pathname = '/dashboard'
        url.searchParams.set('denied', '1')
      }
      return NextResponse.redirect(url)
    }
  }

  return supabaseResponse
}

/**
 * Helper for server actions / API routes to bust the profile cache when an
 * employee's role, designation, or archival status changes. Without this, a
 * role change wouldn't take effect for up to PROFILE_TTL_SEC seconds.
 */
export function clearProfileCacheHeader(): { name: string; value: string } {
  return { name: PROFILE_COOKIE, value: '' }
}
