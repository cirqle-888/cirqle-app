import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@supabase/supabase-js'
import { createAdminClient } from '@/lib/supabase/server'
import { FIGMA_CORS_HEADERS as CORS_HEADERS, figmaOptions, parsePluginHeader, compareVersions, figmaTokenFor } from '../_lib/auth'

/**
 * POST /api/figma/login — one-time sign-in for the Cirqle Studio plugin.
 *
 * The plugin used to ask every designer to paste the workspace's shared
 * `offer_sheet_secret`. Instead, an employee signs in ONCE with their own
 * Cirqle credentials (email or CQID + password); on success this route hands
 * back a plugin token of their own (see figmaTokenFor in ../_lib/auth — it
 * stops working when they are archived) plus the employee's id and CQID. The
 * plugin stores those — never the password, and never the person's name —
 * and every offer it saves is attributed to whoever saved it (see the task
 * creation in ../campaign/route.ts).
 *
 * The password is verified against Supabase auth exactly like the web login
 * (signInWithPassword); no session is persisted server-side.
 */

export const dynamic = 'force-dynamic'

export const OPTIONS = figmaOptions

export async function POST(req: NextRequest) {
  try {
    // Login has no bearer yet (it vends the secret), so the plugin-version
    // gate runs here directly: an outdated plugin learns it must update at
    // sign-in, before anything else half-works.
    {
      const admin = createAdminClient()
      const plugin = parsePluginHeader(req.headers.get('x-cirqle-plugin'))
      const { data: minRow } = await admin
        .from('company_settings')
        .select('value')
        .eq('key', 'figma_min_plugin_version')
        .maybeSingle()
      const minVersion = ((minRow as { value?: string } | null)?.value || '').trim()
      if (minVersion && /^\d+\.\d+\.\d+$/.test(minVersion)) {
        const current = plugin?.version || '0.0.0'
        if (compareVersions(current, minVersion) < 0) {
          return NextResponse.json(
            {
              ok: false,
              updateRequired: true,
              minVersion,
              currentVersion: current,
              error: `Please update Cirqle Studio — you have ${current === '0.0.0' ? 'an older version' : current}, the minimum is ${minVersion}. Re-import the latest plugin from the design team's folder.`,
            },
            { status: 426, headers: CORS_HEADERS },
          )
        }
      }
    }

    const body = (await req.json().catch(() => null)) as { identifier?: string; password?: string } | null
    const identifier = (body?.identifier || '').trim()
    const password = body?.password || ''
    if (!identifier || !password) {
      return NextResponse.json(
        { ok: false, error: 'Enter your email (or CQID) and password.' },
        { status: 400, headers: CORS_HEADERS },
      )
    }

    const admin = createAdminClient()

    // CQID → email, mirroring the web login's resolver.
    let email = identifier.toLowerCase()
    if (!identifier.includes('@')) {
      const cqid = identifier.toUpperCase().replace(/\s+/g, '')
      // Exact match only, as in the web login: % _ and * are ilike wildcards.
      const { data } = /^[A-Z0-9_-]{1,32}$/.test(cqid)
        ? await admin.from('employees').select('email').ilike('cqid', cqid.replace(/_/g, '\\_')).maybeSingle()
        : { data: null }
      const resolved = (data as { email?: string } | null)?.email
      if (!resolved) {
        return NextResponse.json(
          { ok: false, error: 'No account found for that CQID. Try your email instead.' },
          { status: 401, headers: CORS_HEADERS },
        )
      }
      email = resolved.toLowerCase()
    }

    // Verify the password the same way the web login does — against Supabase
    // auth, with no persisted session (this is a one-shot check).
    const auth = createClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
      { auth: { persistSession: false, autoRefreshToken: false } },
    )
    const { data: signIn, error: signInError } = await auth.auth.signInWithPassword({ email, password })
    if (signInError || !signIn.user) {
      return NextResponse.json(
        { ok: false, error: 'Wrong email/CQID or password.' },
        { status: 401, headers: CORS_HEADERS },
      )
    }

    // The same rule the web app applies (lib/supabase/middleware.ts): a
    // sign-in only counts when it belongs to an employee who is not archived.
    // A correct password alone used to be enough, and this route hands back
    // the workspace secret that opens every /api/figma route — so a former
    // employee whose password still worked, or an auth account with no
    // employee behind it, could collect the key. 401, not 403: Offer Studio
    // signs its users in through this route and reads only a 401 as "refused";
    // anything else it reports as Cirqle being unreachable.
    //
    // CQID, not the person's name: the plugin shows this in a panel that
    // sits open on a shared screen all day, and a staff ID identifies the
    // signed-in user without putting their name on display.
    const { data: employeeRow } = await admin
      .from('employees')
      .select('id, cqid, is_archived, is_active')
      .eq('auth_id', signIn.user.id)
      .maybeSingle()
    const employee = employeeRow as { id: string; cqid: string | null; is_archived: boolean | null; is_active: boolean | null } | null
    if (!employee || employee.is_archived === true || employee.is_active === false) {
      return NextResponse.json(
        { ok: false, error: 'This account can’t use Cirqle Studio. Ask an admin if you should have access.' },
        { status: 401, headers: CORS_HEADERS },
      )
    }

    const { data: secretRow } = await admin
      .from('company_settings')
      .select('value')
      .eq('key', 'offer_sheet_secret')
      .maybeSingle()
    const secret = ((secretRow as { value?: string } | null)?.value || '').trim()
    const token = figmaTokenFor(employee.id, secret)
    if (!token) {
      return NextResponse.json(
        { ok: false, error: 'Cirqle Studio isn’t set up for this workspace yet (no API secret). Ask an admin.' },
        { status: 500, headers: CORS_HEADERS },
      )
    }

    return NextResponse.json(
      {
        ok: true,
        token,
        user: { id: employee.id, cqid: employee.cqid },
      },
      { headers: CORS_HEADERS },
    )
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : 'Login failed.' },
      { status: 500, headers: CORS_HEADERS },
    )
  }
}
