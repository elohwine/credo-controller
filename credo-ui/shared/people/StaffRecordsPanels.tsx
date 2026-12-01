import { useCallback, useEffect, useState } from 'react'
import { Badge, Button, Checkbox, FileInput, Group, Loader, Select, Stack, Text, TextInput, Textarea } from '@mantine/core'

import { dayWord } from '../../../src/config/leave'
import { readFileBase64, reserveFileTab, showFileInTab } from '../fileData'
import {
  ABSENCE_EVIDENCE_LABELS,
  ABSENCE_TYPE_LABELS,
  STAFF_DOCUMENT_TYPE_LABELS,
  readableDate,
  type AbsenceEvidence,
  type AbsenceRecord,
  type AbsenceType,
  type OperationsApi,
  type StaffDocument,
  type StaffDocumentSignature,
  type StaffDocumentType,
} from '../operations/operationsApi'
import { Row } from '../operations/OperationsRegisters'

type Surface = 'portal' | 'phone'
type Notify = (message: string, tone: 'success' | 'error' | 'info') => void

function message(error: unknown): string {
  return error instanceof Error ? error.message : 'Something went wrong. Try again.'
}

const options = <T extends string>(labels: Record<T, string>) => Object.entries(labels).map(([value, label]) => ({ value, label: label as string }))
const EMPTY_ABSENCE = { id: '', absenceType: 'sickness' as AbsenceType, startDate: '', endDate: '', evidence: 'self_certified' as AbsenceEvidence, reason: '', returnToWorkNote: '' }

/** Sickness and other absence on one person's file. The manager records it; days are working days. */
export function PersonAbsence({
  api,
  employeeId,
  surface,
  canEdit,
  notify,
}: {
  api: OperationsApi | null
  employeeId: string
  surface: Surface
  canEdit: boolean
  notify: Notify
}) {
  const size = surface === 'phone' ? 'md' : 'sm'
  const [items, setItems] = useState<AbsenceRecord[] | null>(null)
  const [form, setForm] = useState<typeof EMPTY_ABSENCE | null>(null)
  const [busy, setBusy] = useState(false)

  const load = useCallback(() => {
    api
      ?.absences(employeeId)
      .then(setItems)
      .catch((error) => {
        setItems([])
        notify(message(error), 'error')
      })
  }, [api, employeeId, notify])
  useEffect(load, [load])

  const save = async () => {
    if (!api || !form) return
    setBusy(true)
    try {
      await api.saveAbsence(employeeId, { ...form, id: form.id || undefined, endDate: form.endDate || form.startDate })
      notify(form.id ? 'Absence updated' : 'Absence recorded', 'success')
      setForm(null)
      load()
    } catch (error) {
      notify(message(error), 'error')
    } finally {
      setBusy(false)
    }
  }

  const remove = async (absence: AbsenceRecord) => {
    if (!api) return
    try {
      await api.deleteAbsence(employeeId, absence.id)
      notify('Absence removed', 'success')
      setForm(null)
      load()
    } catch (error) {
      notify(message(error), 'error')
    }
  }

  if (!items) return <Loader size="sm" />
  return (
    <Stack gap="sm">
      {items.length === 0 && !form && <Text size="sm" c="dimmed">No absence recorded.</Text>}
      {items.map((absence) => (
        <Row
          key={absence.id}
          surface={surface}
          title={`${ABSENCE_TYPE_LABELS[absence.absenceType]} · ${dayWord(absence.days)}`}
          detail={[
            absence.startDate === absence.endDate ? readableDate(absence.startDate) : `${readableDate(absence.startDate)} to ${readableDate(absence.endDate)}`,
            absence.reason,
          ]
            .filter(Boolean)
            .join(' · ')}
          trailing={
            <Badge variant="light" color={absence.returnToWorkNote ? 'teal' : 'gray'}>
              {absence.returnToWorkNote ? 'Back at work' : ABSENCE_EVIDENCE_LABELS[absence.evidence]}
            </Badge>
          }
          onClick={
            canEdit
              ? () =>
                  setForm({
                    id: absence.id,
                    absenceType: absence.absenceType,
                    startDate: absence.startDate,
                    endDate: absence.endDate,
                    evidence: absence.evidence,
                    reason: absence.reason || '',
                    returnToWorkNote: absence.returnToWorkNote || '',
                  })
              : undefined
          }
        />
      ))}
      {canEdit && form && (
        <Stack gap="sm">
          <Group grow align="flex-start">
            <Select
              size={size}
              label="Kind"
              data={options(ABSENCE_TYPE_LABELS)}
              value={form.absenceType}
              allowDeselect={false}
              onChange={(value) => value && setForm({ ...form, absenceType: String(value) as AbsenceType })}
            />
            <Select
              size={size}
              label="Evidence"
              data={options(ABSENCE_EVIDENCE_LABELS)}
              value={form.evidence}
              allowDeselect={false}
              onChange={(value) => value && setForm({ ...form, evidence: String(value) as AbsenceEvidence })}
            />
          </Group>
          <Group grow align="flex-start">
            <TextInput size={size} type="date" label="First day off" value={form.startDate} onChange={(event) => setForm({ ...form, startDate: event.currentTarget.value })} />
            <TextInput size={size} type="date" label="Last day off" value={form.endDate} onChange={(event) => setForm({ ...form, endDate: event.currentTarget.value })} />
          </Group>
          <TextInput size={size} label="Reason (optional)" value={form.reason} onChange={(event) => setForm({ ...form, reason: event.currentTarget.value })} />
          <Textarea
            size={size}
            label="Return-to-work note"
            description="Fill in when they are back"
            minRows={2}
            value={form.returnToWorkNote}
            onChange={(event) => setForm({ ...form, returnToWorkNote: event.currentTarget.value })}
          />
          <Group justify="flex-end">
            {form.id && (
              <Button size={size} radius="xl" variant="subtle" color="danger" onClick={() => void remove(items.find((a) => a.id === form.id)!)}>
                Remove
              </Button>
            )}
            <Button size={size} radius="xl" variant="default" onClick={() => setForm(null)}>
              Cancel
            </Button>
            <Button size={size} radius="xl" loading={busy} disabled={!form.startDate} onClick={() => void save()}>
              Save
            </Button>
          </Group>
        </Stack>
      )}
      {canEdit && !form && (
        <Button size={size} radius="xl" variant="light" style={{ alignSelf: 'flex-start' }} onClick={() => setForm({ ...EMPTY_ABSENCE })}>
          Record absence
        </Button>
      )}
    </Stack>
  )
}

