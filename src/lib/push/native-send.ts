/**
 * Push to the phone apps (Capacitor Android / iOS) through Firebase Cloud
 * Messaging. A phone app cannot receive Web Push — its WebView has no push
 * service — so without this a closed app hears nothing.
 *
 * Optional and silent, like Web Push: with Google access not configured it does
 * nothing. How the server proves itself to Google (no stored key in production)
 * is in ./google-auth.ts; the whole setup is in docs/MOBILE_NATIVE.md.
 */

import 'server-only'
import { createAdminClient } from '@/lib/supabase/admin'
import { fcmAccess } from './google-auth'
import { payloadKind, type PushPayload } from './send'
import { fcmMessage } from './fcm-message'
import { fetchLinkKey, makeFetchQuery } from './fetch-link'

/** Google fetches the picture itself, so it needs the whole address. */
const APP_ORIGIN = (process.env.NEXT_PUBLIC_APP_URL || 'https://app.cirqle.work').replace(/\/$/, '')

/** Send to every phone app this employee is signed in on. Never throws. */
export async function sendNativePush(employeeId: string, payload: PushPayload): Promise<void> {
  try {
    const admin = createAdminClient()
    const { data: tokens, error } = await admin
      .from('native_push_tokens')
      .select('token, user_agent')
      .eq('employee_id', employeeId)
    // No phone registered: don't ask Google for anything.
    if (error || !tokens?.length) return
    const access = await fcmAccess()
    if (!access) return
    // The number on the app icon: chats with something unread, the same count
    // as the Chat tab. Without the function (database not migrated) no badge.
    const badge = await admin.rpc('chat_unread_badge', { p_employee_id: employeeId })
      .then(r => (typeof r.data === 'number' && !r.error ? r.data : null), () => null)

    let reported = false
    const kind = payloadKind(payload)
    // A chat push carries a short-lived link to that chat's newest messages,
    // for builds that fetch while closed (lib/push/fcm-message).
    const key = payload.conversationId ? fetchLinkKey() : null
    const fetchQueryFor = (p: PushPayload) => (key && p.conversationId ? makeFetchQuery(key, employeeId, p.conversationId) : null)
    await Promise.all((tokens as { token: string; user_agent: string | null }[]).map(async ({ token, user_agent }) => {
      try {
        const res = await fetch(`https://fcm.googleapis.com/v1/projects/${access.projectId}/messages:send`, {
          method: 'POST',
          headers: { authorization: `Bearer ${access.token}`, 'content-type': 'application/json' },
          signal: AbortSignal.timeout(8000),
          body: JSON.stringify({
            message: fcmMessage({ token, appLabel: user_agent, payload, kind, badge, origin: APP_ORIGIN, fetchQuery: fetchQueryFor(payload) }),
          }),
        })
        // 404 / UNREGISTERED: the app was uninstalled or the token rotated — forget it.
        if (res.status === 404) await admin.from('native_push_tokens').delete().eq('token', token)
        else if (res.ok) await admin.from('native_push_tokens').update({ last_used_at: new Date().toISOString() }).eq('token', token)
        else if (!reported) {
          // Anything else is a setup problem (permission, wrong project). Say so
          // once per send — the status and Google's reason only, never a token.
          reported = true
          const reason = await res.json().then((j: { error?: { status?: string; message?: string } }) => j.error?.status ?? j.error?.message, () => undefined)
          console.warn(`[push] Firebase refused a phone push: ${res.status}${reason ? ` ${reason}` : ''}`)
        }
      } catch { /* one device failing must not stop the others */ }
    }))
  } catch { /* push is best-effort */ }
}
