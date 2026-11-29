import React, { useCallback, useEffect, useMemo, useState } from 'react'
import { Alert, Badge, Button, FileInput, Group, Paper, SegmentedControl, Select, SimpleGrid, Stack, Text, TextInput } from '@mantine/core'
import { IconBuildingBank, IconFileImport, IconPlus } from '@tabler/icons-react'

import { FinanceListRows, FinanceViewToggle, useFinanceListView, type FinanceListRow } from '../FinanceList'
import { BooksSheet } from './BooksSheet'
import {
  bookDate,
  money,
  type BankAccountView,
  type BooksApi,
  type LedgerAccount,
  type LineJournalKind,
  type MatchSuggestion,
  type StatementLineView,
  type StatementPreview,
} from './booksApi'

type Notify = (message: string, tone: 'success' | 'error' | 'info') => void
type Filter = 'unmatched' | 'matched' | 'all'

const RECORD_AS: Array<{ value: LineJournalKind; label: string }> = [
  { value: 'bank_charges', label: 'Bank charge' },
  { value: 'interest', label: 'Interest' },
  { value: 'transfer', label: 'Moved to another of our accounts' },
  { value: 'other', label: 'Something else' },
]

const errorText = (cause: unknown, fallback: string) => (cause instanceof Error ? cause.message : fallback)

function AddAccount({ api, surface, notify, onAdded }: { api: BooksApi; surface: 'portal' | 'phone'; notify: Notify; onAdded: (account: BankAccountView) => void }) {
  const size = surface === 'phone' ? 'md' : 'sm'
  const [name, setName] = useState('Business current account')
  const [sortCode, setSortCode] = useState('')
  const [accountNumber, setAccountNumber] = useState('')
  const [busy, setBusy] = useState(false)
  const save = async () => {
    setBusy(true)
    try {
      const account = await api.addBankAccount({ name: name.trim(), sortCode: sortCode.trim() || undefined, accountNumber: accountNumber.trim() || undefined })
      notify(`${account.name} added.`, 'success')
      onAdded(account)
    } catch (cause) {
      notify(errorText(cause, 'The account could not be added.'), 'error')
    } finally {
      setBusy(false)
    }
  }
  return (
    <Stack gap="sm">
      <TextInput size={size} label="Name" value={name} onChange={(e) => setName(e.currentTarget.value)} />
      <Group grow>
        <TextInput size={size} label="Sort code" placeholder="12-34-56" value={sortCode} onChange={(e) => setSortCode(e.currentTarget.value)} />
        <TextInput size={size} label="Account number" description="Only the last 4 digits are kept" value={accountNumber} onChange={(e) => setAccountNumber(e.currentTarget.value)} />
      </Group>
      <Button size={size} radius="xl" mih={surface === 'phone' ? 48 : undefined} onClick={() => void save()} loading={busy} disabled={!name.trim()}>
        Add account
      </Button>
    </Stack>
  )
}

function ImportStatement({ api, account, surface, notify, onDone }: { api: BooksApi; account: BankAccountView; surface: 'portal' | 'phone'; notify: Notify; onDone: () => void }) {
  const size = surface === 'phone' ? 'md' : 'sm'
  const [file, setFile] = useState<File | null>(null)
  const [content, setContent] = useState('')
  const [preview, setPreview] = useState<StatementPreview | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const pick = async (picked: File | null) => {
    setFile(picked)
    setPreview(null)
    setError('')
    if (!picked) return
    setBusy(true)
    try {
      const text = await picked.text()
      setContent(text)
      setPreview(await api.previewStatement(account.id, text))
    } catch (cause) {
      setError(errorText(cause, 'The file could not be read. Download it from your bank as CSV and try again.'))
    } finally {
      setBusy(false)
    }
  }
  const commit = async () => {
    setBusy(true)
    try {
      const done = await api.importStatement(account.id, content)
      notify(`${done.added} lines added${done.duplicates ? `, ${done.duplicates} already here` : ''}.`, done.added ? 'success' : 'info')
      onDone()
    } catch (cause) {
      setError(errorText(cause, 'The statement was not saved. Nothing was lost; try again.'))
    } finally {
      setBusy(false)
    }
  }
  const sample = (preview?.rows || []).filter((row) => !row.duplicate && !row.problem).slice(0, 5)
  const problems = (preview?.rows || []).filter((row) => row.problem)
  return (
    <Stack gap="sm">
      <Text size="sm" c="dimmed">
        Download the statement from your online banking as a CSV file. Lines already brought in are skipped, so an overlapping statement is fine.
      </Text>
      <FileInput size={size} label="Statement file" placeholder="Choose a CSV file" accept=".csv,text/csv" value={file} onChange={(f) => void pick(f)} leftSection={<IconFileImport size={18} />} clearable />
      {error && <Alert color="danger" variant="light">{error}</Alert>}
      {preview && (
        <Paper withBorder radius="md" p="sm">
          <Group gap="xs" mb="xs">
            <Badge color="success" variant="light">{preview.newLines} new</Badge>
            {preview.duplicates > 0 && <Badge color="gray" variant="light">{preview.duplicates} already here</Badge>}
            {preview.problems > 0 && <Badge color="warning" variant="light">{preview.problems} skipped</Badge>}
          </Group>
          <Stack gap={4}>
            {sample.map((row) => (
              <Group key={row.line} justify="space-between" wrap="nowrap" mih={surface === 'phone' ? 48 : undefined}>
                <Text size="sm" lineClamp={1}>
                  <Text span c="dimmed">{bookDate(row.date)} · </Text>
                  {row.description || row.reference}
                </Text>
                <Text size="sm" c={Number(row.amount) < 0 ? 'danger' : 'success'} style={{ whiteSpace: 'nowrap' }}>{money(row.amount, account.currency)}</Text>
              </Group>
            ))}
            {problems.slice(0, 3).map((row) => (
              <Text key={`p${row.line}`} size="xs" c="warning">Row {row.line}: {row.problem}</Text>
            ))}
          </Stack>
        </Paper>
      )}
      <Button size={size} radius="xl" mih={surface === 'phone' ? 48 : undefined} onClick={() => void commit()} loading={busy} disabled={!preview || preview.newLines === 0}>
        {preview ? `Add ${preview.newLines} lines` : 'Add lines'}
      </Button>
    </Stack>
  )
}