/**
 * Documents given to staff: one person's (with whether they signed) or the whole team's (with how
 * many signed). Upload sends a "To sign" card to each person when it must be signed.
 */
export function StaffDocuments({
  api,
  employeeId,
  surface,
  canEdit,
  notify,
}: {
  api: OperationsApi | null
  /** Set on a person file; left out under the people list for documents for everyone. */
  employeeId?: string
  surface: Surface
  canEdit: boolean
  notify: Notify
}) {
  const size = surface === 'phone' ? 'md' : 'sm'
  const [docs, setDocs] = useState<StaffDocument[] | null>(null)
  const [adding, setAdding] = useState(false)
  const [draft, setDraft] = useState({ title: '', docType: 'policy' as StaffDocumentType, requiresSignature: true, file: null as File | null })
  const [busy, setBusy] = useState(false)
  const [signatures, setSignatures] = useState<{ id: string; rows: StaffDocumentSignature[] } | null>(null)

  const load = useCallback(() => {
    api
      ?.staffDocuments(employeeId)
      .then((list) => setDocs(employeeId ? list : list.filter((doc) => !doc.employeeId)))
      .catch((error) => {
        setDocs([])
        notify(message(error), 'error')
      })
  }, [api, employeeId, notify])
  useEffect(load, [load])

  const upload = async () => {
    if (!api || !draft.file) return
    setBusy(true)
    try {
      const file = await readFileBase64(draft.file)
      const saved = await api.uploadStaffDocument({
        title: draft.title.trim() || draft.file.name,
        docType: draft.docType,
        requiresSignature: draft.requiresSignature,
        ...(employeeId ? { employeeId } : {}),
        ...file,
      })
      notify(saved.requiresSignature ? 'Sent. Each person finds it in their app inbox to sign.' : 'Saved to their documents.', 'success')
      setAdding(false)
      setDraft({ title: '', docType: 'policy', requiresSignature: true, file: null })
      load()
    } catch (error) {
      notify(message(error), 'error')
    } finally {
      setBusy(false)
    }
  }

  const open = async (doc: StaffDocument) => {
    const tab = reserveFileTab()
    try {
      if (api) showFileInTab(tab, await api.staffDocumentFile(doc.id))
      else tab?.close()
    } catch (error) {
      try {
        tab?.close()
      } catch {
        /* a blocked tab cannot be closed */
      }
      notify(message(error), 'error')
    }
  }

  const showSignatures = async (doc: StaffDocument) => {
    if (!api) return
    if (signatures?.id === doc.id) return setSignatures(null)
    try {
      setSignatures({ id: doc.id, rows: await api.staffDocumentSignatures(doc.id) })
    } catch (error) {
      notify(message(error), 'error')
    }
  }

  const withdraw = async (doc: StaffDocument) => {
    if (!api) return
    try {
      await api.withdrawStaffDocument(doc.id)
      notify('Taken back. Signatures already given are kept.', 'success')
      load()
    } catch (error) {
      notify(message(error), 'error')
    }
  }

  if (!docs) return <Loader size="sm" />
  return (
    <Stack gap="sm">
      {docs.length === 0 && !adding && <Text size="sm" c="dimmed">No documents yet.</Text>}
      {docs.map((doc) => {
        const status = doc.withdrawnAt
          ? { label: 'Taken back', color: 'gray' }
          : !doc.requiresSignature
            ? { label: 'To read', color: 'gray' }
            : employeeId
              ? doc.signedAt
                ? { label: `Signed ${readableDate(doc.signedAt)}`, color: 'success' }
                : { label: 'Not signed yet', color: 'warning' }
              : { label: `${doc.signedCount || 0} of ${doc.neededCount || 0} signed`, color: doc.signedCount && doc.signedCount >= (doc.neededCount || 0) ? 'success' : 'warning' }
        return (
          <Stack key={doc.id} gap={4}>
            <Row
              surface={surface}
              title={doc.title}
              detail={[STAFF_DOCUMENT_TYPE_LABELS[doc.docType], employeeId ? doc.forWho : null, readableDate(doc.createdAt)].filter(Boolean).join(' · ')}
              trailing={<Badge variant="light" color={status.color}>{status.label}</Badge>}
              onClick={() => void open(doc)}
            />
            {canEdit && !doc.withdrawnAt && (
              <Group gap="xs">
                {doc.requiresSignature && (
                  <Button size="xs" mih={surface === 'phone' ? 48 : undefined} radius="xl" variant="subtle" onClick={() => void showSignatures(doc)}>
                    {signatures?.id === doc.id ? 'Hide who signed' : 'Who signed'}
                  </Button>
                )}
                <Button size="xs" mih={surface === 'phone' ? 48 : undefined} radius="xl" variant="subtle" color="danger" onClick={() => void withdraw(doc)}>
                  Take back
                </Button>
              </Group>
            )}
            {signatures?.id === doc.id && (
              <Stack gap={2} pl="sm">
                {signatures.rows.map((row) => (
                  <Text key={row.employeeId} size="sm" c={row.signedAt ? undefined : 'dimmed'}>
                    {row.name}: {row.signedAt ? `signed as ${row.signedName} on ${readableDate(row.signedAt)}` : 'not yet'}
                  </Text>
                ))}
              </Stack>
            )}
          </Stack>
        )
      })}
      {canEdit && adding && (
        <Stack gap="sm">
          <FileInput
            size={size}
            label="File"
            placeholder="PDF, photo or text"
            accept="application/pdf,image/png,image/jpeg,text/plain"
            value={draft.file}
            onChange={(file) => setDraft({ ...draft, file, title: draft.title || (file?.name || '').replace(/\.[^.]+$/, '') })}
          />
          <Group grow align="flex-start">
            <TextInput size={size} label="Name" value={draft.title} onChange={(event) => setDraft({ ...draft, title: event.currentTarget.value })} />
            <Select
              size={size}
              label="Kind"
              data={options(STAFF_DOCUMENT_TYPE_LABELS)}
              value={draft.docType}
              allowDeselect={false}
              onChange={(value) => value && setDraft({ ...draft, docType: String(value) as StaffDocumentType })}
            />
          </Group>
          <Checkbox
            label={employeeId ? 'They must sign to say they have read it' : 'Everyone must sign to say they have read it'}
            checked={draft.requiresSignature}
            onChange={(event) => setDraft({ ...draft, requiresSignature: event.currentTarget.checked })}
            styles={{ body: { minHeight: 48, alignItems: 'center' } }}
          />
          <Group justify="flex-end">
            <Button size={size} radius="xl" variant="default" onClick={() => setAdding(false)}>
              Cancel
            </Button>
            <Button size={size} radius="xl" loading={busy} disabled={!draft.file} onClick={() => void upload()}>
              {draft.requiresSignature ? 'Send to sign' : 'Save'}
            </Button>
          </Group>
        </Stack>
      )}
      {canEdit && !adding && (
        <Button size={size} radius="xl" variant="light" style={{ alignSelf: 'flex-start' }} onClick={() => setAdding(true)}>
          Add a document
        </Button>
      )}
    </Stack>
  )
}
