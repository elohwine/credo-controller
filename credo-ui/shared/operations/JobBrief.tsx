import { useEffect, useState } from 'react'
import { Alert, Badge, Button, Checkbox, Group, List, Paper, Stack, Text, Textarea, ThemeIcon } from '@mantine/core'
import { IconAlertTriangle, IconChecklist, IconPackage } from '@tabler/icons-react'

import type { JobBriefMaterial, OperationsApi } from './operationsApi'

/** What a purchase order says the job is and needs, read from the run's input. */
export interface JobBriefView {
  type?: string
  model?: string
  problem?: string
  instructions?: string
  scopeNote?: string
  materials: JobBriefMaterial[]
  provided: { at: string; by?: string } | null
  /** The order named a type, a model, instructions or materials. */
  hasContent: boolean
}

const text = (value: unknown, max = 4000): string => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max)

export function jobBriefOf(input: Record<string, any> | null | undefined): JobBriefView {
  const source = input || {}
  const materials: JobBriefMaterial[] = Array.isArray(source.requiredMaterials)
    ? source.requiredMaterials
        .map((item: any) => ({ text: text(item?.text, 160), quantity: text(item?.quantity, 12) || undefined }))
        .filter((item: JobBriefMaterial) => item.text)
    : []
  const provided =
    source.materialsProvided && typeof source.materialsProvided === 'object' && source.materialsProvided.at
      ? { at: String(source.materialsProvided.at), ...(source.materialsProvided.by ? { by: String(source.materialsProvided.by) } : {}) }
      : null
  const type = text(source.jobType, 300) || undefined
  const model = text(source.jobModel, 300) || undefined
  const instructions = text(source.jobInstructions) || undefined
  return {
    type,
    model,
    problem: text(source.problemType, 300) || undefined,
    instructions,
    scopeNote: text(source.scopeNote, 300) || undefined,
    materials,
    provided,
    hasContent: Boolean(type || model || instructions || materials.length),
  }
}

/** The kind of work for the picker's skill match: "Signage Informative signage (signs, vinyls etc.)". */
export function jobNeedOf(input: Record<string, any> | null | undefined): string | undefined {
  const brief = jobBriefOf(input)
  return [brief.type, brief.model].filter(Boolean).join(' ') || undefined
}

/** True when the job lists materials, or the order was read, and nobody confirmed they are gathered. */
export function materialsNotConfirmed(input: Record<string, any> | null | undefined): boolean {
  const brief = jobBriefOf(input)
  return brief.materials.length > 0 && !brief.provided
}

/** "2 x vinyl graphics" keeps its count: the quantity is saved with the line. */
function quantityOf(line: string): string | undefined {
  return (
    /^(\d{1,3})\s*x\s+/i.exec(line)?.[1] ||
    /\bx\s?(\d{1,3})\b/i.exec(line)?.[1] ||
    /^(\d{1,3})\s+(?=[a-z])/i.exec(line)?.[1] ||
    undefined
  )
}

const dayWord = (iso: string) =>
  new Date(iso).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' })

/**
 * The job's Brief, on the website and the phone: what the order asks for (type, model, instructions),
 * the materials it lists, and whether the office confirmed they are all gathered. The office can
 * correct the list and tick "All materials provided"; ticking never blocks giving the job out. Anyone
 * on the job can ask for more with Buy materials, which sits under Related work on the Details tab.
 */