function LineSheetBody({
  api,
  line,
  account,
  accounts,
  chart,
  surface,
  notify,
  onChanged,
}: {
  api: BooksApi
  line: StatementLineView
  account: BankAccountView
  accounts: BankAccountView[]
  chart: LedgerAccount[]
  surface: 'portal' | 'phone'
  notify: Notify
  onChanged: () => void
}) {
  const size = surface === 'phone' ? 'md' : 'sm'
  const [suggestions, setSuggestions] = useState<MatchSuggestion[] | null>(null)
  const [kind, setKind] = useState<LineJournalKind | null>(null)
  const [target, setTarget] = useState<string | null>(null)
  const [busy, setBusy] = useState('')
  useEffect(() => {
    if (line.status !== 'unmatched') return
    api.suggestions(line.id).then(setSuggestions).catch(() => setSuggestions([]))
  }, [api, line.id, line.status])
  const act = async (key: string, work: () => Promise<unknown>, done: string) => {
    setBusy(key)
    try {
      await work()
      notify(done, 'success')
      onChanged()
    } catch (cause) {
      notify(errorText(cause, 'That did not work. Try again.'), 'error')
    } finally {
      setBusy('')
    }
  }
  const touch = surface === 'phone' ? 48 : undefined
  const otherAccounts = accounts.filter((a) => a.id !== account.id)
  const chartChoices = chart
    .filter((a) => a.active && !['bank', 'debtors', 'creditors'].includes(String(a.systemKey)))
    .map((a) => ({ value: a.id, label: `${a.code} ${a.name}` }))
  return (
    <Stack gap="md">
      <Paper withBorder radius="md" p="sm">
        <Group justify="space-between" wrap="nowrap">
          <div>
            <Text fw={500}>{line.description || line.reference || 'Bank line'}</Text>
            <Text size="sm" c="dimmed">{bookDate(line.date)}{line.reference ? ` · ${line.reference}` : ''}</Text>
          </div>
          <Text fw={500} c={line.amount < 0 ? 'danger' : 'success'} style={{ whiteSpace: 'nowrap' }}>{money(line.amount, account.currency)}</Text>
        </Group>
      </Paper>
      {line.status === 'matched' ? (
        <>
          <Text size="sm">{line.match?.label || 'Matched'}</Text>
          <Button size={size} radius="xl" mih={touch} variant="default" loading={busy === 'undo'} onClick={() => void act('undo', () => api.unmatchLine(line.id), 'Match undone.')}>
            Undo match
          </Button>
        </>
      ) : (
        <>
          <div>
            <Text fw={500} mb={4}>Is it one of these?</Text>
            {suggestions === null ? (
              <Text size="sm" c="dimmed">Looking…</Text>
            ) : suggestions.length === 0 ? (
              <Text size="sm" c="dimmed">No payment in the books has this amount near this date.</Text>
            ) : (
              <Stack gap="xs">
                {suggestions.map((s) => (
                  <Paper key={s.targetId} withBorder radius="md" p="sm">
                    <Group justify="space-between" wrap="nowrap" gap="sm">
                      <div style={{ minWidth: 0 }}>
                        <Text size="sm" fw={500} lineClamp={1}>{s.label}</Text>
                        <Text size="xs" c="dimmed">{bookDate(s.date)} · {s.why}</Text>
                      </div>
                      <Button size={size} radius="xl" mih={touch} loading={busy === s.targetId} onClick={() => void act(s.targetId, () => api.matchLine(line.id, s.targetId), 'Matched.')}>
                        Match
                      </Button>
                    </Group>
                  </Paper>
                ))}
              </Stack>
            )}
          </div>
          <div>
            <Text fw={500} mb={4}>Or record it as</Text>
            <Stack gap="xs">
              <Select size={size} placeholder="Choose" data={RECORD_AS} value={kind} onChange={(v) => { setKind(v as LineJournalKind | null); setTarget(null) }} allowDeselect={false} />
              {kind === 'transfer' && (
                <Select size={size} label="Which account" data={otherAccounts.map((a) => ({ value: a.id, label: a.name }))} value={target} onChange={(v) => setTarget(v ? String(v) : null)} nothingFoundMessage="Add the other account first" />
              )}
              {kind === 'other' && <Select size={size} label="Which account in the books" searchable data={chartChoices} value={target} onChange={(v) => setTarget(v ? String(v) : null)} />}
              <Button
                size={size}
                radius="xl"
                mih={touch}
                variant="light"
                disabled={!kind || ((kind === 'transfer' || kind === 'other') && !target)}
                loading={busy === 'record'}
                onClick={() =>
                  void act(
                    'record',
                    () => api.postLine(line.id, { kind: kind!, accountId: kind === 'other' ? target || undefined : undefined, toBankAccountId: kind === 'transfer' ? target || undefined : undefined }),
                    'Recorded.',
                  )
                }
              >
                Record
              </Button>
            </Stack>
          </div>
        </>
      )}
    </Stack>
  )
}

