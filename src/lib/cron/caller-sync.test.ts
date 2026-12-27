import { describe, expect, it } from 'vitest'
import { describeCallerSync, productionOrigin, syncCronCaller } from './caller-sync'

// Made-up values. The token is the thing that must never come back out.
const TOKEN = 'made-up-token-0123456789abcdef'
const LIVE = { VERCEL_ENV: 'production', CRON_SECRET: TOKEN, NEXT_PUBLIC_APP_URL: 'https://app.example.test' }

type Answer = { data: unknown; error: { code?: string; message: string } | null }
function database(answer: Answer | (() => never)) {
  const calls: { fn: string; args: Record<string, unknown> }[] = []
  return {
    calls,
    rpc: (async (fn: string, args: Record<string, unknown>) => {
      calls.push({ fn, args })
      if (typeof answer === 'function') return answer()
      return answer
    }) as never,
  }
}
const changed = (app_url_changed: boolean, token_changed: boolean): Answer => ({ data: { app_url_changed, token_changed }, error: null })

describe('the address the minute jobs are given', () => {
  it('is the live site’s https origin, without a path or a trailing slash', () => {
    expect(productionOrigin({ NEXT_PUBLIC_APP_URL: 'https://app.example.test' })).toBe('https://app.example.test')
    expect(productionOrigin({ NEXT_PUBLIC_APP_URL: ' https://App.Example.test/ ' })).toBe('https://app.example.test')
    expect(productionOrigin({ NEXT_PUBLIC_APP_URL: 'https://app.example.test/dashboard?x=1' })).toBe('https://app.example.test')
  })

  it('falls back to the host’s own production domain', () => {
    expect(productionOrigin({ VERCEL_PROJECT_PRODUCTION_URL: 'app.example.test' })).toBe('https://app.example.test')
    expect(productionOrigin({ NEXT_PUBLIC_APP_URL: 'http://app.example.test', VERCEL_PROJECT_PRODUCTION_URL: 'live.example.test' })).toBe('https://live.example.test')
  })

  it('is nothing when the settings give no https address', () => {
    for (const bad of [undefined, '', '   ', 'app.example.test', 'http://app.example.test', 'https://user:pw@app.example.test', 'https://localhost', '<APP_URL>', 'not a url']) {
      expect(productionOrigin({ NEXT_PUBLIC_APP_URL: bad })).toBeNull()
    }
  })
})

describe('the app writing its address and token for the minute jobs', () => {
  it('hands the database the live address and the token, once', async () => {
    const db = database(changed(true, true))
    expect(await syncCronCaller(db, LIVE)).toEqual({ state: 'updated', appUrl: true, token: true })
    expect(db.calls).toEqual([{ fn: 'sync_cron_caller', args: { p_app_url: 'https://app.example.test', p_secret: TOKEN } }])
  })

  it('says so when nothing had to change', async () => {
    expect(await syncCronCaller(database(changed(false, false)), LIVE)).toEqual({ state: 'unchanged' })
  })

  it('says which of the two changed', async () => {
    expect(await syncCronCaller(database(changed(false, true)), LIVE)).toEqual({ state: 'updated', appUrl: false, token: true })
  })

  // A preview build works on the same database as the live site. If it wrote
  // its own address, the minute jobs would start calling a preview.
  it('never writes from a preview build or a local run', async () => {
    for (const where of ['preview', 'development', undefined, '']) {
      const db = database(changed(true, true))
      expect(await syncCronCaller(db, { ...LIVE, VERCEL_ENV: where })).toEqual({ state: 'skipped', reason: 'not_production' })
      expect(db.calls).toEqual([])
    }
  })

  it('does not ask the database when there is no token or no address', async () => {
    const noToken = database(changed(true, true))
    expect(await syncCronCaller(noToken, { ...LIVE, CRON_SECRET: undefined })).toEqual({ state: 'skipped', reason: 'no_token' })
    const noAddress = database(changed(true, true))
    expect(await syncCronCaller(noAddress, { VERCEL_ENV: 'production', CRON_SECRET: TOKEN })).toEqual({ state: 'skipped', reason: 'no_address' })
    expect([...noToken.calls, ...noAddress.calls]).toEqual([])
  })

  it('does not pass on a token that is a placeholder, too short or broken by a space', async () => {
    for (const bad of ['<CRON_SECRET>', 'k9x2m4q7', 'made up token with spaces in it', 'made-up-token-0123\n456789abcdef']) {
      const db = database(changed(true, true))
      expect(await syncCronCaller(db, { ...LIVE, CRON_SECRET: bad })).toEqual({ state: 'skipped', reason: 'unusable_token' })
      expect(db.calls).toEqual([])
    }
  })

  it('carries on quietly when the database does not have the function yet', async () => {
    const answers = [
      { code: 'PGRST202', message: 'Could not find the function public.sync_cron_caller(p_app_url, p_secret) in the schema cache' },
      { code: '42883', message: 'function public.sync_cron_caller(p_app_url => text, p_secret => text) does not exist' },
    ]
    for (const error of answers) {
      expect(await syncCronCaller(database({ data: null, error }), LIVE)).toEqual({ state: 'not_installed' })
    }
  })

  // Found by running the real route against a database whose Vault function
  // had gone: the same "no such function" code came back from inside ours and
  // was reported as "not installed", which nobody would ever look at.
  it('does not take a missing function inside the database for "not installed"', async () => {
    const error = { code: '42883', message: 'function vault.update_secret(uuid, text) does not exist' }
    expect(await syncCronCaller(database({ data: null, error }), LIVE)).toEqual({ state: 'failed', error: 'function vault.update_secret(uuid, text) does not exist' })
  })

  it('reports a refusal without ever repeating the token', async () => {
    const said = await syncCronCaller(database({ data: null, error: { code: '22023', message: `refused: ${TOKEN} is not good, ${TOKEN}` } }), LIVE)
    expect(said).toEqual({ state: 'failed', error: 'refused: [token] is not good, [token]' })
    const threw = await syncCronCaller(database(() => { throw new Error(`network down while sending ${TOKEN}`) }), LIVE)
    expect(threw).toEqual({ state: 'failed', error: 'network down while sending [token]' })
  })

  it('does not take an answer it cannot read as "done"', async () => {
    for (const data of [null, undefined, 'ok', {}, { app_url_changed: 'yes', token_changed: true }]) {
      const r = await syncCronCaller(database({ data, error: null }), LIVE)
      expect(r.state).toBe('failed')
    }
  })

  it('never throws, whatever the database does', async () => {
    await expect(syncCronCaller(database(() => { throw 'a string, not an Error' as never }), LIVE)).resolves.toEqual({ state: 'failed', error: 'a string, not an Error' })
  })
})

describe('what the run log says about it', () => {
  it('is one phrase, and never a value', () => {
    expect(describeCallerSync({ state: 'unchanged' })).toBe('unchanged')
    expect(describeCallerSync({ state: 'not_installed' })).toBe('not installed')
    expect(describeCallerSync({ state: 'skipped', reason: 'not_production' })).toBe('skipped (not_production)')
    expect(describeCallerSync({ state: 'updated', appUrl: true, token: true })).toBe('updated (address and token)')
    expect(describeCallerSync({ state: 'updated', appUrl: false, token: true })).toBe('updated (token)')
    expect(describeCallerSync({ state: 'failed', error: 'refused' })).toBe('failed: refused')
  })
})
