'use client'

import { AtSign } from 'lucide-react'
import { badgeText, useChatUnread } from '@/lib/chat/unread-store'

/**
 * Chat's badge outside the chat page: how many chats are waiting, with an
 * amber @ beside it when someone has mentioned me.
 *  · overlay — on a tab icon (the phone's bottom bar, the collapsed rail)
 *  · inline  — at the end of a menu row (the open rail)
 */
export function ChatUnreadBadge({ variant }: { variant: 'overlay' | 'inline' }) {
  const { chats, mentions } = useChatUnread()
  if (chats <= 0 && mentions <= 0) return null
  const label = `${chats} unread chat${chats === 1 ? '' : 's'}${mentions ? `, ${mentions} mention${mentions === 1 ? '' : 's'}` : ''}`
  const at = (size: string, icon: string) => (
    <span className={`inline-flex shrink-0 items-center justify-center rounded-full bg-amber-500 text-white ${size}`}>
      <AtSign aria-hidden="true" strokeWidth={3} className={icon} />
    </span>
  )
  if (variant === 'inline') {
    return (
      <span role="status" aria-label={label} className="ml-2 inline-flex shrink-0 items-center gap-1">
        {mentions > 0 && at('h-[18px] w-[18px]', 'h-3 w-3')}
        {chats > 0 && <span className="flex h-[18px] min-w-[18px] items-center justify-center rounded-full bg-red-500 px-1 text-[10px] font-bold text-white">{badgeText(chats)}</span>}
      </span>
    )
  }
  return (
    <span role="status" aria-label={label} className="pointer-events-none absolute left-1/2 top-[-5px] ml-1 flex items-center gap-px">
      {chats > 0 && (
        <span className="flex h-4 min-w-4 items-center justify-center rounded-full bg-red-500 px-1 text-[10px] font-bold leading-none text-white ring-2 ring-background">
          {badgeText(chats)}
        </span>
      )}
      {mentions > 0 && <span className="rounded-full ring-2 ring-background">{at('h-4 w-4', 'h-2.5 w-2.5')}</span>}
    </span>
  )
}