/**
 * Bank accounts, statements brought in from a CSV, and matching each line to a payment already in
 * the books. Same steps and words on the portal and the phone.
 */
export function BooksBank({ api, surface, notify }: { api: BooksApi | null; surface: 'portal' | 'phone'; notify: Notify }) {
  const size = surface === 'phone' ? 'md' : 'sm'
  const [accounts, setAccounts] = useState<BankAccountView[] | null>(null)
  const [accountId, setAccountId] = useState<string | null>(null)
  const [lines, setLines] = useState<StatementLineView[]>([])
  const [chart, setChart] = useState<LedgerAccount[]>([])
  const [filter, setFilter] = useState<Filter>('unmatched')
  const [sheet, setSheet] = useState<'add' | 'import' | null>(null)
  const [openLine, setOpenLine] = useState<StatementLineView | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [view, setView] = useFinanceListView()
  const account = accounts?.find((a) => a.id === accountId) || null

  const loadAccounts = useCallback(async () => {
    if (!api) return
    try {
      const list = await api.bankAccounts()
      setAccounts(list)
      setAccountId((current) => (current && list.some((a) => a.id === current) ? current : list[0]?.id || null))
    } catch (cause) {
      setAccounts([])
      setError(errorText(cause, 'Bank accounts could not be loaded.'))
    }
  }, [api])

  const loadLines = useCallback(async () => {
    if (!api || !accountId) return
    setLoading(true)
    try {
      setLines((await api.statementLines(accountId, filter === 'all' ? undefined : filter)).items)
    } catch (cause) {
      setError(errorText(cause, 'Statement lines could not be loaded.'))
    } finally {
      setLoading(false)
    }
  }, [api, accountId, filter])

  useEffect(() => void loadAccounts(), [loadAccounts])
  useEffect(() => void loadLines(), [loadLines])
  useEffect(() => {
    api?.accounts().then(setChart).catch(() => setChart([]))
  }, [api])

  const refresh = () => {
    setSheet(null)
    setOpenLine(null)
    void loadAccounts()
    void loadLines()
  }

  const rows: FinanceListRow[] = useMemo(
    () =>
      lines.map((line) => ({
        id: line.id,
        title: line.description || line.reference || 'Bank line',
        flowLabel: line.amount < 0 ? 'Money out' : 'Money in',
        flowColor: line.amount < 0 ? 'orange' : 'teal',
        status: line.status === 'matched' ? 'Matched' : 'To match',
        statusColor: line.status === 'matched' ? 'success' : 'warning',
        dateLabel: bookDate(line.date),
        dateValue: line.date,
        note: line.match?.label || line.reference,
        amountLabel: money(line.amount, account?.currency),
        amountValue: line.amount,
        onClick: () => setOpenLine(line),
      })),
    [lines, account?.currency],
  )

  if (!api) return null
  if (accounts && accounts.length === 0) {
    return (
      <Paper withBorder radius="md" p="md">
        <Group gap="xs" mb="xs">
          <IconBuildingBank size={24} />
          <Text fw={500}>Add your bank account</Text>
        </Group>
        <Text size="sm" c="dimmed" mb="md">
          Then bring in a statement and tick off each line against the payments already in your books.
        </Text>
        {error && <Alert color="danger" variant="light" mb="sm">{error}</Alert>}
        <AddAccount api={api} surface={surface} notify={notify} onAdded={() => void loadAccounts()} />
      </Paper>
    )
  }

  return (
    <Stack gap="md">
      {error && <Alert color="danger" variant="light">{error}</Alert>}
      <Group justify="space-between" align="flex-end" wrap="wrap" gap="sm">
        {accounts && accounts.length > 1 ? (
          <Select size={size} label="Account" data={accounts.map((a) => ({ value: a.id, label: a.name }))} value={accountId} onChange={(v) => v && setAccountId(String(v))} allowDeselect={false} />
        ) : (
          <Text fw={500}>{account?.name}</Text>
        )}
        <Group gap="xs">
          <Button size={size} radius="xl" mih={surface === 'phone' ? 48 : undefined} leftSection={<IconFileImport size={18} />} onClick={() => setSheet('import')} disabled={!account}>
            Bring in a statement
          </Button>
          <Button size={size} radius="xl" mih={surface === 'phone' ? 48 : undefined} variant="default" leftSection={<IconPlus size={18} />} onClick={() => setSheet('add')}>
            Add account
          </Button>
        </Group>
      </Group>
      {account && (
        <SimpleGrid cols={{ base: 2, sm: 4 }} spacing="sm">
          <Paper withBorder radius="md" p="sm">
            <Text size="xs" c="dimmed">Bank says</Text>
            <Text fw={500}>{account.statementBalance === undefined ? '—' : money(account.statementBalance, account.currency)}</Text>
          </Paper>
          <Paper withBorder radius="md" p="sm">
            <Text size="xs" c="dimmed">Books say</Text>
            <Text fw={500}>{money(account.booksBalance, account.currency)}</Text>
          </Paper>
          <Paper withBorder radius="md" p="sm">
            <Text size="xs" c="dimmed">To match</Text>
            <Text fw={500}>{account.unmatched} of {account.lines}</Text>
          </Paper>
          <Paper withBorder radius="md" p="sm">
            <Text size="xs" c="dimmed">All matched up to</Text>
            <Text fw={500}>{account.reconciledTo ? bookDate(account.reconciledTo) : '—'}</Text>
          </Paper>
        </SimpleGrid>
      )}
      <Group justify="space-between" wrap="wrap" gap="sm">
        <SegmentedControl
          size={size}
          value={filter}
          onChange={(v) => setFilter(v as Filter)}
          data={[
            { value: 'unmatched', label: 'To match' },
            { value: 'matched', label: 'Matched' },
            { value: 'all', label: 'All' },
          ]}
        />
        <FinanceViewToggle view={view} onChange={setView} />
      </Group>
      <FinanceListRows
        rows={rows}
        view={view}
        noteLabel="Reference"
        loading={loading}
        compact={surface === 'phone'}
        empty={<Text size="sm" c="dimmed" ta="center" py="lg">{filter === 'unmatched' ? 'Nothing to match. Bring in a newer statement when you have one.' : 'No lines yet.'}</Text>}
      />
      <BooksSheet opened={sheet === 'add'} onClose={() => setSheet(null)} title="Add a bank account" surface={surface}>
        <AddAccount api={api} surface={surface} notify={notify} onAdded={(a) => { setAccountId(a.id); refresh() }} />
      </BooksSheet>
      <BooksSheet opened={sheet === 'import'} onClose={() => setSheet(null)} title="Bring in a statement" surface={surface}>
        {account && <ImportStatement api={api} account={account} surface={surface} notify={notify} onDone={refresh} />}
      </BooksSheet>
      <BooksSheet opened={Boolean(openLine)} onClose={() => setOpenLine(null)} title={openLine?.status === 'matched' ? 'Matched line' : 'Match this line'} surface={surface}>
        {openLine && account && accounts && (
          <LineSheetBody key={openLine.id} api={api} line={openLine} account={account} accounts={accounts} chart={chart} surface={surface} notify={notify} onChanged={refresh} />
        )}
      </BooksSheet>
    </Stack>
  )
}
