import 'reflect-metadata'

import Database from 'better-sqlite3'
import { readFileSync } from 'fs'
import { join } from 'path'
import { jest } from '@jest/globals'

import { DatabaseManager } from '../../persistence/DatabaseManager'
import { JobDashboardSettingsService, geocodePlan } from '../JobDashboardSettingsService'
import { operationsRegisterService } from '../OperationsRegisterService'

const ORG = 'org-sgk'
const migration = (file: string) => readFileSync(join(process.cwd(), 'migrations', file), 'utf8')

describe('job map geocoding', () => {
  it('plans searches without the store number or postcode, limited to GB', () => {
    const plan = geocodePlan('2153 Lidl Ashby-de-la-Zouch, Resolution Road, Ashby-de-la-Zouch, LE65 1HW')
    expect(plan.countryCode).toBe('gb')
    expect(plan.postcode).toBe('LE65 1HW')
    expect(plan.outcode).toBe('LE65')
    expect(plan.queries).toContain('Resolution Road, Ashby-de-la-Zouch')
    expect(plan.queries.join(' ')).not.toMatch(/2153|LE65/)

    expect(geocodePlan('1007 - Great Bridge, Great Bridge Road, Tipton, DY4 7HQ').queries[0]).toBe(
      'Great Bridge, Great Bridge Road, Tipton',
    )
    expect(geocodePlan('Lidl, Pasteur Road, Great Yarmouth, NR31 ODW').postcode).toBe('NR31 0DW')
  })

  describe('placing today’s jobs', () => {
    let db: Database.Database
    const restores: Array<{ mockRestore: () => void }> = []
    const answers: Record<string, unknown> = {}
    const asked: string[] = []

    const job = (runId: string, location: string) => ({
      runId,
      reference: runId,
      description: 'Door repair',
      location,
      category: 'scheduled',
      scheduledDate: new Date().toISOString(),
    })

    beforeEach(() => {
      db = new Database(':memory:')
      db.exec(migration('159_job_dashboard_settings.sql'))
      db.exec(migration('162_regeocode_job_locations.sql'))
      restores.push(jest.spyOn(DatabaseManager, 'getDatabase').mockReturnValue(db))
      restores.push(
        jest.spyOn(globalThis, 'fetch').mockImplementation(async (input: any) => {
          const url = new URL(String(input))
          const key = url.hostname === 'api.postcodes.io' ? url.pathname : `osm:${url.searchParams.get('q')}`
          asked.push(key)
          const body = answers[key]
          return new Response(JSON.stringify(body ?? (key.startsWith('osm:') ? [] : { status: 404 })), {
            status: body || key.startsWith('osm:') ? 200 : 404,
          })
        }),
      )
    })

    afterEach(() => {
      while (restores.length) restores.pop()!.mockRestore()
      for (const key of Object.keys(answers)) delete answers[key]
      asked.length = 0
      db.close()
    })

    it('uses the postcode, a retired postcode, a street only inside the postcode area, then the district', async () => {
      restores.push(
        jest
          .spyOn(operationsRegisterService, 'listJobs')
          .mockReturnValue([
            job('exact', '1151 - Blackheath, Oldbury Road, Blackheath, B65 0LG'),
            job('retired', '1804 Lidl Colchester, St Andrews Avenue, CO4 3BG'),
            job('district', '1712 - BOU - West Howe, Ringwood Road, BH11 9ZZ'),
          ] as any),
      )
      answers['/postcodes/B650LG'] = { result: { latitude: 52.4766, longitude: -2.0366 } }
      answers['/terminated_postcodes/CO43BG'] = { result: { latitude: 51.892, longitude: 0.9187 } }
      answers['/outcodes/BH11'] = { result: { latitude: 50.76, longitude: -1.92 } }
      // A Ringwood Road in London is a different street from the Bournemouth store's.
      answers['osm:Ringwood Road'] = [{ lat: '51.57', lon: '-0.01' }]

      const map = await new JobDashboardSettingsService().geocodeTodayJobs(ORG, true)
      const placed = Object.fromEntries(map.jobs.map((entry) => [entry.runId, entry]))

      expect(placed.exact).toMatchObject({ latitude: 52.4766, longitude: -2.0366 })
      expect(placed.exact.approximate).toBeUndefined()
      expect(placed.retired).toMatchObject({ latitude: 51.892, longitude: 0.9187 })
      expect(placed.district).toMatchObject({ latitude: 50.76, longitude: -1.92, approximate: true })
      expect(asked).not.toContain('osm:Oldbury Road, Blackheath')
      expect(map.pendingLocations).toBe(0)
    }, 20000)

    it('names a UK photo from its postcode and a photo elsewhere from the street', async () => {
      answers['/postcodes'] = {
        result: [{ postcode: 'DE73 5UA', parish: 'Chellaston', admin_district: 'Derby' }],
      }
      const uk = await new JobDashboardSettingsService().nameActivityPlaces(true, {
        points: [{ latitude: 52.8673, longitude: -1.4384 }],
      })
      expect(uk.places[0].name).toBe('Chellaston, Derby, DE73 5UA')
      expect(asked.some((key) => key.startsWith('osm:'))).toBe(false)

      asked.length = 0
      answers['/postcodes'] = { result: [] }
      answers['osm:null'] = {
        address: { road: 'Patrice Lumumba Street', suburb: 'Braeside', city: 'Harare' },
      }
      const elsewhere = await new JobDashboardSettingsService().nameActivityPlaces(true, {
        points: [{ latitude: -17.8292, longitude: 31.0522 }],
      })
      expect(elsewhere.places[0].name).toBe('Patrice Lumumba Street, Braeside, Harare')
    }, 20000)

    it('places the written site from its postcode when the phone shared no location', async () => {
      answers['/postcodes/DE731UD'] = { result: { latitude: 52.867, longitude: -1.438 } }
      const named = await new JobDashboardSettingsService().nameActivityPlaces(true, {
        address: '1606 - DER Chellaston, Swarkstone Road, Derby, DE73 1UD',
      })
      expect(named.places).toEqual([])
      expect(named.site).toMatchObject({
        latitude: 52.867,
        longitude: -1.438,
        name: '1606 - DER Chellaston, Swarkstone Road, Derby, DE73 1UD',
      })
      expect(named.site?.approximate).toBeUndefined()
      await expect(new JobDashboardSettingsService().nameActivityPlaces(false, { address: 'DE73 1UD' })).rejects.toThrow(
        /Confirm sharing/,
      )
    })

    it('says whether a phone is at the chosen site, and never calls a rough site a match', async () => {
      const service = new JobDashboardSettingsService()
      answers['/postcodes/DE731UD'] = { result: { latitude: 52.867, longitude: -1.438 } }
      const address = '1606 - DER Chellaston, Swarkstone Road, Derby, DE73 1UD'

      const near = await service.checkSite(ORG, { address, latitude: 52.8672, longitude: -1.4381, accuracy: 20 })
      expect(near).toMatchObject({ found: true, atSite: true })
      expect(near.distanceMeters).toBeLessThan(40)

      const far = await service.checkSite(ORG, { address, latitude: 52.9, longitude: -1.5, accuracy: 20 })
      expect(far).toMatchObject({ found: true, atSite: false })
      expect(far.distanceMeters).toBeGreaterThan(5000)

      // A weak reading (800 m error) widens what counts as on site.
      const weak = await service.checkSite(ORG, { address, latitude: 52.872, longitude: -1.438, accuracy: 800 })
      expect(weak.atSite).toBe(true)

      answers['/outcodes/BH11'] = { result: { latitude: 50.76, longitude: -1.92 } }
      const rough = await service.checkSite(ORG, {
        address: '1712 - BOU - West Howe, Ringwood Road, BH11 9ZZ',
        latitude: 50.76,
        longitude: -1.92,
      })
      expect(rough).toMatchObject({ found: true, approximate: true, atSite: false })

      const unknown = await service.checkSite(ORG, { address: 'Nowhere Lane', latitude: 52.8, longitude: -1.4 })
      expect(unknown.found).toBe(false)
      await expect(service.checkSite(ORG, { address: '', latitude: 52, longitude: -1 })).rejects.toThrow(/Choose the site/)
      await expect(service.checkSite(ORG, { address, latitude: Number.NaN, longitude: -1 })).rejects.toThrow(/location/)
    }, 20000)
  })
})
