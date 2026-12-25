/**
 * One dispatcher pass with the real store, signer and Meta adapter. Shared by
 * the minute trigger (/api/cron/social-dispatch), the daily safety net
 * (/api/cron/social-publisher) and "Publish now" from chat.
 */

import 'server-only'
import { randomUUID } from 'crypto'
import type { SupabaseClient } from '@supabase/supabase-js'
import { runDispatch, type DispatchSummary } from './dispatch'
import { createMetaAdapter } from './meta-adapter'
import { createStorageSigner, createSupabaseDispatchStore } from './supabase-store'

export async function dispatchNow(admin: SupabaseClient, opts?: { budgetMs?: number; limit?: number }): Promise<DispatchSummary> {
  // A row stuck at 'publishing' by the old inline path (no lease) for 15 min
  // is NOT put back to 'scheduled' (that could post it twice). It is marked
  // for checking, and the dispatcher reconciles with Meta.
  await admin.from('social_posts')
    .update({ dispatch_stage: 'checking', lease_until: new Date().toISOString() })
    .eq('status', 'publishing').is('lease_until', null)
    .lt('updated_at', new Date(Date.now() - 15 * 60000).toISOString())
    .then(undefined, () => undefined)

  return runDispatch({
    store: createSupabaseDispatchStore(admin),
    adapter: createMetaAdapter(),
    signer: createStorageSigner(admin),
    now: () => new Date(),
    owner: `dispatch-${randomUUID()}`,
    budgetMs: opts?.budgetMs ?? 45_000,
    limit: opts?.limit ?? 20,
  })
}
