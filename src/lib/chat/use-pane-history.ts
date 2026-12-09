'use client'

/**
 * Keeps the open chat in step with the browser's own history.
 *
 * See pane-history.ts for why. This is the part that touches the window: it
 * adds the step when a chat is opened, takes it back when the page's own Back
 * is pressed, and follows the address when the browser's Back, Forward, or an
 * iPhone's edge swipe moves between steps.
 */

import { useCallback, useEffect, useMemo } from 'react'
import { historyAction, ownPaneState, paneFromSearch, paneUrl, stepAddedHere, type PaneState } from './pane-history'

/** This page load. A reload or a tab Safari restores gets a new one. */
const PAGE = Math.random().toString(36).slice(2) + Date.now().toString(36)

export function usePaneHistory({ onOpen, onClose, isOpen }: {
  /** The address says this pane should be open. */
  onOpen: (pane: string) => void
  /** The address says nothing is open: show the list. */
  onClose: () => void
  /** Is this pane the one already on screen? Then there is nothing to do. */
  isOpen: (pane: string) => boolean
}) {
  useEffect(() => {
    const onPopState = () => {
      const pane = paneFromSearch(window.location.search)
      if (!pane) { onClose(); return }
      if (isOpen(pane)) return
      onOpen(pane)
    }
    window.addEventListener('popstate', onPopState)
    return () => window.removeEventListener('popstate', onPopState)
  }, [onOpen, onClose, isOpen])

  /**
   * Record that `pane` is now open, `openBefore` having been open until now.
   * From the list that is a new step; between chats it stands in for the
   * current one, so Back always means the list.
   */
  const enter = useCallback((pane: string, openBefore: string | null) => {
    const url = paneUrl(window.location.pathname, pane, window.location.search)
    if (historyAction(openBefore) === 'push') {
      window.history.pushState({ cirqlePane: true, cirqlePage: PAGE } satisfies PaneState, '', url)
    } else {
      // ownPaneState, not window.history.state: see there. Next's router must hear of this.
      window.history.replaceState(ownPaneState(window.history.state), '', url)
    }
  }, [])

  /**
   * The page's own Back. Where `enter` added a step, undo it, so the page and
   * the browser agree and no dead step is left to press Back through twice.
   * Where it did not — a chat opened straight from a notification or a shared
   * link, or a step left by an earlier load of the page — tidy the address in
   * place and close the pane here, so Back never leaves the app.
   */
  const leave = useCallback(() => {
    if (stepAddedHere(window.history.state, PAGE)) { window.history.back(); return }
    window.history.replaceState(null, '', paneUrl(window.location.pathname, null, window.location.search))
    onClose()
  }, [onClose])

  /** The pane closed on its own — the chat was deleted or left. Tidy the address. */
  const dropFromAddress = useCallback(() => {
    window.history.replaceState(ownPaneState(window.history.state), '', paneUrl(window.location.pathname, null, window.location.search))
  }, [])

  /** The address named another chat and was not followed: make it name the open one again. */
  const keep = useCallback((pane: string) => {
    window.history.replaceState(ownPaneState(window.history.state), '', paneUrl(window.location.pathname, pane, window.location.search))
  }, [])

  // One object for as long as the callbacks hold, so callers may depend on it.
  return useMemo(() => ({ enter, leave, dropFromAddress, keep }), [enter, leave, dropFromAddress, keep])
}
