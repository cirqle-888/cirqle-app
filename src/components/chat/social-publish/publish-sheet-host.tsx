'use client'

/**
 * Mounted once by the chat page. Loads the Schedule sheet's code only when a
 * sheet is actually opened, so scrolling and sending stay as fast as before.
 */

import dynamic from 'next/dynamic'
import { closeSheet, usePublishState } from './status-store'

const PublishSheet = dynamic(() => import('./publish-sheet').then(m => m.PublishSheet), { ssr: false })

export function PublishSheetHost() {
  const { open } = usePublishState()
  if (!open) return null
  return <PublishSheet key={open.messageId} messageId={open.messageId} onClose={closeSheet} />
}
