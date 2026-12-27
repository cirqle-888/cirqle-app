/**
 * A Meta server error at the moment of publishing proves nothing: the post
 * may be up. It is reconciled like a lost answer, never sent again blind.
 */

import { describe, expect, it } from 'vitest'
import { saveBatch } from './service'
import { APPROVED_AT, APPROVER, KERALA, key, world } from './testing/fixtures'

describe('Meta answers 500 after it has already put the post up', () => {
  for (const [name, accountId, kind] of [['Facebook photo', KERALA.fb, 'fb_photo'], ['Instagram feed post', KERALA.ig, 'ig']] as const) {
    it(`${name}: found on the next run, published once`, async () => {
      const w = world()
      w.meta.processingPolls = 0
      const saved = await saveBatch(w.repo, APPROVER, 'publish_now', {
        messageId: KERALA.msg, approvalAt: APPROVED_AT, commandKey: key(),
        choice: { targets: [{ accountId, placement: 'feed' }], at: null, timezone: 'Asia/Kolkata', caption: 'Coconut oil offer, this week only.', hashtags: '' },
      }, { now: w.clock.now(), flags: w.flags })
      expect(saved.ok).toBe(true)

      w.meta.serverErrorAfterNextPublish = true
      for (let i = 0; i < 3 && w.meta.published.length === 0; i++) { await w.tick(); w.clock.advance(30_000) }
      expect(w.meta.published.map(p => p.kind)).toEqual([kind])
      const row = () => [...w.db.posts.values()][0]
      // Not "failed", and not back in the queue to be posted again.
      expect([row().status, row().dispatch_stage]).toEqual(['publishing', 'checking'])

      for (let i = 0; i < 6; i++) { w.clock.advance(120_000); await w.tick() }
      expect(row().status).toBe('published')
      expect(w.meta.published).toHaveLength(1)
    })
  }
})
