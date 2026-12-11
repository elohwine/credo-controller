import 'reflect-metadata'

import Database from 'better-sqlite3'
import { readFileSync } from 'fs'
import { join } from 'path'
import { jest } from '@jest/globals'

import { DatabaseManager } from '../../persistence/DatabaseManager'
import { jobIntakeRepository } from '../../persistence/JobIntakeRepository'
import { materialsFromText, readLidlCommissionOrder, readLidlPurchaseOrder } from '../integrations/poDocumentReader'

const SIGNAGE_PO = [
  'Order No.: 624970001',
  'Contact: Carly Upton Phone: 01215027009',
  'Delivery Address Lidl Store',
  'Uttoxeter New Rd, DE22 3NL Derby',
  'Warehouse No. GB2007',
  'Fault No. 132808099',
  'Type Signage',
  'Model Informative signage (signs, vinyls etc.)',
  'Manufacturer',
  'Problem Type Damaged',
  'Order Info Replace damaged entrance sign, 2 x vinyl graphics and 4 fixing screws. Please attend the store and check the lighting.',
  'Operational Costs - Signage Repair Only',
  'Lidl hereby order your services at the below detailed store as per our agreed contracted rate.',
].join('\n')

describe('what a purchase order says the job is and needs', () => {
  it('keeps the Type and Model of a Lidl order, and reads the materials from the Order Info', () => {
    const read = readLidlPurchaseOrder(SIGNAGE_PO, '31341999_GB2007.pdf')
    expect(read?.jobType).toBe('Signage')
    expect(read?.jobModel).toBe('Informative signage (signs, vinyls etc.)')
    expect(read?.problemType).toBe('Damaged')
    expect(read?.scopeNote).toBe('Signage Repair Only')
    expect(read?.instructions).toMatch(/^Replace damaged entrance sign/)
    // The description (the fault) is read exactly as before.
    expect(read?.description).toMatch(/^Replace damaged entrance sign/)
    expect(read?.requiredMaterials).toEqual([
      { text: 'Replace damaged entrance sign' },
      { text: '2 x vinyl graphics', quantity: '2' },
      { text: '4 fixing screws', quantity: '4' },
    ])
  })

  it('leaves out the placeholders a form prints and lists nothing when no material is named', () => {
    const read = readLidlPurchaseOrder(
      'Order No.: 624957433\nWarehouse No. GB0690\nType Furniture\nModel\nProblem Type Description in BO required\nOrder Info tap is dripping',
      'po.pdf',
    )
    expect(read?.jobType).toBe('Furniture')
    expect(read?.jobModel).toBeUndefined()
    expect(read?.problemType).toBeUndefined()
    expect(read?.requiredMaterials).toEqual([])
  })

  it('reads the model and problem type of the later layout', () => {
    const read = readLidlCommissionOrder(
      [
        'PURCHASE ORDER',
        'Order 2002839641 from 02.12.2026 QR code scanning by Lidl',
        'Problem type',
        'Mechanical damage',
        'Model: Furniture - Various',
        'GB1357',
        "Queen's Road",
        'CV11 5LD Nuneaton',
        'United Kingdom',
        '01.01.2027',
        'Description To remove x2 boxes of drop poles from top of chillers - remove from site and scrap',
        'To fix the damaged bakery side panel',
        'email sent to the office',
      ].join('\n'),
      'PO2002839641.PDF',
    )
    expect(read?.jobModel).toBe('Furniture - Various')
    expect(read?.problemType).toBe('Mechanical damage')
    expect(read?.instructions).toMatch(/bakery side panel/)
  })

  it('does not ask for materials to take something away or to look at it', () => {
    expect(materialsFromText('Remove the old sign and scrap it. Attend the store and check the vinyl.')).toEqual([])
    expect(materialsFromText('Supply and fit a new sign')).toEqual([{ text: 'fit a new sign' }])
    expect(materialsFromText('')).toEqual([])
  })
})

