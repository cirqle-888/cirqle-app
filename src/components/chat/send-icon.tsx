import { ArrowUp } from 'lucide-react'

/**
 * The one Send mark for every chat composer: a plain, bold up-arrow in the
 * filled circle, as in iMessage. Quieter and more exact than a paper plane.
 */
export function SendIcon({ className = 'h-5 w-5' }: { className?: string }) {
  return <ArrowUp aria-hidden="true" strokeWidth={2.5} className={className} />
}
