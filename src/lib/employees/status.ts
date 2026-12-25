/**
 * One answer to "is this person working with us, and can they sign in?".
 *
 * Settings used to call anyone not archived "Active" and anyone with an
 * auth_id "Has access". Both are wrong in real cases: an inactive person who is
 * not archived is not active, and a linked account on an archived person is
 * blocked, not "access". Every screen that shows a status reads it from here.
 *
 * Inputs are the persisted columns only. Nothing here proves attendance or
 * that someone signed in recently: there is no reliable last-sign-in value, so
 * none is shown.
 */

export type Employment = 'active' | 'inactive' | 'archived' | 'unknown'

export type AppAccess =
  | 'no_login'        // no account and no invitation: intentional for some staff
  | 'invite_pending'  // an unexpired invitation exists
  | 'invite_expired'  // an invitation exists but has expired
  | 'registered'      // a linked account that is allowed to sign in
  | 'disabled'        // a linked account that is blocked (archived)
  | 'needs_attention' // the stored state contradicts itself

export interface StatusInput {
  is_active: boolean | null | undefined
  is_archived: boolean | null | undefined
  /** True when auth_id is set. The id itself never reaches the browser. */
  has_account: boolean
  /** True when invite_token is set. The token itself never reaches the browser. */
  has_invite: boolean
  invite_expires_at: string | null | undefined
  registered_at: string | null | undefined
}

export interface ResolvedStatus {
  employment: Employment
  access: AppAccess
  /** Plain-language reasons behind `needs_attention`, and other warnings. */
  warnings: string[]
}

export function resolveEmployeeStatus(s: StatusInput, now: Date = new Date()): ResolvedStatus {
  const warnings: string[] = []

  let employment: Employment
  if (s.is_archived === true) employment = 'archived'
  else if (s.is_active === false) employment = 'inactive'
  else if (s.is_active === true) employment = 'active'
  else employment = 'unknown'

  const expiry = s.invite_expires_at ? Date.parse(s.invite_expires_at) : NaN
  const inviteLive = s.has_invite && Number.isFinite(expiry) && expiry > now.getTime()

  let access: AppAccess
  if (employment === 'archived') {
    if (s.has_account) access = 'disabled'
    else if (s.has_invite) {
      access = 'needs_attention'
      warnings.push(inviteLive
        ? 'Archived, but an invitation link still works. Revoke it.'
        : 'Archived, with an old invitation still stored.')
    } else access = 'no_login'
  } else if (s.has_account) {
    access = 'registered'
    if (employment === 'inactive') {
      access = 'needs_attention'
      warnings.push('Marked inactive, but the account can still sign in.')
    }
    if (s.has_invite) warnings.push('Registered, but an unused invitation is still stored.')
  } else if (s.has_invite) {
    access = inviteLive ? 'invite_pending' : 'invite_expired'
  } else {
    access = 'no_login'
    if (s.registered_at) {
      access = 'needs_attention'
      warnings.push('Registered once, but no account is linked now.')
    }
  }

  if (employment === 'unknown') warnings.push('Working status is not set.')
  return { employment, access, warnings }
}

export const EMPLOYMENT_LABEL: Record<Employment, string> = {
  active: 'Active',
  inactive: 'Inactive',
  archived: 'Archived',
  unknown: 'Status not set',
}

export const ACCESS_LABEL: Record<AppAccess, string> = {
  no_login: 'No login',
  invite_pending: 'Invite pending',
  invite_expired: 'Invite expired',
  registered: 'Registered',
  disabled: 'Sign-in blocked',
  needs_attention: 'Needs attention',
}

/** Tone for the small text-backed status pill. */
export type Tone = 'good' | 'neutral' | 'warn' | 'bad'

export const EMPLOYMENT_TONE: Record<Employment, Tone> = {
  active: 'good', inactive: 'neutral', archived: 'neutral', unknown: 'warn',
}

export const ACCESS_TONE: Record<AppAccess, Tone> = {
  no_login: 'neutral', invite_pending: 'neutral', invite_expired: 'warn',
  registered: 'good', disabled: 'neutral', needs_attention: 'bad',
}
