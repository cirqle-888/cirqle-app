/**
 * Prompt Studio — what the app already knows about a client's feed and plan,
 * read for the creative prompts and the Client Flow. Used by the Prompt Studio
 * actions and by the AI connector, so both build the same prompt.
 *
 * Every source is optional: a client with no connected Instagram, no plan or
 * no saved ads gets an empty answer, never an error. Callers check permission
 * and department scope before calling.
 */
import 'server-only'
import type { createAdminClient } from '@/lib/supabase/server'
import { addDays, monthStart, nextMonthStart, TREND_SLOT } from '@/lib/autopilot/social-rules'
import {
  competitorLines, recentPostLines, topPostLines,
  type CreativeContext, type PlannedRow, type PostedRow, type SavedAdRow,
} from './creative'
import { FLOW_DAYS_AHEAD, type ClientFlow, type FlowPlan, type FlowPost } from './flow'
import type { ClientCard } from './types'

type Admin = ReturnType<typeof createAdminClient>
type Row = Record<string, unknown>
const rows = (r: { data: unknown }) => (Array.isArray(r.data) ? (r.data as Row[]) : [])
const str = (v: unknown) => (typeof v === 'string' ? v : '')

/**
 * The posts that reached the most people, what was posted or planned lately
 * (not to be repeated), and the competitor ads saved for this client.
 */
export async function loadCreativeContextFor(
  db: Admin,
  clientId: string,
  o: { today: string; seesAds: boolean; postTitle?: string },
): Promise<CreativeContext> {
  const since = new Date(Date.now() - 120 * 86_400_000).toISOString()
  const [accounts, calendars, card] = await Promise.all([
    db.from('social_accounts').select('id').eq('client_id', clientId).neq('status', 'disconnected'),
    db.from('social_calendars').select('id').eq('client_id', clientId).order('month', { ascending: false }).limit(3),
    db.from('prompt_client_cards').select('card').eq('client_id', clientId).maybeSingle(),
  ])
  const accountIds = rows(accounts).map(a => str(a.id))
  const calendarIds = rows(calendars).map(c => str(c.id))
  const [posted, planned, ads] = await Promise.all([
    accountIds.length
      ? db.from('social_media_items')
          .select('caption, media_product_type, permalink, posted_at, reach, views, total_interactions')
          .in('account_id', accountIds).eq('is_story', false).gte('posted_at', since)
          .order('posted_at', { ascending: false }).limit(60)
      : { data: [] },
    calendarIds.length
      ? db.from('social_calendar_items').select('scheduled_date, title, content_type')
          .in('calendar_id', calendarIds).neq('status', 'cancelled').not('scheduled_date', 'is', null)
          .order('scheduled_date', { ascending: false }).limit(40)
      : { data: [] },
    o.seesAds
      ? db.from('saved_ads').select('page_name, headline, body, cta')
          .eq('client_id', clientId).is('deleted_at', null)
          .order('created_at', { ascending: false }).limit(5)
      : { data: [] },
  ])
  const postedRows = rows(posted) as unknown as PostedRow[]
  const own = (o.postTitle ?? '').trim().toLowerCase().slice(0, 200)
  // Only what the feed has shown or is about to show: later posts are not "recent",
  // and the post being made must not be told to avoid itself.
  const plannedRows = (rows(planned) as unknown as PlannedRow[]).filter(r =>
    (r.scheduled_date ?? '').slice(0, 10) <= o.today
    && !TREND_SLOT.test(r.title ?? '')
    && (!own || (r.title ?? '').trim().toLowerCase() !== own))
  const competitors = ((card.data as Row | null)?.card as ClientCard | undefined)?.competitors
  return {
    topPosts: topPostLines(postedRows),
    recentPosts: recentPostLines(postedRows, plannedRows),
    competitors: competitorLines(rows(ads) as unknown as SavedAdRow[], competitors),
  }
}

/** This month's and next month's plan, and the posts due in the next two weeks. */
export async function loadClientFlowFor(
  db: Admin,
  clientId: string,
  o: { today: string; seesAds: boolean },
): Promise<ClientFlow> {
  const months = [monthStart(o.today), nextMonthStart(o.today)]
  const cals = await db.from('social_calendars').select('id, month, status').eq('client_id', clientId).in('month', months)
  const calRows = rows(cals)
  const ids = calRows.map(c => str(c.id))
  const [items, context] = await Promise.all([
    ids.length
      ? db.from('social_calendar_items')
          .select('id, calendar_id, scheduled_date, title, content_type, caption, notes, status, request_id')
          .in('calendar_id', ids).neq('status', 'cancelled')
          .order('scheduled_date', { ascending: true, nullsFirst: false }).limit(400)
      : { data: [] },
    loadCreativeContextFor(db, clientId, o),
  ])
  const itemRows = rows(items)
  const sent = (r: Row) => !!r.request_id || r.status === 'requested'
  const plans: FlowPlan[] = months.map(month => {
    const cal = calRows.find(c => str(c.month).slice(0, 10) === month)
    const mine = cal ? itemRows.filter(r => r.calendar_id === cal.id) : []
    const real = mine.filter(r => !TREND_SLOT.test(str(r.title)))
    return {
      id: cal ? str(cal.id) : null,
      month,
      status: cal ? (str(cal.status) as FlowPlan['status']) : null,
      posts: real.length,
      sent: real.filter(sent).length,
      emptyTrendSlots: mine.length - real.length,
    }
  })
  const until = addDays(o.today, FLOW_DAYS_AHEAD)
  const posts: FlowPost[] = itemRows
    .filter(r => {
      const d = str(r.scheduled_date).slice(0, 10)
      return d >= o.today && d <= until && !TREND_SLOT.test(str(r.title)) && str(r.title).trim()
    })
    .map(r => ({
      id: str(r.id),
      date: str(r.scheduled_date).slice(0, 10),
      title: str(r.title).trim(),
      contentType: str(r.content_type) || null,
      caption: str(r.caption) || null,
      notes: str(r.notes) || null,
      sent: sent(r),
    }))
  return { plans, posts, context }
}
