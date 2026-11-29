import { createHash, randomUUID } from 'crypto'

import { checkedSignature } from '../config/signature'
import { StatusException } from '../errors'
import { DatabaseManager } from '../persistence/DatabaseManager'
import { rootLogger } from '../utils/pinoLogger'

import { resolveMemberInboxCards, sendMemberInboxCard } from './WorkflowStageInboxService'

const logger = rootLogger.child({ module: 'StaffDocumentService' })

export const STAFF_DOCUMENT_SOURCE_TYPE = 'staff_document'
export type StaffDocumentType = 'contract' | 'policy' | 'certificate' | 'other'
const DOCUMENT_TYPES: StaffDocumentType[] = ['contract', 'policy', 'certificate', 'other']
const MEDIA_TYPES = new Set(['application/pdf', 'image/png', 'image/jpeg', 'text/plain'])
const MAX_BYTES = 5 * 1024 * 1024

export interface StaffDocumentInput {
  title: string
  docType?: StaffDocumentType
  /** Empty: for everyone on the team. */
  employeeId?: string
  requiresSignature?: boolean
  filename: string
  mediaType: string
  contentBase64: string
}

export interface StaffDocument {
  id: string
  title: string
  docType: StaffDocumentType
  employeeId?: string
  /** Who it is for, in words: a name or "Everyone". */
  forWho: string
  requiresSignature: boolean
  filename: string
  mediaType: string
  sizeBytes: number
  createdAt: string
  withdrawnAt?: string
  /** For one person's view: when they signed. */
  signedAt?: string
  signedName?: string
  /** For the organisation's list: how many have signed out of how many must. */
  signedCount?: number
  neededCount?: number
  /** On the personal list: which organisation it is from. */
  orgTenantId?: string
  orgName?: string
}

interface DocumentRow {
  id: string
  tenant_id: string
  employee_id?: string | null
  title: string
  doc_type: StaffDocumentType
  requires_signature: number
  filename: string
  media_type: string
  size_bytes: number
  sha256: string
  created_at: string
  withdrawn_at?: string | null
}

const COLUMNS = `id, tenant_id, employee_id, title, doc_type, requires_signature, filename, media_type, size_bytes, sha256, created_at, withdrawn_at`

/**
 * Contracts, policies and certificates given to staff, and their signatures. A document that must
 * be signed puts a "To sign" card in each person's inbox through the shared stage-card writer; the
 * person reads it and signs with the same signature box as a job sheet.
 */
export class StaffDocumentService {
  private db() {
    return DatabaseManager.getDatabase()
  }

  private employeeName(tenantId: string, employeeId?: string | null): string {
    if (!employeeId) return 'Everyone'
    const row = this.db().prepare(`SELECT first_name, last_name FROM employees WHERE id = ? AND tenant_id = ?`).get(employeeId, tenantId) as
      | { first_name?: string; last_name?: string }
      | undefined
    return `${row?.first_name || ''} ${row?.last_name || ''}`.trim() || 'One person'
  }

  private view(row: DocumentRow): StaffDocument {
    return {
      id: row.id,
      title: row.title,
      docType: row.doc_type,
      ...(row.employee_id ? { employeeId: row.employee_id } : {}),
      forWho: this.employeeName(row.tenant_id, row.employee_id),
      requiresSignature: Boolean(row.requires_signature),
      filename: row.filename,
      mediaType: row.media_type,
      sizeBytes: Number(row.size_bytes) || 0,
      createdAt: row.created_at,
      ...(row.withdrawn_at ? { withdrawnAt: row.withdrawn_at } : {}),
    }
  }

  /** Staff the document is for, who have a staff record (and maybe the app). */
  private recipients(row: DocumentRow): Array<{ id: string; userId?: string }> {
    const rows = this.db()
      .prepare(
        `SELECT id, user_id FROM employees WHERE tenant_id = ? AND COALESCE(status, 'active') = 'active'
         ${row.employee_id ? 'AND id = ?' : ''}`,
      )
      .all(...(row.employee_id ? [row.tenant_id, row.employee_id] : [row.tenant_id])) as Array<{ id: string; user_id?: string | null }>
    return rows.map((r) => ({ id: r.id, ...(r.user_id ? { userId: r.user_id } : {}) }))
  }

  private get(tenantId: string, documentId: string): DocumentRow {
    const row = this.db().prepare(`SELECT ${COLUMNS} FROM employee_documents WHERE id = ? AND tenant_id = ?`).get(documentId, tenantId) as DocumentRow | undefined
    if (!row) throw new StatusException('That document is not here any more.', 404)
    return row
  }

