import React, { useState } from 'react'
import { ActionIcon, Badge, Button, Group, Modal, Paper, Stack, Text, Timeline, UnstyledButton } from '@mantine/core'
import { openDataUrlFile } from '../../../shared/fileData'

import { StepHelp } from '@/components/help/StepHelp'
import { IconAlertTriangle, IconCheck, IconClock, IconFileText, IconMinus, IconPlus, IconUser } from '@tabler/icons-react'

import {
  actorDisplay,
  actorNeedsAssignment,
  actorForStage,
  isFieldJobTimeline,
  proofWords,
  type FinanceStageView,
  type StagePerson,
  type WorkflowActorStage,
} from './financeStages'
import type { StageMediaItem } from './jobAuditTrail'
import { editionInvoicesKeptOutside } from '../../../../src/config/productEdition'
import { IntakePhoto } from '../../../shared/operations/IntakePhoto'
import { formatTxnTime } from '@/lib/inboxAttention'
import { RelatedWorkLinks } from '@/components/workflows/JobHandoffsPanel'
import type { RelatedWorkLink } from '../../../shared/relatedWork'

/**
 * The step that is waiting now and who acts on it, with that person's buttons underneath.
 * Sits on top of a details view so the action comes before the tabs (same "who" as the timeline).
 */
export function StageNowCard({
  stages,
  actors,
  people,
  assigneeName,
  hasAssignee,
  whoDid,
  actorsLoading = false,
  idleText = 'Nothing is waiting on anyone right now.',
  children,
}: {
  stages: FinanceStageView[]
  actors?: WorkflowActorStage[]
  people?: StagePerson[]
  assigneeName?: string
  /** The job has a worker even when their name is not known here. */
  hasAssignee?: boolean
  whoDid?: Record<string, string>
  /** "Who does what" is still loading: leave the line out rather than say nobody is chosen. */
  actorsLoading?: boolean
  idleText?: string
  children?: React.ReactNode
}) {
  const stage = stages.find((item) => item.status === 'held') || stages.find((item) => item.status === 'active')
  const allDone = stages.length > 0 && stages.every((item) => item.status === 'done' || item.status === 'skipped')
  const actor = stage ? actorForStage(actors, stage.stageAction) : undefined
  const actual = stage ? whoDid?.[stage.key] : undefined
  const who = stage ? actual || ((stage.stageAction || stage.key === 'ATTENDANCE_REPORT') && !actorsLoading ? actorDisplay(actor, { people, stageAction: stage.stageAction, stageKey: stage.key, assigneeName, hasAssignee, fieldJob: isFieldJobTimeline(stages) }) : undefined) : undefined
  const needsSomeone = Boolean(stage) && !actual && Boolean(stage?.stageAction) && actorNeedsAssignment(actor) && !who?.includes('assigned field worker')
  const index = stage ? stages.indexOf(stage) + 1 : 0

  return (
    <Paper withBorder radius="md" p="md" data-testid="stage-now-card" style={{ borderColor: stage?.status === 'held' ? 'var(--mantine-color-orange-4)' : undefined }}>
      <Stack gap={6}>
        <Text size="xs" c="dimmed" tt="uppercase" fw={600}>
          {stage ? `Now · step ${index} of ${stages.length}` : allDone ? 'All steps done' : 'Now'}
        </Text>
        {stage ? (
          <>
            <Text fw={700}>{stage.label}</Text>
            {stage.note && <Text size="sm" c={stage.status === 'held' ? 'orange' : 'dimmed'}>{stage.note}</Text>}
            {who && (
              <Group gap={6} wrap="nowrap">
                <IconUser size={14} />
                <Text size="sm" c={needsSomeone ? 'orange' : undefined}>Who: {who}</Text>
              </Group>
            )}
          </>
        ) : (
          <Text size="sm" c="dimmed">{allDone ? 'Every step on this is finished.' : idleText}</Text>
        )}
        {children}
      </Stack>
    </Paper>
  )
}

/**
 * Step timeline in customer words: what the step is, whether it is done, how it is confirmed,
 * and who does it (by name). Internal credential and protocol names never appear here.
 */
