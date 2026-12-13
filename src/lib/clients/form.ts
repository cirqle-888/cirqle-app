/**
 * What a client edit form may write to `clients`: an ALLOW-list.
 *
 * Forms are seeded by spreading a client row that was loaded for DISPLAY, so
 * the payload carries embedded relations, identity, timestamps, draft state,
 * partner attribution, `is_active` and JSON columns such as `integrations`.
 * None of those belong to this form:
 *
 *  - partner attribution (`business_partner_id`, `partner_since`) is changed on
 *    the Partners page, behind partners.edit;
 *  - draft state, archive (`is_active`) and integrations have their own actions;
 *  - writing a stale copy back would undo someone else's change.
 *
 * So only the fields the forms actually edit pass. A new form field needs
 * adding here — the test pins the list.
 */
export const CLIENT_FORM_FIELDS = [
  'name',
  'code',
  'contact_name',
  'email',
  'phone',
  'address',
  'country',
  'default_currency',
  'gstin',
  'billing_cycle',
  'billing_day',
  'department_id',
] as const

/**
 * The writable part of a client form. `creating` also lets `is_active` through,
 * so a new client can start active; an edit never changes it (archive/restore do).
 */
export function sanitizeClientForm(
  form: Record<string, unknown>,
  opts: { creating?: boolean } = {},
): Record<string, unknown> {
  const allowed = new Set<string>(CLIENT_FORM_FIELDS)
  if (opts.creating) allowed.add('is_active')
  return Object.fromEntries(Object.entries(form).filter(([key]) => allowed.has(key)))
}

/**
 * Only the fields the user changed since the form was opened. Sending just
 * these means a save cannot write back a value someone else changed meanwhile.
 */
export function changedClientFields(
  form: Record<string, unknown>,
  original: Record<string, unknown>,
): Record<string, unknown> {
  return Object.fromEntries(Object.entries(form).filter(([key, value]) => (original[key] ?? null) !== (value ?? null)))
}
