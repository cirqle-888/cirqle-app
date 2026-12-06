/**
 * Make typed search text safe to put inside a PostgREST filter string, such as
 * `.or(\`name.ilike.%${term}%,code.ilike.%${term}%\`)`.
 *
 * In that string a comma starts another condition and a parenthesis opens a
 * group, so raw text can add its own filters on columns the search was never
 * meant to touch (`zz%,base_salary.gte.50000,cqid.ilike.%zz`). On the
 * service-role client nothing else stops that.
 *
 *  - `, ( ) " \` and control characters become a space: they are the filter
 *    syntax and its quoting.
 *  - `%` and `*` (PostgREST reads `*` as `%`) become `_`, the one-character
 *    wildcard: "50% off" still finds "50% off", but the text can no longer
 *    match across any distance.
 *  - `_` is left as it is. It also matches exactly one character, so
 *    `first_last@example.com` still finds that address, and it cannot add a
 *    condition or name a column.
 *
 * Spaces are collapsed and the result is capped (80 characters by default).
 * Returns '' when nothing searchable is left: skip the query in that case.
 */
export function safeSearchTerm(input: unknown, maxLength = 80): string {
  if (typeof input !== 'string') return ''
  return input
    .replace(/[\u0000-\u001f\u007f,()"\\]/g, ' ')
    .replace(/[%*]/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLength)
    .trim()
}
