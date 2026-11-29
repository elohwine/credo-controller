/**
 * SenseHR's employee and absence reports (CSV) as `ExternalPerson` / `ExternalAbsence`. A live
 * SenseHR link (its Open API: employees, planner, attendance) returns the same shapes, so
 * `HrImportService` does not change when an organisation connects.
 */
import { cleanText, importAmount, importDate, mapColumns, readFile, squash, type ColumnSpec } from '../../utils/importTable'

import type { ExternalAbsence, ExternalBatch, ExternalPerson, PeopleAdapter } from './types'

const WHO: ColumnSpec[] = [
  { key: 'staffNumber', meaning: 'Employee number', aliases: ['employeenumber', 'employeeno', 'payrollnumber', 'payrollno', 'payrollid', 'staffnumber', 'staffno', 'employeeid', 'employeeref', 'employeereference'] },
  { key: 'email', meaning: 'Email', aliases: ['email', 'workemail', 'emailaddress', 'workemailaddress', 'personalemail'] },
  { key: 'firstName', meaning: 'First name', aliases: ['firstname', 'forename', 'givenname', 'firstnames'] },
  { key: 'lastName', meaning: 'Last name', aliases: ['lastname', 'surname', 'familyname'] },
  { key: 'fullName', meaning: 'Name', aliases: ['fullname', 'employee', 'employeename', 'name', 'staffname', 'person'] },
]

const STAFF_COLUMNS: ColumnSpec[] = [
  ...WHO,
  { key: 'phone', meaning: 'Phone', aliases: ['mobile', 'mobilenumber', 'mobilephone', 'phone', 'phonenumber', 'workphone', 'telephone', 'workmobile'] },
  { key: 'jobTitle', meaning: 'Job title', aliases: ['jobtitle', 'role', 'position', 'jobrole'] },
  { key: 'department', meaning: 'Department', aliases: ['department', 'team', 'division', 'location'] },
  { key: 'startDate', meaning: 'Start date', aliases: ['startdate', 'employmentstartdate', 'datejoined', 'joindate', 'joiningdate', 'continuousservicedate', 'continuousemploymentdate'] },
  { key: 'employmentType', meaning: 'Contract type', aliases: ['contracttype', 'employmenttype', 'contract', 'workertype', 'workingpattern'] },
  { key: 'hours', meaning: 'Hours per week', aliases: ['hoursperweek', 'contractedhours', 'weeklyhours', 'workinghours', 'contractedhoursperweek'] },
  { key: 'entitlement', meaning: 'Holiday entitlement', aliases: ['holidayentitlement', 'annualleaveentitlement', 'annualentitlement', 'entitlement', 'holidayallowance', 'allowance', 'entitlementdays', 'annualleaveallowance'] },
  { key: 'carried', meaning: 'Carried over', aliases: ['carriedover', 'carryover', 'holidaycarriedover', 'broughtforward', 'carriedforward'] },
  { key: 'lineManager', meaning: 'Line manager', aliases: ['linemanager', 'manager', 'reportsto', 'linemanagername'] },
  { key: 'endDate', meaning: 'Leaving date', aliases: ['leavingdate', 'enddate', 'terminationdate', 'leavedate', 'employmentenddate'] },
]

const ABSENCE_COLUMNS: ColumnSpec[] = [
  ...WHO,
  { key: 'type', meaning: 'Absence type', aliases: ['absencetype', 'type', 'leavetype', 'category', 'absencecategory', 'reason'] },
  { key: 'start', meaning: 'Start date', aliases: ['startdate', 'from', 'datefrom', 'start', 'firstday'] },
  { key: 'end', meaning: 'End date', aliases: ['enddate', 'to', 'dateto', 'end', 'lastday'] },
  { key: 'days', meaning: 'Days', aliases: ['days', 'duration', 'durationdays', 'totaldays', 'daystaken', 'workingdays'] },
  { key: 'status', meaning: 'Status', aliases: ['status', 'approvalstatus', 'state'] },
  { key: 'notes', meaning: 'Notes', aliases: ['notes', 'comments', 'comment', 'details', 'description'] },
]

