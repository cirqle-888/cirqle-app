/**
 * Cirqle MCP, part 3: growth of Cirqle's OWN brands (Memoura, Cirqle Flyers,
 * Cirqle Works) — their content plan, the Instagram shops they watch, and the
 * weekly targets. The same writes as the brand's Growth page
 * (@/lib/brands/growth-write), so the page and an AI never disagree.
 *
 * Brands are not clients: none of this touches client plans, billing or
 * reports. Nothing is posted or sent anywhere from here.
 */
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import { todayISO } from '@/lib/utils/local-date'
import { loadBrands } from '@/lib/brands/load'
import type { Brand } from '@/lib/brands/brands'
import { loadBrandGrowth, refreshBrandBenchmarks } from '@/lib/brands/growth-load'
import { addBenchmark, addPlanItems, setGrowthTarget, updatePlanItem } from '@/lib/brands/growth-write'
import {
  GROWTH_METRICS, GROWTH_METRIC_LABEL, PLAN_STATUSES, PLAN_TYPES, formatPlanTime, planTally, targetProgress,
} from '@/lib/brands/growth'
import { type Admin, fail, isoDate, result } from './shared'
import type { McpCaller } from './tools-automation'

const write = { readOnlyHint: false, destructiveHint: false, idempotentHint: false }
const uuid = z.string().regex(/^[0-9a-f-]{36}$/i, 'an id from brand_growth')
const brandArg = z.string().min(1).describe('Brand name or slug, e.g. "Memoura".')
const time = z.string().max(12).describe('Like 19:30 or 7:30 PM (India time).')

async function resolveBrand(admin: Admin, ref: string): Promise<Brand | null> {
  const q = ref.trim().toLowerCase()
  const brands = await loadBrands(admin)
  return brands.find(b => b.id === ref || b.slug === q || b.name.toLowerCase() === q)
    ?? brands.find(b => b.name.toLowerCase().includes(q) || b.slug.includes(q))
    ?? null
}

