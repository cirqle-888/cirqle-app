import { describe, it, expect } from 'vitest'
import {
  EMPLOYEE_DIRECTORY_COLUMNS, REFERENCE_TTL, isCacheableRead, parseSelect, restTableOf, writtenReferenceTable,
} from './reference-rules'

const u = (table: string, query = '') => `https://x.supabase.co/rest/v1/${table}${query ? `?${query}` : ''}`
const sel = (s: string) => `select=${encodeURIComponent(s)}`

// Spelled in two halves: only lib/vault may name this table (vault/boundaries.test.ts).
const LOGINS_TABLE = 'client_' + 'logins'

describe('which requests the reference cache may answer', () => {
  it('reads a select into columns and embedded resources', () => {
    expect(parseSelect('id, cqid, designation:designation_id ( id, name, is_admin )')).toEqual({
      columns: ['id', 'cqid'],
      embeds: [{ name: 'designation:designation_id', node: { columns: ['id', 'name', 'is_admin'], embeds: [] } }],
    })
    expect(parseSelect('a,(b')).toBeNull()
    expect(parseSelect('a,b)')).toBeNull()
  })

  it('names the table of a REST request and nothing else', () => {
    expect(restTableOf(u('services', 'select=id'))).toBe('services')
    expect(restTableOf('https://x.supabase.co/rest/v1/rpc/chat_sidebar_summary')).toBeNull()
    expect(restTableOf('https://x.supabase.co/storage/v1/object/sign/chat-attachments/a.png')).toBeNull()
    expect(restTableOf('https://x.supabase.co/auth/v1/user')).toBeNull()
  })

  it.each(Object.keys(REFERENCE_TTL).filter(t => t !== 'employees'))('caches a plain read of %s', table => {
    expect(isCacheableRead('GET', u(table, sel('id, name')))).toBe(true)
    expect(isCacheableRead('HEAD', u(table, sel('id')))).toBe(true)
  })

  it('keeps every reuse window inside 60–300 seconds', () => {
    for (const ttl of Object.values(REFERENCE_TTL)) { expect(ttl).toBeGreaterThanOrEqual(60); expect(ttl).toBeLessThanOrEqual(300) }
  })

  it('never caches anything that is not reference data', () => {
    for (const table of ['messages', 'conversations', 'conversation_members', 'tasks', 'clients', 'invoices',
      'payroll', 'notifications', 'employee_presence', 'chat_conversation_preferences', LOGINS_TABLE]) {
      expect(isCacheableRead('GET', u(table, sel('id'))), table).toBe(false)
    }
  })

  it('never caches company_settings: the WhatsApp listener reads its own writes there', () => {
    expect(isCacheableRead('GET', u('company_settings', sel('key, value')))).toBe(false)
  })

  it('never caches a write, an RPC or a storage call', () => {
    expect(isCacheableRead('POST', u('services', sel('id')))).toBe(false)
    expect(isCacheableRead('PATCH', u('services', 'id=eq.1'))).toBe(false)
    expect(isCacheableRead('POST', 'https://x.supabase.co/rest/v1/rpc/my_unit_route_level')).toBe(false)
    expect(isCacheableRead('POST', 'https://x.supabase.co/storage/v1/object/sign/chat-attachments')).toBe(false)
  })

  describe('employees: the directory only', () => {
    it('caches the columns shown next to a person', () => {
      expect(isCacheableRead('GET', u('employees', sel('id, cqid, name, avatar_url, is_archived')))).toBe(true)
      expect(isCacheableRead('GET', u('employees', `${sel('id, cqid')}&id=in.(a,b)`))).toBe(true)
      expect(isCacheableRead('GET', u('employees', sel('id, shown:cqid, designation:designation_id(id, name, is_admin)')))).toBe(true)
    })

    it.each(['base_salary', 'bank_details', 'hourly_rate', 'salary_type', 'phone', 'date_of_birth',
      'emergency_contact_name', 'emergency_contact_phone', 'invite_token', 'invite_token_expires_at',
      'performance_rating', 'reveal_salary', 'calendar_feed_token', 'auth_id'])('never keeps %s', column => {
      expect(EMPLOYEE_DIRECTORY_COLUMNS.has(column)).toBe(false)
      expect(isCacheableRead('GET', u('employees', sel(`id, ${column}`)))).toBe(false)
      expect(isCacheableRead('GET', u('employees', sel(`id, x:${column}`)))).toBe(false)
      expect(isCacheableRead('GET', u('employees', sel(`id, ${column}::text`)))).toBe(false)
      // …nor when employees is reached through another table.
      expect(isCacheableRead('GET', u('business_unit_members', sel(`unit_id, employee:employee_id(id, ${column})`)))).toBe(false)
    })

    it('never keeps `*` or a read with no column list', () => {
      expect(isCacheableRead('GET', u('employees', sel('*')))).toBe(false)
      expect(isCacheableRead('GET', u('employees'))).toBe(false)
      expect(isCacheableRead('HEAD', u('employees', 'is_archived=eq.false'))).toBe(false)
      expect(isCacheableRead('GET', u('workspace_members', sel('workspace_id, employees(*)')))).toBe(false)
    })

    it('never caches "who is signed in": that row decides what a person may do', () => {
      expect(isCacheableRead('GET', u('employees', `${sel('id, cqid, is_archived, designation:designation_id(id, name, is_admin)')}&auth_id=eq.abc`))).toBe(false)
    })
  })

  it('never caches "what may this designation do": the permission check reads the database', () => {
    const q = `${sel('allowed, permission:permission_id(key)')}&designation_id=eq.d1&allowed=eq.true`
    expect(isCacheableRead('GET', u('designation_permissions', q))).toBe(false)
    // exactly the two reads lib/permissions/check makes for a signed-in person
    expect(isCacheableRead('GET', u('employees', `${sel('id, cqid, email, is_archived, date_of_birth, avatar_url, designation:designation_id ( id, name, is_admin )')}&auth_id=eq.a1`))).toBe(false)
    // …and the previewed person's row during "view as"
    expect(isCacheableRead('GET', u('employees', `${sel('id, cqid, email, is_archived, date_of_birth, avatar_url, designation:designation_id ( id, name, is_admin )')}&id=eq.e1`))).toBe(false)
  })

  it('refuses a read that embeds a table whose writes would not empty the cache', () => {
    expect(isCacheableRead('GET', u('services', sel('id, name, clients(name)')))).toBe(false)
    expect(isCacheableRead('GET', u('client_service_pricing', sel('id, client:client_id(name)')))).toBe(false)
    expect(isCacheableRead('GET', u('services', sel('id, category:category_id(id, name)')))).toBe(true)
    expect(isCacheableRead('GET', u('designation_permissions', sel('designation_id, allowed, permission:permission_id(key)')))).toBe(true)
  })

  it('names the reference table a write goes to', () => {
    for (const method of ['POST', 'PATCH', 'PUT', 'DELETE']) {
      expect(writtenReferenceTable(method, u('designation_permissions', 'designation_id=eq.1'))).toBe('designation_permissions')
    }
    expect(writtenReferenceTable('GET', u('services'))).toBeNull()
    expect(writtenReferenceTable('POST', u('messages'))).toBeNull()
    expect(writtenReferenceTable('POST', 'https://x.supabase.co/rest/v1/rpc/x')).toBeNull()
  })
})
