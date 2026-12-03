import { redirect } from 'next/navigation'
import { createAdminClient } from '@/lib/supabase/admin'
import { loadCurrentUser } from '@/lib/permissions/check'
import { r2BucketUsage } from '@/lib/r2/objects'
import { r2Config } from '@/lib/r2/config'
import { isR2Path } from '@/lib/chat/attachment-store'
import SystemClient, { type SystemSnapshot } from './system-client'

export const dynamic = 'force-dynamic'

/**
 * System status — how much room the app has left and whether its moving parts
 * ran. Admin only: it reports sizes and counts, never anyone's data.
 */
export default async function SystemStatusPage() {
  const me = await loadCurrentUser().catch(() => null)
  if (!me) redirect('/login')
  if (!me.isAdmin) redirect('/dashboard')

  const admin = createAdminClient()

  // Storage and database figures come from one function in the database,
  // because neither storage.objects nor the table sizes are readable through
  // the usual tables. Added by migration 20261203120000_system_status.
  const statusCall = admin.rpc('system_status').then(
    r => (r.error ? { ok: false as const, error: r.error.message } : { ok: true as const, data: r.data }),
    () => ({ ok: false as const, error: 'The system_status function is not available.' }),
  )

  const [status, r2, attachments, crons] = await Promise.all([
    statusCall,
    r2BucketUsage().catch(() => null),
    admin.from('message_attachments').select('storage_path, size_bytes').then(
      r => r.data ?? [], () => [] as { storage_path: string; size_bytes: number | null }[]),
    admin.from('cron_runs').select('cron_name, ran_at, ok, error').order('ran_at', { ascending: false }).limit(200).then(
      r => r.data ?? [], () => [] as { cron_name: string; ran_at: string; ok: boolean | null; error: string | null }[]),
  ])

  // Chat files, split by where they are kept — the figure that tells you
  // whether heavy files are actually going to R2.
  const chatFiles = { supabase: { files: 0, bytes: 0 }, r2: { files: 0, bytes: 0 } }
  for (const row of attachments as { storage_path: string; size_bytes: number | null }[]) {
    const where = isR2Path(row.storage_path ?? '') ? chatFiles.r2 : chatFiles.supabase
    where.files += 1
    where.bytes += Number(row.size_bytes ?? 0)
  }

  // The latest run of each job, newest first.
  const latestCron = new Map<string, { name: string; ranAt: string; ok: boolean | null; error: string | null }>()
  for (const row of crons as { cron_name: string; ran_at: string; ok: boolean | null; error: string | null }[]) {
    if (!latestCron.has(row.cron_name)) latestCron.set(row.cron_name, { name: row.cron_name, ranAt: row.ran_at, ok: row.ok, error: row.error })
  }

  const config = r2Config()
  const snapshot: SystemSnapshot = {
    measuredAt: new Date().toISOString(),
    database: status.ok ? { bytes: Number((status.data as { databaseBytes?: number })?.databaseBytes ?? 0) } : null,
    buckets: status.ok ? ((status.data as { buckets?: SystemSnapshot['buckets'] })?.buckets ?? []) : [],
    tables: status.ok ? ((status.data as { tables?: SystemSnapshot['tables'] })?.tables ?? []) : [],
    statusError: status.ok ? null : status.error,
    r2: {
      configured: !!config,
      bucket: config?.bucket ?? null,
      usage: r2,
    },
    chatFiles,
    jobs: [...latestCron.values()].sort((a, b) => a.name.localeCompare(b.name)),
  }

  return <SystemClient snapshot={snapshot} />
}
