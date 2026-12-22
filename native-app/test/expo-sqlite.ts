import { DatabaseSync, type SQLInputValue } from 'node:sqlite'

/** The part of expo-sqlite the app uses, over Node's SQLite, in memory. */
let next: DatabaseSync | null = null
/** The next app start opens this database (an older version's, or the same phone again). */
export const useDatabase = (d: DatabaseSync) => { next = d }

export function openDatabaseSync() {
  const db = next ?? new DatabaseSync(':memory:')
  next = null
  return {
    execSync: (sql: string) => { db.exec(sql) },
    runSync: (sql: string, ...v: SQLInputValue[]) => { db.prepare(sql).run(...v) },
    getAllSync: (sql: string, ...v: SQLInputValue[]) => db.prepare(sql).all(...v),
    getFirstSync: (sql: string, ...v: SQLInputValue[]) => db.prepare(sql).get(...v) ?? null,
    withTransactionSync: (work: () => void) => {
      db.exec('BEGIN')
      try { work(); db.exec('COMMIT') } catch (e) { db.exec('ROLLBACK'); throw e }
    },
  }
}