export function JobBrief({
  input,
  surface,
  api,
  jobId,
  canEdit,
  canRequest,
  onChanged,
  onRequestMaterials,
  earlier,
}: {
  input: Record<string, any> | null | undefined
  surface: 'portal' | 'phone'
  api: OperationsApi | null
  jobId: string
  /** Office staff: correct the list and tick the materials. */
  canEdit: boolean
  /** The worker on the job (or the office): may ask for more materials. */
  canRequest?: boolean
  onChanged?: () => void
  onRequestMaterials?: () => void
  /** Earlier visits to this job or site, so the next worker reads what went wrong. */
  earlier?: React.ReactNode
}) {
  const phone = surface === 'phone'
  const brief = jobBriefOf(input)
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState('')
  const [busy, setBusy] = useState<'list' | 'tick' | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [provided, setProvided] = useState(brief.provided)
  const target = phone ? { minHeight: 48 } : undefined

  useEffect(() => setProvided(brief.provided), [brief.provided?.at])

  const run = async (kind: 'list' | 'tick', body: Parameters<OperationsApi['saveJobBrief']>[1], after?: () => void) => {
    if (!api) return
    setBusy(kind)
    setError(null)
    try {
      const saved = await api.saveJobBrief(jobId, body)
      setProvided(saved.materialsProvided)
      after?.()
      onChanged?.()
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not save. Try again.')
    } finally {
      setBusy(null)
    }
  }

  const saveList = () => {
    const lines = draft
      .split('\n')
      .map((line) => text(line, 160))
      .filter(Boolean)
    void run('list', { requiredMaterials: lines.map((line) => ({ text: line, quantity: quantityOf(line) })) }, () => setEditing(false))
  }

  return (
    <Stack gap="md" data-testid="job-brief">
      {!brief.hasContent && (
        <Text size="sm" c="dimmed">
          The order did not say what kind of work this is or what it needs.
          {canEdit ? ' You can list the materials below.' : ''}
        </Text>
      )}

      {(brief.type || brief.model || brief.problem) && (
        <Paper withBorder radius="md" p="md">
          <Stack gap={4}>
            {brief.type && (
              <Text size="sm">
                <Text span c="dimmed">
                  Type:{' '}
                </Text>
                {brief.type}
              </Text>
            )}
            {brief.model && (
              <Text size="sm">
                <Text span c="dimmed">
                  Model:{' '}
                </Text>
                {brief.model}
              </Text>
            )}
            {brief.problem && (
              <Text size="sm">
                <Text span c="dimmed">
                  Problem:{' '}
                </Text>
                {brief.problem}
              </Text>
            )}
          </Stack>
        </Paper>
      )}

      {brief.instructions && (
        <Stack gap={2}>
          <Text fw={500}>Instructions</Text>
          <Text size="sm" style={{ whiteSpace: 'pre-wrap' }}>
            {brief.instructions}
          </Text>
          {brief.scopeNote && (
            <Text size="sm" c="dimmed">
              Scope: {brief.scopeNote}
            </Text>
          )}
        </Stack>
      )}

      <Stack gap="xs">
        <Group justify="space-between" wrap="nowrap" gap="sm">
          <Group gap="xs" wrap="nowrap">
            <IconPackage size={phone ? 24 : 18} aria-hidden />
            <Text fw={500}>Materials needed</Text>
          </Group>
          {provided ? (
            <Badge color="green" variant="light">
              Confirmed {dayWord(provided.at)}
            </Badge>
          ) : (
            <Badge color="orange" variant="light" leftSection={<IconAlertTriangle size={12} />}>
              Materials not confirmed
            </Badge>
          )}
        </Group>

        {editing ? (
          <Stack gap="xs">
            <Textarea
              label="One item on each line"
              description="Put the count in the line, like 2 x vinyl graphics."
              autosize
              minRows={3}
              maxRows={10}
              size={phone ? 'md' : 'sm'}
              value={draft}
              onChange={(event) => setDraft(event.currentTarget.value)}
            />
            <Group justify="flex-end" gap="sm">
              <Button variant="default" radius="xl" style={target} onClick={() => setEditing(false)}>
                Cancel
              </Button>
              <Button radius="xl" style={target} loading={busy === 'list'} onClick={saveList}>
                Save the list
              </Button>
            </Group>
          </Stack>
        ) : brief.materials.length ? (
          <List
            spacing={4}
            size="sm"
            icon={
              <ThemeIcon size={20} radius="xl" variant="light">
                <IconChecklist size={14} />
              </ThemeIcon>
            }
          >
            {brief.materials.map((item) => (
              <List.Item key={item.text}>{item.text}</List.Item>
            ))}
          </List>
        ) : (
          <Text size="sm" c="dimmed">
            No materials are listed.
          </Text>
        )}

        {canEdit && !editing && (
          <Group gap="sm">
            <Button
              variant="light"
              radius="xl"
              size={phone ? 'md' : 'xs'}
              style={target}
              onClick={() => {
                setDraft(brief.materials.map((item) => item.text).join('\n'))
                setEditing(true)
                setError(null)
              }}
            >
              {brief.materials.length ? 'Change the list' : 'Add materials'}
            </Button>
          </Group>
        )}

        {canEdit && !editing && (
          <Checkbox
            size={phone ? 'md' : 'sm'}
            label="All materials provided"
            description="Tick when everything on the list is gathered. The job can still be given out without it, and the worker can ask for more later."
            checked={Boolean(provided)}
            disabled={busy === 'tick'}
            onChange={(event) => void run('tick', { materialsProvided: event.currentTarget.checked })}
            styles={phone ? { input: { width: 24, height: 24 }, body: { alignItems: 'flex-start' } } : undefined}
          />
        )}

        {canRequest && onRequestMaterials && !editing && (
          <Button variant="light" radius="xl" style={target} onClick={onRequestMaterials} data-testid="request-materials">
            Request materials
          </Button>
        )}

        {error && (
          <Alert color="red" variant="light">
            {error}
          </Alert>
        )}
      </Stack>

      {earlier}
    </Stack>
  )
}