describe('the job brief on a job', () => {
  const ORG = 'org-sgk'
  let db: Database.Database
  const migration = (file: string) => readFileSync(join(process.cwd(), 'migrations', file), 'utf-8')

  beforeEach(() => {
    db = new Database(':memory:')
    db.exec(`CREATE TABLE workflow_runs (
      id TEXT PRIMARY KEY, workflow_id TEXT, tenant_id TEXT, status TEXT, input TEXT, output TEXT, created_at TEXT, completed_at TEXT
    )`)
    db.exec(migration('129_job_intake.sql'))
    db.exec(migration('180_po_qr_code.sql'))
    db.exec(migration('184_intake_files_in_store.sql'))
    db.exec('ALTER TABLE job_intakes ADD COLUMN dedupe_key TEXT; ALTER TABLE job_intakes ADD COLUMN duplicate_of TEXT')
    db.exec('ALTER TABLE job_intakes ADD COLUMN source_conversation_id TEXT')
    jest.spyOn(DatabaseManager, 'getDatabase').mockReturnValue(db)
    db.prepare(
      `INSERT INTO job_intakes (id, tenant_id, created_by, status, payload_json, workflow_run_id)
       VALUES ('INT-1', ?, 'u', 'assigned', ?, 'RUN-1')`,
    ).run(ORG, JSON.stringify({ reference: '624970001', description: 'Replace damaged entrance sign', documentSource: { file: 'a.pdf', kind: 'lidl_po' } }))
    const input = { reference: '624970001', description: 'Replace damaged entrance sign' }
    db.prepare(`INSERT INTO workflow_runs (id, workflow_id, tenant_id, status, input, output) VALUES ('RUN-1', 'w', ?, 'paused', ?, ?)`).run(
      ORG,
      JSON.stringify(input),
      JSON.stringify({ workflowInput: input }),
    )
  })

  afterEach(() => {
    jest.restoreAllMocks()
    db.close()
  })

  const runInput = () => JSON.parse((db.prepare(`SELECT input FROM workflow_runs WHERE id = 'RUN-1'`).get() as any).input)
  const stateInput = () => JSON.parse((db.prepare(`SELECT output FROM workflow_runs WHERE id = 'RUN-1'`).get() as any).output).workflowInput

  it('puts the read order on a job that was opened before, changing nothing else', () => {
    const read = readLidlPurchaseOrder(SIGNAGE_PO, 'a.pdf')!
    expect(jobIntakeRepository.applyBrief(ORG, 'INT-1', read)).toBe(true)
    for (const input of [runInput(), stateInput()]) {
      expect(input).toMatchObject({
        jobType: 'Signage',
        jobModel: 'Informative signage (signs, vinyls etc.)',
        scopeNote: 'Signage Repair Only',
        briefChecked: true,
        description: 'Replace damaged entrance sign',
      })
      expect(input.requiredMaterials).toHaveLength(3)
    }
    // An order with nothing on it still marks the job as read, so it is not read again.
    jobIntakeRepository.applyBrief(ORG, 'INT-1', {})
    expect(runInput().jobType).toBe('Signage')
  })

  it('keeps the office list, and a changed list is not confirmed any more', () => {
    jobIntakeRepository.applyBrief(ORG, 'INT-1', readLidlPurchaseOrder(SIGNAGE_PO, 'a.pdf')!)
    const confirmed = jobIntakeRepository.saveJobBrief(ORG, 'RUN-1', { materialsProvided: true }, 'office-1')
    expect(confirmed.materialsProvided).toMatchObject({ by: 'office-1' })
    expect(runInput().materialsProvided.at).toBeTruthy()

    const edited = jobIntakeRepository.saveJobBrief(ORG, 'RUN-1', {
      requiredMaterials: [{ text: ' Entrance sign 1200x400 ', quantity: '1' }, { text: 'entrance sign 1200x400' }, { text: '' }],
    })
    expect(edited.requiredMaterials).toEqual([{ text: 'Entrance sign 1200x400', quantity: '1' }])
    expect(edited.materialsProvided).toBeNull()
    expect(runInput().materialsProvided).toBeUndefined()
    expect(stateInput().materialsProvided).toBeUndefined()

    // Reading the order again does not put the old list back.
    jobIntakeRepository.applyBrief(ORG, 'INT-1', readLidlPurchaseOrder(SIGNAGE_PO, 'a.pdf')!)
    expect(runInput().requiredMaterials).toEqual([{ text: 'Entrance sign 1200x400', quantity: '1' }])

    expect(jobIntakeRepository.saveJobBrief(ORG, 'RUN-1', { materialsProvided: false }).materialsProvided).toBeNull()
  })

  it('works on a job made by hand and leaves a finished job alone', () => {
    db.prepare(`INSERT INTO workflow_runs (id, workflow_id, tenant_id, status, input, output) VALUES ('RUN-2', 'w', ?, 'paused', '{}', NULL)`).run(ORG)
    const saved = jobIntakeRepository.saveJobBrief(ORG, 'RUN-2', { requiredMaterials: [{ text: '2 x vinyl' }], materialsProvided: true })
    expect(saved.requiredMaterials).toEqual([{ text: '2 x vinyl' }])
    expect(saved.materialsProvided).not.toBeNull()
    db.prepare(`UPDATE workflow_runs SET status = 'completed' WHERE id = 'RUN-2'`).run()
    expect(() => jobIntakeRepository.saveJobBrief(ORG, 'RUN-2', { materialsProvided: false })).toThrow(/finished job/)
  })
})