/** "Ncube, Farai" or "Farai Ncube". */
export function splitName(full: string): { first: string; last: string } {
  const comma = full.match(/^([^,]+),\s*(.+)$/)
  if (comma) return { first: comma[2].trim(), last: comma[1].trim() }
  const parts = full.split(/\s+/).filter(Boolean)
  return { first: parts.shift() || '', last: parts.join(' ') }
}

function stateOf(status: string): ExternalAbsence['state'] {
  const value = status.toLowerCase()
  if (/declin|reject|refus/.test(value)) return 'declined'
  if (/cancel|withdrawn|deleted/.test(value)) return 'cancelled'
  if (/pending|request|await|waiting/.test(value)) return 'pending'
  return 'approved'
}

function table(content: string, specs: ColumnSpec[]) {
  const file = readFile(content, 'csv')
  const { mapped, ignored } = mapColumns(file.headers, specs)
  const understood = Object.entries(mapped).flatMap(([key, headers]) =>
    headers.map((column) => ({ column, meaning: specs.find((spec) => spec.key === key)!.meaning })),
  )
  const missing: string[] = []
  if (!mapped.firstName && !mapped.lastName && !mapped.fullName && !mapped.email && !mapped.staffNumber) missing.push('name')
  const cell = (record: Record<string, string>, key: string) => (mapped[key] ? cleanText(record[mapped[key][0]], 200) : '')
  const names = (record: Record<string, string>) => {
    const first = cell(record, 'firstName')
    const last = cell(record, 'lastName')
    return first || last ? { first, last } : splitName(cell(record, 'fullName'))
  }
  return { file, mapped, understood, ignored, missing, cell, names }
}

/** Throws with a plain message when the file cannot be read at all. */
export function senseHrFileAdapter(content: string): PeopleAdapter {
  const people = (): ExternalBatch<ExternalPerson> => {
    const { file, understood, ignored, missing, cell, names } = table(content, STAFF_COLUMNS)
    if (missing.length) return { understood, ignored, missing, records: [] }
    const records: ExternalPerson[] = []
    file.records.forEach((record, index) => {
      const { first, last } = names(record)
      const email = cell(record, 'email')
      const staffNumber = cell(record, 'staffNumber').toUpperCase()
      if (!first && !last && !email && !staffNumber) return
      records.push({
        row: index + 2,
        externalId: staffNumber || email.toLowerCase() || squash(`${first}${last}`),
        staffNumber,
        email,
        phone: cell(record, 'phone'),
        first,
        last,
        jobTitle: cell(record, 'jobTitle'),
        department: cell(record, 'department'),
        startDate: importDate(cell(record, 'startDate')),
        endDate: importDate(cell(record, 'endDate')),
        contractText: cell(record, 'employmentType'),
        hours: importAmount(cell(record, 'hours')),
        entitlement: importAmount(cell(record, 'entitlement')),
        carried: importAmount(cell(record, 'carried')),
        lineManager: cell(record, 'lineManager'),
      })
    })
    return { understood, ignored, missing, records }
  }

  const absences = (): ExternalBatch<ExternalAbsence> => {
    const { file, mapped, understood, ignored, missing, cell, names } = table(content, ABSENCE_COLUMNS)
    if (!mapped.start) missing.push('start date')
    if (!mapped.type) missing.push('absence type')
    if (missing.length) return { understood, ignored, missing, records: [] }
    const records: ExternalAbsence[] = []
    file.records.forEach((record, index) => {
      const { first, last } = names(record)
      const typeText = cell(record, 'type')
      const email = cell(record, 'email')
      const staffNumber = cell(record, 'staffNumber')
      if (!`${first}${last}`.trim() && !email && !staffNumber && !typeText) return
      const start = importDate(cell(record, 'start'))
      const end = importDate(cell(record, 'end')) || start
      records.push({
        row: index + 2,
        externalId: [staffNumber || email.toLowerCase() || squash(`${first}${last}`), squash(typeText), start, end].join(':'),
        staffNumber,
        email,
        first,
        last,
        typeText,
        start,
        end,
        days: importAmount(cell(record, 'days')),
        state: stateOf(cell(record, 'status')),
        notes: cell(record, 'notes'),
      })
    })
    return { understood, ignored, missing, records }
  }

  return { provider: 'sensehr', how: 'file', people, absences }
}
