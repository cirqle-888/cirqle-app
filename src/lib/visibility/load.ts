import 'server-only'

/**
 * Visibility rules, read once per request (server-only).
 *
 * Best-effort like the brand lens: before 20261225100000_visibility_rules runs
 * (or on a read error) there are no rules and every page shows what it showed
 * before. Safe, because a rule only ever narrows a view.
 */

import { cache } from 'react'
import type { SupabaseClient } from '@supabase/supabase-js'
import { createAdminClient } from '@/lib/supabase/server'
import { buildRules, EMPTY_RULES, type VisRuleRow, type VisRules, type VisSettingRow } from './rules'

export async function readVisibilityRules(admin: SupabaseClient): Promise<{ rules: VisRules; installed: boolean }> {
  try {
    const [r, s] = await Promise.all([
      admin.from('visibility_rules').select('item_type, item_id, place_type, place_id, mode').limit(20000),
      admin.from('visibility_place_settings').select('place_type, place_id, item_type, only_ticked'),
    ])
    if (r.error || s.error) return { rules: EMPTY_RULES, installed: false }
    return {
      rules: buildRules((r.data ?? []) as VisRuleRow[], (s.data ?? []) as VisSettingRow[]),
      installed: true,
    }
  } catch {
    return { rules: EMPTY_RULES, installed: false }
  }
}

/** The rules for this request (cached). */
export const getVisibilityRules = cache(async (): Promise<VisRules> => {
  return (await readVisibilityRules(createAdminClient())).rules
})
