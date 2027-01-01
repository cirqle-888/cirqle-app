/**
 * When a publish group (one approved design, sent to one or more accounts) is
 * finished. One rule, used by the real store and by the test double, so the
 * sheet's "Already posted" list and its "posting again makes a second post"
 * question can be tested without a database.
 */

/** Done once every delivery that was not cancelled is out. A group with nothing live is not done. */
export function groupIsDone(deliveryStatuses: readonly string[]): boolean {
  const live = deliveryStatuses.filter(s => s !== 'cancelled')
  return live.length > 0 && live.every(s => s === 'published')
}
