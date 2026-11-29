/**
 * "View as" is read-only. What a refused write says, in one place, so every
 * refusal (the shared guards, a check written by hand, the browser client)
 * reads the same. Safe to import from browser code: no server imports.
 */
export const PREVIEW_READ_ONLY = 'Preview is read-only. Exit preview to make changes.'

/** For an action that checks sign-in by hand: `if (me.isViewAs) return PREVIEW_REFUSAL`. */
export const PREVIEW_REFUSAL = { ok: false as const, error: PREVIEW_READ_ONLY }
