import { CashBookPageView } from '../book-page'

export const dynamic = 'force-dynamic'

/**
 * Memoura's own Cash Book: the same screen, always on Memoura. The entries are
 * ordinary cash book rows tagged with the brand, so everything added here is
 * also in the parent company's Cash Book.
 */
export default function MemouraCashBookPage() {
  return <CashBookPageView brandSlug="memoura" />
}
