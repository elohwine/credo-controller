import 'reflect-metadata'

import { createHash } from 'crypto'
import Database from 'better-sqlite3'
import { jest } from '@jest/globals'

import { DatabaseManager } from '../../persistence/DatabaseManager'
import { jobDashboardSettingsService } from '../JobDashboardSettingsService'

const { FieldExecutionActions } = await import('../workflow/actions/FieldExecutionActions')

const ORG = 'org-sgk'
/** This machine's location when the check was written (Harare). */
const HERE = { lat: -17.8216, lng: 31.0492 }
const SITE = 'Current location, Harare'

function locationKey(location: string): string {
  return createHash('sha256').update(location.trim().replace(/\s+/g, ' ').toLowerCase()).digest('hex')
}

describe('Arrival against a site set from the current location', () => {
  let db: Database.Database

  function placeSite(status: 'found' | 'approximate', latitude: number, longitude: number) {
    db.prepare(
      `INSERT OR REPLACE INTO job_map_geocodes (org_tenant_id, location_key, latitude, longitude, status, updated_at)
       VALUES (?, ?, ?, ?, ?, CURRENT_TIMESTAMP)`,
    ).run(ORG, locationKey(SITE), latitude, longitude, status)
  }

  function addArrivalJob() {
    db.prepare(
      `INSERT INTO workflow_runs (id, workflow_id, tenant_id, status, input, output, created_at)
       VALUES ('RUN-ARRIVE', 'tpl-fept-field-execution-org', ?, 'paused', ?, ?, '2026-12-04T08:00:00Z')`,
    ).run(
      ORG,
      JSON.stringify({ reference: 'FR-HERE', location: SITE }),
      JSON.stringify({ pauseReason: 'await_arrival', assignment: { assigneeId: 'user-farai' } }),
    )
  }

  const confirm = (gps: { lat: number; lng: number; accuracy?: number }) =>
    FieldExecutionActions.prepareResume('RUN-ARRIVE', {
      arrival: { gps, site: { name: 'Here', address: SITE } },
    })

  beforeEach(() => {
    db = new Database(':memory:')
    db.exec(`
      CREATE TABLE workflow_runs (
        id TEXT PRIMARY KEY, workflow_id TEXT, tenant_id TEXT, status TEXT, input TEXT, output TEXT, error TEXT,
        trigger_type TEXT, trigger_ref TEXT, actions_snapshot TEXT, current_step INTEGER, total_steps INTEGER,
        started_at TEXT, completed_at TEXT, created_at TEXT
      );
      CREATE TABLE job_map_geocodes (
        org_tenant_id TEXT NOT NULL, location_key TEXT NOT NULL, latitude REAL, longitude REAL,
        status TEXT NOT NULL, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (org_tenant_id, location_key)
      );
    `)
    jest.spyOn(DatabaseManager, 'getDatabase').mockReturnValue(db)
    addArrivalJob()
  })

  afterEach(() => {
    jest.restoreAllMocks()
    db.close()
  })

  it('lets the worker confirm when the phone is at the site that was set from this location', async () => {
    placeSite('found', HERE.lat, HERE.lng)
    await expect(confirm({ ...HERE, accuracy: 25 })).resolves.toBeUndefined()
  })

  it('lets a coarse reading proceed when it still covers the site', async () => {
    placeSite('found', HERE.lat, HERE.lng)
    // About 400 m north. A 20 m reading is too far; a coarse reading covers it.
    await expect(confirm({ lat: HERE.lat + 0.004, lng: HERE.lng, accuracy: 20 })).rejects.toThrow(/not at the site/)
    await expect(confirm({ lat: HERE.lat + 0.004, lng: HERE.lng, accuracy: 800 })).resolves.toBeUndefined()
  })

  it('says how far the phone is from the site and what else the worker can do', async () => {
    placeSite('found', HERE.lat, HERE.lng)
    await expect(confirm({ lat: HERE.lat + 0.004, lng: HERE.lng, accuracy: 20 })).rejects.toThrow(
      new RegExp(`This phone is 4\\d\\d m from ${SITE}\\..*enter the site code`),
    )
    await expect(confirm({ lat: HERE.lat + 0.03, lng: HERE.lng, accuracy: 20 })).rejects.toThrow(/This phone is 3\.\d km from/)
  })

  it('lets an approximate site proceed even when the pin is only the area, not the door', async () => {
    placeSite('approximate', HERE.lat, HERE.lng)
    await expect(confirm({ lat: -17.9, lng: 31.1, accuracy: 30 })).resolves.toBeUndefined()
    const check = await jobDashboardSettingsService.checkSite(ORG, {
      address: SITE,
      latitude: HERE.lat,
      longitude: HERE.lng,
      accuracy: 40,
    })
    expect(check).toMatchObject({ found: true, approximate: true, atSite: false })
  })

  it('does not stop the job when the map could not place the site', async () => {
    db.prepare(
      `INSERT INTO job_map_geocodes (org_tenant_id, location_key, latitude, longitude, status, updated_at)
       VALUES (?, ?, NULL, NULL, 'not_found', CURRENT_TIMESTAMP)`,
    ).run(ORG, locationKey(SITE))
    await expect(confirm(HERE)).resolves.toBeUndefined()
  })
})
