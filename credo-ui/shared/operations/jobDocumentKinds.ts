/** What a document under Documents is. Every row says it, so a file from an email is never mistaken for an issued record. */
export type JobDocumentKind =
  | 'attendance_report'
  | 'email_attachment'
  | 'issued_record'
  | 'purchase_order'
  | 'client_invoice'
  | 'office_file'

export const JOB_DOCUMENT_KIND_WORDS: Record<JobDocumentKind, { label: string; color: string; hint: string }> = {
  attendance_report: { label: 'Attendance report', color: 'success', hint: "The contractor attendance report from the store's completion email" },
  email_attachment: { label: 'Email attachment', color: 'gray', hint: 'A file that came with an email' },
  issued_record: { label: 'Issued record', color: 'credentis', hint: 'A signed record this job issued' },
  purchase_order: { label: 'Purchase order', color: 'credentis', hint: "The client's purchase order or work order" },
  client_invoice: { label: 'Client invoice', color: 'credentis', hint: 'The invoice made in the accounts software' },
  office_file: { label: 'Added by the office', color: 'gray', hint: 'A file someone added to this job' },
}

/** The tag for a file added on the job, from why it was added. */
export function officeDocumentKind(purpose?: string): JobDocumentKind {
  if (purpose === 'po') return 'purchase_order'
  if (purpose === 'outside_invoice') return 'client_invoice'
  return 'office_file'
}

/** The kind of one file that came by email: the attendance report the job recorded, or any other attachment. */
export function emailJobDocumentKind(file: { id: string }, attendanceFileId?: string): JobDocumentKind {
  return attendanceFileId && file.id === attendanceFileId ? 'attendance_report' : 'email_attachment'
}
