import { useState, type ReactNode } from 'react'
import { Alert, Badge, Button, FileInput, Group, Paper, Select, Stack, Text } from '@mantine/core'
import { IconFileImport } from '@tabler/icons-react'

import type { OldSystemImportKindInfo, OldSystemImportPreview, OldSystemImportResult } from '../../../src/config/accountsImport'
import { RowLine } from './ImportData'

type Notify = (message: string, tone: 'success' | 'error' | 'info') => void

/**
 * Brings in a file from another system (Xero invoices and bills, SenseHR staff and absence): pick
 * what is in it, choose the file, read what will happen, then save. Nothing is saved before the
 * office confirms, and the same file twice adds nothing. Same words and steps on both apps.
 */
export function OldSystemImport<K extends string>({
  kinds,
  surface,
  notify,
  preview: runPreview,
  commit,
  whereItWent,
  extra,
  onDone,
}: {
  kinds: Array<OldSystemImportKindInfo<K>>
  surface: 'portal' | 'phone'
  notify: Notify
  preview: (kind: K, content: string) => Promise<OldSystemImportPreview<K>>
  commit: (kind: K, content: string) => Promise<OldSystemImportResult<K>>
  whereItWent: Record<K, string>
  /** Extra settings shown above the file, e.g. the date the balances were brought in. */
  extra?: ReactNode
  onDone?: () => void
}) {
  const size = surface === 'phone' ? 'md' : 'sm'
  const [kind, setKind] = useState<K>(kinds[0].kind)
  const [file, setFile] = useState<File | null>(null)
  const [content, setContent] = useState('')
  const [preview, setPreview] = useState<OldSystemImportPreview<K> | null>(null)
  const [result, setResult] = useState<OldSystemImportResult<K> | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const info = kinds.find((entry) => entry.kind === kind) || kinds[0]

  const check = async (nextKind: K, text: string) => {
    if (!text) return
    setBusy(true)
    setError('')
    setResult(null)
    try {
      setPreview(await runPreview(nextKind, text))
    } catch (cause) {
      setPreview(null)
      setError(cause instanceof Error ? cause.message : 'The file could not be read.')
    } finally {
      setBusy(false)
    }
  }

  const pickFile = async (picked: File | null) => {
    setFile(picked)
    setPreview(null)
    setResult(null)
    setError('')
    if (!picked) {
      setContent('')
      return
    }
    try {
      const text = await picked.text()
      setContent(text)
      await check(kind, text)
    } catch {
      setError('The file could not be read. Save it as CSV and try again.')
    }
  }

  const save = async () => {
    if (!content || !preview) return
    setBusy(true)
    setError('')
    try {
      const done = await commit(kind, content)
      setResult(done)
      setPreview(null)
      setFile(null)
      setContent('')
      notify(`${done.added} added${done.alreadyThere ? `, ${done.alreadyThere} already here` : ''}.`, done.added ? 'success' : 'info')
      onDone?.()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'The import did not finish. Nothing was lost; check the file and try again.')
    } finally {
      setBusy(false)
    }
  }

  const problems = (preview?.rows || []).filter((row) => row.status === 'problem')
  const noted = (preview?.rows || []).filter((row) => row.status === 'new' && row.note)
  const sample = (preview?.rows || []).filter((row) => row.status === 'new' && !row.note).slice(0, 5)
  const facts = result?.facts || preview?.facts || []

  return (
    <Stack gap="sm">
      <Select
        size={size}
        label="What is in the file"
        allowDeselect={false}
        data={kinds.map((entry) => ({ value: entry.kind, label: entry.label }))}
        value={kind}
        onChange={(value) => {
          const next = kinds.find((entry) => entry.kind === value)
          if (!next) return
          setKind(next.kind)
          setResult(null)
          void check(next.kind, content)
        }}
      />
      <Text size="sm">{info.summary}</Text>
      <Text size="xs" c="dimmed">
        {info.howToExport} Columns we look for: {info.columns.join(', ')}.
      </Text>
      {extra}
      <FileInput
        size={size}
        label="File"
        placeholder="Choose a CSV file"
        accept=".csv,.txt,text/csv,text/plain"
        clearable
        value={file}
        leftSection={<IconFileImport size={18} />}
        onChange={(picked) => void pickFile(picked)}
        styles={{ input: { minHeight: 48 } }}
      />

      {error && (
        <Alert color="danger" variant="light" title="This file cannot be brought in">
          {error}
        </Alert>
      )}

      {preview && (
        <Paper withBorder radius="md" p="md">
          <Stack gap="sm">
            <Group gap={6}>
              <Badge variant="light" color="success">
                {preview.counts.new} to add
              </Badge>
              {preview.counts.exists > 0 && (
                <Badge variant="light" color="gray">
                  {preview.counts.exists} already here
                </Badge>
              )}
              {preview.counts.problem > 0 && (
                <Badge variant="light" color="danger">
                  {preview.counts.problem} with a problem
                </Badge>
              )}
            </Group>
            {preview.missing.length > 0 ? (
              <Alert color="danger" variant="light" title="A column is missing">
                The file needs a {preview.missing.join(' and a ')} column. Check the first row of the file.
              </Alert>
            ) : (
              <Text size="xs" c="dimmed">
                We read: {preview.understood.map((entry) => `${entry.column} as ${entry.meaning.toLowerCase()}`).join(' · ')}
                {preview.ignored.length > 0 ? `. Not used: ${preview.ignored.join(', ')}` : ''}
              </Text>
            )}
            {facts.length > 0 && <Facts facts={facts} />}
            {[
              { title: 'These rows will be skipped', rows: problems, max: 20 },
              { title: 'Worth a look', rows: noted, max: 8 },
              { title: 'For example', rows: sample, max: 5 },
            ]
              .filter((group) => group.rows.length > 0)
              .map((group) => (
                <Stack key={group.title} gap={6}>
                  <Text size="sm" fw={500}>
                    {group.title}
                  </Text>
                  {group.rows.slice(0, group.max).map((row) => (
                    <RowLine key={row.row} row={row} surface={surface} />
                  ))}
                  {group.rows.length > group.max && (
                    <Text size="xs" c="dimmed">
                      And {group.rows.length - group.max} more.
                    </Text>
                  )}
                </Stack>
              ))}
            <Group grow={surface === 'phone'}>
              <Button
                size={size}
                radius="xl"
                mih={48}
                loading={busy}
                disabled={preview.counts.new === 0 || preview.missing.length > 0}
                onClick={() => void save()}
              >
                {preview.counts.new === 0 ? 'Nothing new to add' : `Add ${preview.counts.new} ${info.label.toLowerCase()}`}
              </Button>
              <Button
                size={size}
                radius="xl"
                mih={48}
                variant="default"
                onClick={() => {
                  setFile(null)
                  setContent('')
                  setPreview(null)
                }}
              >
                Cancel
              </Button>
            </Group>
          </Stack>
        </Paper>
      )}

      {result && (
        <Alert color={result.problems ? 'warning' : 'success'} variant="light" title={`${result.label}: ${result.added} added`}>
          <Stack gap={4}>
            {result.alreadyThere > 0 && <Text size="sm">{result.alreadyThere} were already here and were left alone.</Text>}
            {result.problems > 0 && <Text size="sm">{result.problems} could not be added and were skipped.</Text>}
            <Text size="sm">{whereItWent[result.kind]}</Text>
          </Stack>
        </Alert>
      )}
    </Stack>
  )
}

function Facts({ facts }: { facts: OldSystemImportPreview['facts'] }) {
  return (
    <Stack gap={4}>
      {facts.map((fact) => (
        <Group key={fact.label} justify="space-between" wrap="nowrap" gap="sm">
          <Text size="sm" c={fact.tone === 'warn' ? 'warning' : undefined}>
            {fact.label}
          </Text>
          <Text size="sm" fw={500} c={fact.tone === 'warn' ? 'warning' : fact.tone === 'ok' ? 'success' : undefined} ta="right">
            {fact.value}
          </Text>
        </Group>
      ))}
    </Stack>
  )
}