  public upload(tenantId: string, input: StaffDocumentInput, by?: string): StaffDocument {
    const title = String(input.title || '').trim().slice(0, 200)
    if (!title) throw new StatusException('Give the document a name.', 400)
    const docType = input.docType || 'policy'
    if (!DOCUMENT_TYPES.includes(docType)) throw new StatusException('Choose contract, policy, certificate or other.', 400)
    if (!MEDIA_TYPES.has(String(input.mediaType || ''))) throw new StatusException('Upload a PDF, a photo or a text file.', 400)
    const bytes = Buffer.from(String(input.contentBase64 || ''), 'base64')
    if (!bytes.length) throw new StatusException('The file is empty.', 400)
    if (bytes.length > MAX_BYTES) throw new StatusException('The file must be under 5 MB.', 400)
    if (input.employeeId) {
      const employee = this.db().prepare(`SELECT id FROM employees WHERE id = ? AND tenant_id = ?`).get(input.employeeId, tenantId)
      if (!employee) throw new StatusException('That person is not on the staff list.', 404)
    }
    const id = randomUUID()
    this.db()
      .prepare(
        `INSERT INTO employee_documents (id, tenant_id, employee_id, title, doc_type, requires_signature, filename, media_type,
           size_bytes, sha256, content, uploaded_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        tenantId,
        input.employeeId || null,
        title,
        docType,
        input.requiresSignature ? 1 : 0,
        String(input.filename || 'document').slice(0, 200),
        input.mediaType,
        bytes.length,
        createHash('sha256').update(bytes).digest('hex'),
        bytes,
        by || null,
        new Date().toISOString(),
      )
    const row = this.get(tenantId, id)
    if (row.requires_signature) this.sendToSign(row)
    return this.view(row)
  }

  /** A "To sign" card for each person who has the app and has not signed yet. */
  private sendToSign(row: DocumentRow): number {
    let sent = 0
    for (const person of this.recipients(row)) {
      if (!person.userId || this.signature(row.id, person.id)) continue
      try {
        if (
          sendMemberInboxCard({
            orgTenantId: row.tenant_id,
            userId: person.userId,
            sourceType: STAFF_DOCUMENT_SOURCE_TYPE,
            sourceId: row.id,
            credentialType: 'StaffDocumentToSign',
            offerUri: `staff-document://${encodeURIComponent(row.id)}`,
            title: `To sign: ${row.title}`,
            body: 'Read it, then sign to say you have.',
            metadata: { documentId: row.id, docType: row.doc_type },
          })
        )
          sent += 1
      } catch (error: any) {
        logger.warn({ documentId: row.id, error: error?.message }, 'A "To sign" card was not sent')
      }
    }
    return sent
  }

  private signature(documentId: string, employeeId: string) {
    return this.db()
      .prepare(`SELECT signed_name, signed_at FROM document_acknowledgements WHERE document_id = ? AND employee_id = ?`)
      .get(documentId, employeeId) as { signed_name: string; signed_at: string } | undefined
  }

  /** The organisation's list, or one person's documents (their own and the ones for everyone). */
  public list(tenantId: string, employeeId?: string): StaffDocument[] {
    const rows = this.db()
      .prepare(
        `SELECT ${COLUMNS} FROM employee_documents WHERE tenant_id = ? ${employeeId ? 'AND (employee_id = ? OR employee_id IS NULL)' : ''}
         ORDER BY created_at DESC`,
      )
      .all(...(employeeId ? [tenantId, employeeId] : [tenantId])) as DocumentRow[]
    return rows.map((row) => {
      const doc = this.view(row)
      if (employeeId) {
        const signed = this.signature(row.id, employeeId)
        return signed ? { ...doc, signedAt: signed.signed_at, signedName: signed.signed_name } : doc
      }
      if (!row.requires_signature) return doc
      const needed = this.recipients(row).length
      const signedCount = (
        this.db().prepare(`SELECT COUNT(*) AS n FROM document_acknowledgements WHERE document_id = ?`).get(row.id) as { n: number }
      ).n
      return { ...doc, signedCount, neededCount: needed }
    })
  }

  private employeeFor(tenantId: string, userId: string): string {
    const row = this.db().prepare(`SELECT id FROM employees WHERE tenant_id = ? AND user_id = ?`).get(tenantId, userId) as { id: string } | undefined
    if (!row) throw new StatusException('You are not on this organisation’s staff list yet.', 404)
    return row.id
  }

  /** The signed-in person's documents, newest first; withdrawn ones are left out. */
  public mine(tenantId: string, userId: string): StaffDocument[] {
    return this.list(tenantId, this.employeeFor(tenantId, userId)).filter((doc) => !doc.withdrawnAt)
  }

  /** From the personal app: documents from every organisation the person is on the staff of. */
  public mineEverywhere(userId: string): StaffDocument[] {
    const orgs = this.db()
      .prepare(
        `SELECT m.org_tenant_id AS tenantId, o.name AS name FROM org_memberships m
         JOIN employees e ON e.tenant_id = m.org_tenant_id AND e.user_id = m.user_id
         LEFT JOIN organizations o ON o.tenant_id = m.org_tenant_id
         WHERE m.user_id = ? AND m.status = 'active'`,
      )
      .all(userId) as Array<{ tenantId: string; name?: string }>
    return orgs
      .flatMap((org) => this.mine(org.tenantId, userId).map((doc) => ({ ...doc, orgTenantId: org.tenantId, ...(org.name ? { orgName: org.name } : {}) })))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
  }

  /** The file. A member may open only documents meant for them. */
  public content(tenantId: string, documentId: string, userId?: string): { filename: string; mediaType: string; dataBase64: string } {
    const row = this.get(tenantId, documentId)
    if (userId) {
      const employeeId = this.employeeFor(tenantId, userId)
      if ((row.employee_id && row.employee_id !== employeeId) || row.withdrawn_at) {
        throw new StatusException('That document is not for you.', 403)
      }
    }
    const blob = this.db().prepare(`SELECT content FROM employee_documents WHERE id = ?`).get(documentId) as { content: Buffer }
    return { filename: row.filename, mediaType: row.media_type, dataBase64: Buffer.from(blob.content).toString('base64') }
  }

  /** The person signs to say they have read it. Signing twice keeps the first signature. */
  public acknowledge(
    tenantId: string,
    documentId: string,
    userId: string,
    body: { signerName?: string; imageDataUrl?: string },
  ): StaffDocument {
    const row = this.get(tenantId, documentId)
    const employeeId = this.employeeFor(tenantId, userId)
    if ((row.employee_id && row.employee_id !== employeeId) || row.withdrawn_at) {
      throw new StatusException('That document is not for you.', 403)
    }
    if (!this.signature(documentId, employeeId)) {
      let checked: ReturnType<typeof checkedSignature>
      try {
        checked = checkedSignature(body)
      } catch (error: any) {
        throw new StatusException(error.message, 400)
      }
      const { signerName, imageDataUrl } = checked
      this.db()
        .prepare(
          `INSERT OR IGNORE INTO document_acknowledgements (id, tenant_id, document_id, employee_id, signed_name, signature_png, document_sha256, signed_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(randomUUID(), tenantId, documentId, employeeId, signerName, imageDataUrl, row.sha256, new Date().toISOString())
    }
    resolveMemberInboxCards(STAFF_DOCUMENT_SOURCE_TYPE, documentId, userId)
    return this.list(tenantId, employeeId).find((doc) => doc.id === documentId)!
  }

  /** Who signed one document, for the organisation. */
  public signatures(tenantId: string, documentId: string): Array<{ employeeId: string; name: string; signedName?: string; signedAt?: string; imageDataUrl?: string }> {
    const row = this.get(tenantId, documentId)
    return this.recipients(row).map((person) => {
      const signed = this.db()
        .prepare(`SELECT signed_name, signed_at, signature_png FROM document_acknowledgements WHERE document_id = ? AND employee_id = ?`)
        .get(documentId, person.id) as { signed_name: string; signed_at: string; signature_png: string } | undefined
      return {
        employeeId: person.id,
        name: this.employeeName(tenantId, person.id),
        ...(signed ? { signedName: signed.signed_name, signedAt: signed.signed_at, imageDataUrl: signed.signature_png } : {}),
      }
    })
  }

  /** Taken back: nobody new sees it and open "To sign" cards are filed away. Signatures stay. */
  public withdraw(tenantId: string, documentId: string): StaffDocument {
    this.get(tenantId, documentId)
    this.db().prepare(`UPDATE employee_documents SET withdrawn_at = COALESCE(withdrawn_at, ?) WHERE id = ?`).run(new Date().toISOString(), documentId)
    resolveMemberInboxCards(STAFF_DOCUMENT_SOURCE_TYPE, documentId)
    return this.view(this.get(tenantId, documentId))
  }
}

export const staffDocumentService = new StaffDocumentService()
