import { describe, it, expect } from 'vitest'
import { readdirSync, readFileSync, existsSync } from 'fs'
import { join } from 'path'

/**
 * Every cron route must authenticate.
 *
 * These endpoints run as the service role and do real work — drafting payroll,
 * publishing social posts, refreshing OAuth tokens, deleting old reports. They
 * are plain HTTP GETs on a public domain, so the ONLY thing between the open
 * internet and a payroll draft is the Bearer check against CRON_SECRET.
 *
 * The check must also fail closed. `authHeader !== \`Bearer ${undefined}\`` is
 * true for a missing secret, but a route that tested only the header and not the
 * secret's presence would authorise anyone sending the literal string
 * "Bearer undefined" if CRON_SECRET were ever unset in an environment.
 *
 * Adding a cron route without this guard should fail here, not in production.
 */
const CRON_DIR = join(process.cwd(), 'src/app/api/cron')

describe('cron route authentication', () => {
  const routes = readdirSync(CRON_DIR, { withFileTypes: true })
    .filter((e) => e.isDirectory())
    .map((e) => e.name)

  it('finds the cron routes', () => {
    expect(routes.length).toBeGreaterThan(0)
  })

  it.each(routes)('%s checks CRON_SECRET through the shared helper', (name) => {
    const file = join(CRON_DIR, name, 'route.ts')
    expect(existsSync(file), `${name} has no route.ts`).toBe(true)
    const src = readFileSync(file, 'utf8')

    // One helper (lib/auth/cron.ts) fails closed on an unset secret and
    // compares in constant time. A route that compares the header itself
    // tends to use === and to forget the unset-secret case, so it must not.
    expect(src, `${name} must call isCronAuthorized(req)`).toMatch(/isCronAuthorized\(req\)/)
    expect(
      /process\.env\.CRON_SECRET/.test(src.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '')),
      `${name} reads CRON_SECRET itself; use isCronAuthorized(req) instead`,
    ).toBe(false)
    expect(
      /401/.test(src),
      `${name} must answer 401 when the bearer token does not match`,
    ).toBe(true)
  })

  it.each(routes)('%s records its run in cron_runs', (name) => {
    // Four of the fifteen (advertising-sync, process-jobs, report-scheduler,
    // token-refresh) shipped without this and were therefore invisible: the
    // Business Health Center showed no run for them, and cron_runs had zero
    // rows, which is indistinguishable from "the cron never fires". Confirmed
    // 2026-08-30 — the four with no rows were exactly the four not calling
    // logCronRun, so absence of a row proved nothing either way.
    //
    // A scheduled job that cannot be observed is a job nobody will notice
    // failing, so logging is part of the contract, not a nicety.
    const src = readFileSync(join(CRON_DIR, name, 'route.ts'), 'utf8')
    expect(
      src.includes('logCronRun'),
      `${name} never records a run, so a silent failure is invisible.\n` +
        `Call logCronRun(admin, '${name}', ok, summary, error) before each return.`,
    ).toBe(true)
  })

  it('every scheduled path in vercel.json has a route handler', () => {
    const vercel = JSON.parse(readFileSync(join(process.cwd(), 'vercel.json'), 'utf8'))
    const scheduled: string[] = (vercel.crons ?? []).map((c: { path: string }) => c.path)
    const missing = scheduled.filter(
      (p) => !existsSync(join(process.cwd(), 'src/app', p, 'route.ts')),
    )
    expect(missing, `Scheduled in vercel.json but no handler:\n  ${missing.join('\n  ')}`).toEqual([])
  })

  it('every cron route is actually scheduled', () => {
    const vercel = JSON.parse(readFileSync(join(process.cwd(), 'vercel.json'), 'utf8'))
    const scheduled = new Set<string>((vercel.crons ?? []).map((c: { path: string }) => c.path))
    // Woken by something other than vercel.json, with where that lives.
    const scheduledElsewhere: Record<string, string> = {
      // every minute by pg_cron + pg_net (supabase/optional/social_dispatch_minute.sql);
      // Vercel Hobby crons run at most daily, and social-publisher is the daily net
      'social-dispatch': 'supabase/optional/social_dispatch_minute.sql',
    }
    for (const file of Object.values(scheduledElsewhere)) expect(existsSync(join(process.cwd(), file)), file).toBe(true)
    const unscheduled = routes.filter((r) => !scheduled.has(`/api/cron/${r}`) && !(r in scheduledElsewhere))
    expect(
      unscheduled,
      `These routes exist but nothing runs them — dead code, or a missing entry\n` +
        `in vercel.json:\n  ${unscheduled.join('\n  ')}`,
    ).toEqual([])
  })
})