export function StageActorTimeline({
  stages,
  actors,
  people,
  assigneeName,
  hasAssignee,
  whoDid,
  actorsLoading = false,
  media,
  links,
  stageExtra,
  onOpenIntakeFile,
  previewIntakeFile,
  onAddPhoto,
  onEditStep,
  stageEdit,
  stageEditLabel,
  photoSteps,
  title = 'Progress',
  caption,
  help,
}: {
  stages: FinanceStageView[]
  /** "Who does what" is still loading: leave the line out rather than say nobody is chosen. */
  actorsLoading?: boolean
  /** Header above the steps. Pass a count ("Progress (2 of 5 steps done)") when the page has one. */
  title?: string
  /** The work itself, under the header, so the timeline says what the job is. */
  caption?: string
  help?: { title: string; points: string[] }
  actors?: WorkflowActorStage[]
  /** Team members, so steps show a person's name instead of an ID. */
  people?: StagePerson[]
  /** The assigned field worker, used for the steps they do on their phone. */
  assigneeName?: string
  /** The job has a worker even when their name is not known here. */
  hasAssignee?: boolean
  /**
   * Who actually did (or, for the close, the worker on the job) each stage, by stage key —
   * see `whoDidStages` in jobAuditTrail. Wins over the organization's default table.
   */
  whoDid?: Record<string, string>
  /** Photos and attached records per stage key — see `stageMedia` in jobAuditTrail. */
  media?: Record<string, StageMediaItem[]>
  links?: Record<string, RelatedWorkLink[]>
  /** Extra content for one step, keyed by the progress stage (for example Request materials on Receipts). */
  stageExtra?: Record<string, React.ReactNode>
  /** Opens a file that came with an emailed job. Without it the file is listed but cannot be opened here. */
  onOpenIntakeFile?: (file: { intakeId: string; attachmentId: string }) => Promise<void>
  /** Loads an emailed photo so the step can show the picture. */
  previewIntakeFile?: (file: { intakeId: string; attachmentId: string }) => Promise<string | undefined>
  /** Adds a photo to this step, including after the step is done. */
  onAddPhoto?: (stageKey: string) => void
  /** Correct a step that does not take photos. The change and the reason are required. */
  onEditStep?: (stageKey: string) => void
  /**
   * Edit that opens its own sheet for one step, whatever that step's status: the Client invoice step opens Client
   * billing (client, invoice PDF, external invoice ref). Wins over `onEditStep` for that step.
   */
  stageEdit?: Record<string, (() => void) | undefined>
  /** Words for a step's edit button when "Edit" is not right: an "Add …" label shows a "+". */
  stageEditLabel?: Record<string, string | undefined>
  /** Stage keys that show the add button. */
  photoSteps?: string[]
}) {
  // A finished job has no "current" step. Colour every stage that has been reached,
  // so a green tick shows on each done stage, not only the first.
  const timelineActive = stages.reduce((last, stage, index) => (stage.status === 'pending' ? last : index), -1)
  const [preview, setPreview] = useState<StageMediaItem | null>(null)
  const [opening, setOpening] = useState(false)

  return (
    <>
      <Group justify="space-between" align="flex-start" mb="xs" wrap="nowrap">
        <Stack gap={2} style={{ flex: 1, minWidth: 0 }}>
          <Text fw={600}>{title}</Text>
          {caption ? (
            <Text size="sm" lineClamp={3}>
              {caption}
            </Text>
          ) : null}
        </Stack>
        <StepHelp
          title={help?.title || title.replace(/\s*\(.*\)$/, '')}
          points={help?.points || [
            'Each step shows what happens and who does it.',
            'A step is marked done when that person finishes it.',
            'The person named for a step gets it in their inbox.',
            ...(media && Object.keys(media).length > 0 ? ['Photos and records on a step were taken for that step.'] : []),
          ]}
        />
      </Group>
      <Timeline active={timelineActive} bulletSize={24} lineWidth={2}>
        {stages.map((stage) => {
          const actor = actorForStage(actors, stage.stageAction)
          const isActive = stage.status === 'active'
          const color = stage.status === 'done' ? 'green' : stage.status === 'held' ? 'orange' : isActive ? 'indigo' : 'gray'
          const label = stage.status === 'done' ? 'Done' : stage.status === 'skipped' ? 'Skipped' : stage.status === 'held' ? 'Needs attention' : isActive ? 'In progress' : 'Not yet'
          const how = proofWords(stage.proof)
          const actual = whoDid?.[stage.key]
          const who = actual || ((stage.stageAction || stage.key === 'ATTENDANCE_REPORT') && !actorsLoading ? actorDisplay(actor, { people, stageAction: stage.stageAction, stageKey: stage.key, assigneeName, hasAssignee, fieldJob: isFieldJobTimeline(stages) }) : undefined)
          const needsSomeone = !actual && Boolean(stage.stageAction) && actorNeedsAssignment(actor) && !who?.includes('assigned field worker')
          const items = media?.[stage.key] || []
          const canAdd = Boolean(onAddPhoto && photoSteps?.includes(stage.key) && stage.status !== 'skipped')
          const ownEdit = stageEdit?.[stage.key]
          const canEdit = Boolean(
            ownEdit ||
            onEditStep &&
              photoSteps &&
              !photoSteps.includes(stage.key) &&
              stage.status !== 'skipped' &&
              !(stage.key === 'CLIENT_INVOICE' && editionInvoicesKeptOutside()),
          )
          return (
            <Timeline.Item
              key={stage.key}
              bullet={stage.status === 'done' ? <IconCheck size={12} /> : stage.status === 'skipped' ? <IconMinus size={12} /> : stage.status === 'held' ? <IconAlertTriangle size={12} /> : isActive ? <IconClock size={12} /> : undefined}
              color={color}
              title={(
                <Group gap="xs">
                  <Text size="sm" fw={isActive ? 700 : 500}>{stage.label}</Text>
                  {isActive && <Badge size="xs" color="indigo">Current step</Badge>}
                </Group>
              )}
            >
              <Group gap="xs" mt={4} wrap="wrap">
                <Badge size="xs" color={color} variant="light">
                  {label}
                </Badge>
                {how && <Text size="xs" c="dimmed">{how}</Text>}
              </Group>
              {stage.note && <Text size="xs" c={stage.status === 'held' ? 'orange' : 'dimmed'} mt={4}>{stage.note}</Text>}
              {who && (
                <Group gap={6} mt={6} wrap="nowrap">
                  <IconUser size={14} />
                  <Text size="xs" c={needsSomeone ? 'orange' : 'dimmed'}>
                    Who: {who}
                  </Text>
                </Group>
              )}
              {stage.at && <Text size="xs" c="dimmed" mt={4}>{formatTxnTime(stage.at)}</Text>}
              <RelatedWorkLinks links={links?.[stage.key]} />
              {stageExtra?.[stage.key]}
              {(items.length > 0 || canAdd) && (
                <Group gap={6} mt={8} wrap="wrap" align="flex-start">
                  {items.map((item, index) => (
                    <UnstyledButton key={`${stage.key}-${index}`} onClick={() => setPreview(item)} aria-label={`Open ${item.label}`}>
                      <Stack gap={2} align="center" maw={72}>
                        {(item.src && !item.record) || item.photo ? (
                          <IntakePhoto
                            src={item.src}
                            photo={item.photo}
                            record={item.record}
                            intakeFile={item.intakeFile}
                            load={previewIntakeFile}
                            alt={item.label}
                            w={48}
                            h={48}
                          />
                        ) : (
                          <Paper withBorder radius="sm" w={48} h={48} style={{ display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                            <IconFileText size={20} />
                          </Paper>
                        )}
                        <Text size="xs" c="dimmed" ta="center" lineClamp={2}>{item.label}</Text>
                      </Stack>
                    </UnstyledButton>
                  ))}
                  {canAdd && (
                    <Stack gap={2} align="center" maw={72}>
                      <ActionIcon
                        variant="light"
                        radius="sm"
                        size={48}
                        aria-label={`Add a photo to ${stage.label}`}
                        onClick={() => onAddPhoto!(stage.key)}
                        style={{ border: '1px dashed var(--mantine-color-default-border)' }}
                      >
                        <IconPlus size={24} />
                      </ActionIcon>
                      <Text size="xs" c="dimmed" ta="center">Add photo</Text>
                    </Stack>
                  )}
                </Group>
              )}
              {canEdit && (
                <Button
                  variant={stageEditLabel?.[stage.key]?.startsWith('Add') ? 'light' : 'default'}
                  radius="xl"
                  mt={6}
                  leftSection={stageEditLabel?.[stage.key]?.startsWith('Add') ? <IconPlus size={18} /> : undefined}
                  onClick={() => (ownEdit ? ownEdit() : onEditStep?.(stage.key))}
                >
                  {stageEditLabel?.[stage.key] || 'Edit'}
                </Button>
              )}
            </Timeline.Item>
          )
        })}
      </Timeline>
      <Modal opened={Boolean(preview)} onClose={() => setPreview(null)} title={preview?.label} size="lg" centered zIndex={1000}>
        <Stack gap="sm">
          {((preview?.src && !preview.record) || preview?.photo) && (
            <IntakePhoto
              src={preview.src}
              photo={preview.photo || Boolean(preview.src)}
              record={preview.record}
              intakeFile={preview.intakeFile}
              load={previewIntakeFile}
              alt={preview.label}
              mah="70vh"
              fit="contain"
            />
          )}
          {preview?.lines?.map((line) => (
            <Text key={line} size="sm">{line}</Text>
          ))}
          {preview?.href && (
            <Button onClick={() => openDataUrlFile(preview.href!, preview.label)} variant="light" radius="xl">
              Open file
            </Button>
          )}
          {preview?.intakeFile && onOpenIntakeFile && (
            <Button
              variant="light"
              radius="xl"
              loading={opening}
              onClick={async () => {
                setOpening(true)
                try {
                  await onOpenIntakeFile(preview.intakeFile!)
                } finally {
                  setOpening(false)
                }
              }}
            >
              Open file
            </Button>
          )}
          {!preview?.src && !preview?.lines?.length && (
            <Text size="sm" c="dimmed">Nothing else was recorded for this.</Text>
          )}
        </Stack>
      </Modal>
    </>
  )
}
