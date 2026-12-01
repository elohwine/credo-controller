/**
 * Clears one organisation's jobs from before a day. Dry run unless --apply is given.
 *
 *   npx ts-node --transpile-only scripts/purgeJobsBefore.ts --org <tenant> --before 2026-12-01
 *   npx ts-node --transpile-only scripts/purgeJobsBefore.ts --org <tenant> --before 2026-12-01 --apply
 *
 * --apply copies the database file first, then removes the rows. People, stores, vans, settings
 * and the mailbox sign-in are kept. The same day is refused the second time.
 */
import { copyFileSync, mkdirSync } from 'fs'
import { dirname, join } from 'path'

import Database from 'better-sqlite3'

import { purgeJobsBefore } from '../src/services/JobDataPurgeService'

function arg(name: string): string {
  const index = process.argv.indexOf(name)
  return index >= 0 ? String(process.argv[index + 1] || '') : ''
}

const org = arg('--org') || process.env.PURGE_ORG_TENANT_ID || process.env.MICROSOFT_GRAPH_ORG_TENANT_ID || ''
const before = arg('--before') || process.env.PURGE_JOBS_BEFORE || ''
const apply = process.argv.includes('--apply')
const dbPath = process.env.PERSISTENCE_DB_PATH || join(process.cwd(), 'data', 'persistence.db')

if (apply) {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  const backup = join(dirname(dbPath), 'backups', `persistence-before-jobs-purge-${stamp}.db`)
  mkdirSync(dirname(backup), { recursive: true })
  copyFileSync(dbPath, backup)
  console.log(`Backup copied to ${backup}`)
}

const db = new Database(dbPath)
const result = purgeJobsBefore(db, { orgTenantId: org, before, apply })
db.close()

console.log(result.alreadyDone ? `Already cleared jobs before ${before} for this organisation.` : apply ? 'Removed:' : 'Would remove:')
for (const [name, rows] of Object.entries(result.counts)) {
  if (rows) console.log(`  ${name}: ${rows}`)
}
if (!apply && !result.alreadyDone) console.log('Nothing was removed. Run again with --apply to remove these rows.')