export function registerBrandGrowthTools(server: McpServer, admin: Admin, caller: McpCaller = { employeeId: null }) {
  server.registerTool('brand_growth', {
    title: 'A Cirqle brand\'s growth',
    description: 'For one of Cirqle\'s own brands (Memoura, Cirqle Flyers, Cirqle Works): the Weekly check (its own Instagram numbers against its targets), the Instagram shops it watches with their latest followers, posts, reels and likes + comments, and its content plan with item ids and status. Brands are not clients: use this, not list_social_plan, for them.',
    inputSchema: {
      brand: brandArg,
      include_past: z.boolean().optional().describe('Also list plan items older than a week that are posted or skipped.'),
    },
    annotations: { readOnlyHint: true },
  }, async ({ brand, include_past }) => {
    const b = await resolveBrand(admin, brand)
    if (!b) return fail(`No brand matches "${brand}".`)
    const today = todayISO()
    const g = await loadBrandGrowth(admin, b, today)
    if (!g.migrated) return fail('Brand growth is not set up in the database yet (migration 20261209170000_brand_growth).')
    const weekAgo = new Date(`${today}T00:00:00`); weekAgo.setDate(weekAgo.getDate() - 7)
    const cutoff = weekAgo.toLocaleDateString('en-CA')
    const plan = include_past ? g.plan : g.plan.filter(p => p.post_date >= cutoff || (p.status !== 'posted' && p.status !== 'skipped'))
    const targets = GROWTH_METRICS.map(m => {
      const t = g.targets.find(x => x.metric === m)
      return { metric: m, label: GROWTH_METRIC_LABEL[m], actual: g.actuals[m], target: t?.target ?? null, due_on: t?.due_on ?? null, progress_pct: t ? targetProgress(g.actuals[m], t.target) : null }
    })
    const tally = planTally(g.plan)
    const lines = [
      `${b.name} — ${today}`,
      'Weekly check: ' + targets.map(t => `${t.label} ${t.actual ?? 'no data'}${t.target != null ? ` / ${t.target}` : ''}`).join('; '),
      'Benchmarks: ' + (g.benchmarks.map(r => `@${r.ig_username}${r.is_self ? ' (own)' : ''} ${r.latest?.followers ?? '?'} followers, ${r.latest?.posts_28d ?? '?'} posts / ${r.latest?.reels_28d ?? '?'} reels in 28 days${r.last_error ? ` [${r.last_error}]` : ''}`).join('; ') || 'none'),
      `Plan: ${tally.posted}/${tally.total} posted, ${tally.scheduled} scheduled, ${tally.ready} ready, ${tally.to_make} to make.`,
      ...plan.map(p => `${p.post_date} ${formatPlanTime(p.post_time)} ${p.content_type}: ${p.title}${p.offer ? ` (${p.offer})` : ''} — ${p.status} [${p.id}]`),
    ]
    return result(lines.join('\n'), {
      brand: b.name, today, targets,
      benchmarks: g.benchmarks.map(r => ({ id: r.id, username: r.ig_username, base: r.base, own: r.is_self, error: r.last_error, latest: r.latest, week_ago: r.weekAgo })),
      plan, plan_tally: tally, instagram: g.instagram,
    })
  })

  server.registerTool('add_brand_plan_items', {
    title: 'Plan posts for a Cirqle brand',
    description: 'Add posts to one of Cirqle\'s own brands\' content plan (its Growth page). A post already planned for the same day with the same title is skipped, so sending again is safe. Show the list to the person and get a yes first. This only plans: nothing is posted.',
    inputSchema: {
      brand: brandArg,
      items: z.array(z.object({
        date: isoDate,
        time: time.optional(),
        format: z.enum(PLAN_TYPES).default('post'),
        title: z.string().min(1).max(200),
        offer: z.string().max(200).optional().describe('Gift and price, e.g. "Song frame ₹249".'),
        notes: z.string().max(2000).optional(),
      })).min(1).max(80),
    },
    annotations: write,
  }, async ({ brand, items }) => {
    const b = await resolveBrand(admin, brand)
    if (!b) return fail(`No brand matches "${brand}".`)
    const r = await addPlanItems(admin, b.id, items.map(i => ({
      post_date: i.date, post_time: i.time ?? null, content_type: i.format, title: i.title, offer: i.offer ?? null, notes: i.notes ?? null,
    })), caller.employeeId)
    if (!r.ok) return fail(r.error)
    return result(`Added ${r.data.added} post${r.data.added === 1 ? '' : 's'} to ${b.name}'s plan${r.data.skipped ? ` (${r.data.skipped} already there)` : ''}.`, { brand: b.name, ...r.data })
  })

  server.registerTool('update_brand_plan_item', {
    title: 'Change a planned brand post',
    description: `Change one post in a Cirqle brand's plan: its status (${PLAN_STATUSES.join(', ')}), date, time, format, title, gift and price, or notes. Only the fields you give change. Get ids from brand_growth.`,
    inputSchema: {
      item_id: uuid,
      status: z.enum(PLAN_STATUSES).optional(),
      date: isoDate.optional(),
      time: time.nullable().optional(),
      format: z.enum(PLAN_TYPES).optional(),
      title: z.string().min(1).max(200).optional(),
      offer: z.string().max(200).nullable().optional(),
      notes: z.string().max(2000).nullable().optional(),
    },
    annotations: write,
  }, async ({ item_id, status, date, time, format, title, offer, notes }) => {
    const r = await updatePlanItem(admin, item_id, {
      ...(status !== undefined ? { status } : {}),
      ...(date !== undefined ? { post_date: date } : {}),
      ...(time !== undefined ? { post_time: time } : {}),
      ...(format !== undefined ? { content_type: format } : {}),
      ...(title !== undefined ? { title } : {}),
      ...(offer !== undefined ? { offer } : {}),
      ...(notes !== undefined ? { notes } : {}),
    })
    if (!r.ok) return fail(r.error)
    return result(r.data.changed.length ? `Updated "${r.data.title}": ${r.data.changed.join(', ')}.` : `Nothing changed on "${r.data.title}".`, r.data)
  })

  server.registerTool('add_brand_benchmark', {
    title: 'Watch an Instagram shop for a Cirqle brand',
    description: 'Add an Instagram professional account to a Cirqle brand\'s benchmarks; its numbers are read once a week. Personal accounts cannot be read.',
    inputSchema: {
      brand: brandArg,
      username: z.string().min(1).max(120).describe('Instagram username or profile link.'),
      base: z.string().max(60).optional().describe('Where the shop is, e.g. "Malappuram".'),
    },
    annotations: write,
  }, async ({ brand, username, base }) => {
    const b = await resolveBrand(admin, brand)
    if (!b) return fail(`No brand matches "${brand}".`)
    const r = await addBenchmark(admin, b.id, username, base ?? null, caller.employeeId)
    if (!r.ok) return fail(r.error)
    const read = await refreshBrandBenchmarks(admin, b.id, { deadline: Date.now() + 20_000 })
    return result(`${r.data.restored ? 'Watching again' : 'Now watching'} @${r.data.username} for ${b.name}.${read.errors.length ? ` First reading: ${read.errors[0]}` : ''}`, { brand: b.name, ...r.data, reading: read })
  })

  server.registerTool('refresh_brand_benchmarks', {
    title: 'Read a Cirqle brand\'s benchmarks now',
    description: 'Read every watched Instagram shop of a Cirqle brand now, instead of waiting for the weekly reading. One reading per shop per day.',
    inputSchema: { brand: brandArg },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
  }, async ({ brand }) => {
    const b = await resolveBrand(admin, brand)
    if (!b) return fail(`No brand matches "${brand}".`)
    const r = await refreshBrandBenchmarks(admin, b.id, { force: true, deadline: Date.now() + 50_000 })
    if (!r.read && r.errors.length) return fail(r.errors[0])
    return result(`Read ${r.read} shop${r.read === 1 ? '' : 's'} for ${b.name}${r.failed ? `; ${r.failed} could not be read (${r.errors.slice(0, 3).join('; ')})` : ''}.`, { brand: b.name, ...r })
  })

  server.registerTool('set_brand_target', {
    title: 'Set a Cirqle brand\'s growth target',
    description: `Set one Weekly check target for a Cirqle brand: ${GROWTH_METRICS.map(m => `${m} (${GROWTH_METRIC_LABEL[m]})`).join(', ')}.`,
    inputSchema: {
      brand: brandArg,
      metric: z.enum(GROWTH_METRICS),
      target: z.number().min(0),
      due_on: isoDate.optional(),
    },
    annotations: write,
  }, async ({ brand, metric, target, due_on }) => {
    const b = await resolveBrand(admin, brand)
    if (!b) return fail(`No brand matches "${brand}".`)
    const r = await setGrowthTarget(admin, b.id, metric, target, due_on ?? null)
    if (!r.ok) return fail(r.error)
    return result(`${b.name}: ${GROWTH_METRIC_LABEL[metric]} target set to ${target}${due_on ? ` by ${due_on}` : ''}.`, { brand: b.name, metric, target, due_on: due_on ?? null })
  })
}
