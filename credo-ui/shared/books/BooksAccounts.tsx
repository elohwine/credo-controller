import React, { useCallback, useEffect, useMemo, useState } from 'react'
import { Alert, Badge, Button, FileInput, Group, Paper, Select, Stack, Text, TextInput } from '@mantine/core'
import { IconFileImport, IconLock, IconLockOpen, IconPlus } from '@tabler/icons-react'

import { DataTable, useClientList, useListState, type DataColumn } from '../DataTable'
import { FinanceViewToggle, useFinanceListView } from '../FinanceList'
import { BooksSheet } from './BooksSheet'
import { OldSystemImport } from '../operations/OldSystemImport'
import { ACCOUNTS_WHERE_IT_WENT } from '../connected/ConnectedPanels'
import { ACCOUNTS_IMPORT_KIND_INFO } from '../../../src/config/accountsImport'
import {
  monthName,
  money,
  type BooksApi,
  type LedgerAccount,
  type LedgerAccountType,
  type OpeningBalancePreview,
  type PeriodView,
} from './booksApi'

type Notify = (message: string, tone: 'success' | 'error' | 'info') => void

const TYPE_WORDS: Record<LedgerAccountType, string> = {
  asset: 'Something we own',
  liability: 'Something we owe',
  equity: 'Owners',
  income: 'Money coming in',
  expense: 'Cost',
}

interface ChartRow {
  id: string
  code: string
  name: string
  type: LedgerAccountType
  balance: number
}

const errorText = (cause: unknown, fallback: string) => (cause instanceof Error ? cause.message : fallback)

/** The last twelve months that have ended, newest first. */
function endedMonths(): string[] {
  const out: string[] = []
  const d = new Date()
  d.setUTCDate(1)
  for (let i = 0; i < 12; i++) {
    d.setUTCMonth(d.getUTCMonth() - 1)
    out.push(d.toISOString().slice(0, 7))
  }
  return out
}

function OpeningBalances({ api, surface, notify, onDone }: { api: BooksApi; surface: 'portal' | 'phone'; notify: Notify; onDone: () => void }) {
  const size = surface === 'phone' ? 'md' : 'sm'
  const [asOf, setAsOf] = useState('')
  const [content, setContent] = useState('')
  const [file, setFile] = useState<File | null>(null)
  const [preview, setPreview] = useState<OpeningBalancePreview | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const check = async (text: string, date: string) => {
    if (!text || !date) return
    setBusy(true)
    setError('')
    try {
      setPreview(await api.previewOpening(text, date))
    } catch (cause) {
      setPreview(null)
      setError(errorText(cause, 'The file could not be read.'))
    } finally {
      setBusy(false)
    }
  }
  const save = async () => {
    setBusy(true)
    try {
      await api.importOpening(content, asOf)
      notify('Opening balances saved.', 'success')
      onDone()
    } catch (cause) {
      setError(errorText(cause, 'The opening balances were not saved.'))
    } finally {
      setBusy(false)
    }
  }
  const problems = (preview?.rows || []).filter((row) => row.problem)
  return (
    <Stack gap="sm">
      <Text size="sm" c="dimmed">
        Export the trial balance from Xero (or your old system) on the day before you start using these books, as CSV. Bringing in a new file replaces the last one.
      </Text>
      <TextInput
        type="date"
        size={size}
        label="Balances as at"
        value={asOf}
        onChange={(e) => {
          setAsOf(e.currentTarget.value)
          void check(content, e.currentTarget.value)
        }}
      />
      <FileInput
        size={size}
        label="Trial balance file"
        placeholder="Choose a CSV file"
        accept=".csv,text/csv"
        value={file}
        leftSection={<IconFileImport size={18} />}
        onChange={async (picked) => {
          setFile(picked)
          setPreview(null)
          if (!picked) return
          const text = await picked.text()
          setContent(text)
          void check(text, asOf)
        }}
      />
      {error && <Alert color="danger" variant="light">{error}</Alert>}
      {preview && (
        <Paper withBorder radius="md" p="sm">
          <Group justify="space-between">
            <Text size="sm">Debits {money(preview.totalDebit)}</Text>
            <Text size="sm">Credits {money(preview.totalCredit)}</Text>
          </Group>
          {preview.difference !== 0 && (
            <Text size="xs" c="dimmed" mt={4}>
              The file is out by {money(Math.abs(preview.difference))}. That goes to "Opening balance adjustments" for your accountant to clear.
            </Text>
          )}
          {problems.slice(0, 5).map((row) => (
            <Text key={row.line} size="xs" c="warning" mt={4}>
              Row {row.line} ({row.account}): {row.problem}
            </Text>
          ))}
        </Paper>
      )}
      <Button size={size} radius="xl" mih={surface === 'phone' ? 48 : undefined} onClick={() => void save()} loading={busy} disabled={!preview?.ready}>
        Save opening balances
      </Button>
    </Stack>
  )
}

function UnpaidInvoicesAndBills({ api, surface, notify, onDone }: { api: BooksApi; surface: 'portal' | 'phone'; notify: Notify; onDone: () => void }) {
  const size = surface === 'phone' ? 'md' : 'sm'
  const [asOf, setAsOf] = useState('')
  return (
    <Stack gap="sm">
      <Text size="sm" c="dimmed">
        Bring in what was still unpaid in Xero when you moved, so it can be collected or paid from here. Bring in jobs first, so each invoice lands on its job.
        Anything dated up to your opening balances is already in those totals and is not counted twice.
      </Text>
      <TextInput
        type="date"
        size={size}
        label="Opening balances date"
        description="Leave empty to use the date of your opening balances. Choose it before the file."
        value={asOf}
        onChange={(e) => setAsOf(e.currentTarget.value)}
      />
      <OldSystemImport
        key={asOf}
        kinds={ACCOUNTS_IMPORT_KIND_INFO}
        surface={surface}
        notify={notify}
        preview={(kind, content) => api.previewImport(kind, content, asOf)}
        commit={(kind, content) => api.runImport(kind, content, asOf)}
        whereItWent={ACCOUNTS_WHERE_IT_WENT}
        onDone={onDone}
      />
    </Stack>
  )
}

function AddLedgerAccount({ api, surface, notify, onDone }: { api: BooksApi; surface: 'portal' | 'phone'; notify: Notify; onDone: () => void }) {
  const size = surface === 'phone' ? 'md' : 'sm'
  const [code, setCode] = useState('')
  const [name, setName] = useState('')
  const [type, setType] = useState<LedgerAccountType | null>('expense')
  const [busy, setBusy] = useState(false)
  const save = async () => {
    setBusy(true)
    try {
      await api.addAccount({ code: code.trim(), name: name.trim(), type: type! })
      notify(`${code} ${name} added.`, 'success')
      onDone()
    } catch (cause) {
      notify(errorText(cause, 'The account could not be added.'), 'error')
    } finally {
      setBusy(false)
    }
  }
  return (
    <Stack gap="sm">
      <Group grow>
        <TextInput size={size} label="Code" placeholder="430" value={code} onChange={(e) => setCode(e.currentTarget.value)} />
        <Select size={size} label="Kind" data={Object.entries(TYPE_WORDS).map(([value, label]) => ({ value, label }))} value={type} onChange={(v) => setType(v as LedgerAccountType)} allowDeselect={false} />
      </Group>
      <TextInput size={size} label="Name" placeholder="Fuel" value={name} onChange={(e) => setName(e.currentTarget.value)} />
      <Button size={size} radius="xl" mih={surface === 'phone' ? 48 : undefined} onClick={() => void save()} loading={busy} disabled={!code.trim() || !name.trim() || !type}>
        Add account
      </Button>
    </Stack>
  )
}

/**
 * The chart of accounts with today's balances, opening balances from the old system, and closing
 * finished months so nothing changes behind the accountant's back. Same on the portal and the phone.
 */
export function BooksAccounts({
  api,
  surface,
  notify,
}: {
  api: BooksApi | null
  surface: 'portal' | 'phone'
  notify: Notify
}) {
  const size = surface === 'phone' ? 'md' : 'sm'
  const [accounts, setAccounts] = useState<LedgerAccount[]>([])
  const [balances, setBalances] = useState<Map<string, number>>(new Map())
  const [currency, setCurrency] = useState('GBP')
  const [periods, setPeriods] = useState<PeriodView[]>([])
  const [lockedThrough, setLockedThrough] = useState<string | undefined>()
  const [sheet, setSheet] = useState<'add' | 'opening' | 'unpaid' | null>(null)
  const [busy, setBusy] = useState('')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [view, setView] = useFinanceListView()

  const load = useCallback(async () => {
    if (!api) return
    setLoading(true)
    try {
      const [chart, tb, months] = await Promise.all([api.accounts(), api.trialBalance(), api.periods()])
      setAccounts(chart)
      setBalances(new Map(tb.rows.map((row) => [row.accountId, row.balance])))
      setCurrency(tb.currency)
      setPeriods(months.periods)
      setLockedThrough(months.lockedThrough)
      setError('')
    } catch (cause) {
      setError(errorText(cause, 'The books could not be loaded.'))
    } finally {
      setLoading(false)
    }
  }, [api])

  useEffect(() => void load(), [load])

  const rows: ChartRow[] = useMemo(
    () =>
      accounts.map((a) => {
        const raw = balances.get(a.id) || 0
        // Show what each account holds the way people read it: owed and earned as positive numbers.
        const balance = a.type === 'asset' || a.type === 'expense' ? raw : -raw
        return { id: a.id, code: a.code, name: a.name, type: a.type, balance: Math.round(balance * 100) / 100 }
      }),
    [accounts, balances],
  )
  const state = useListState({ pageSize: 50 })
  const sorters = useMemo(
    () => ({ code: (r: ChartRow) => r.code, name: (r: ChartRow) => r.name, type: (r: ChartRow) => r.type, balance: (r: ChartRow) => r.balance }),
    [],
  )
  const { items, paging } = useClientList(rows, sorters, state)
  const columns: Array<DataColumn<ChartRow>> = [
    { key: 'code', title: 'Code', sortable: true, nowrap: true, render: (r) => <Text size="sm">{r.code}</Text> },
    { key: 'name', title: 'Account', sortable: true, render: (r) => <Text size="sm" fw={500}>{r.name}</Text> },
    { key: 'type', title: 'Kind', sortable: true, nowrap: true, render: (r) => <Badge size="sm" variant="light" color="gray">{TYPE_WORDS[r.type]}</Badge> },
    { key: 'balance', title: 'Balance', sortable: true, align: 'right', nowrap: true, render: (r) => <Text size="sm">{money(r.balance, currency)}</Text> },
  ]

  const lockState = (period: string) => (lockedThrough && period <= lockedThrough ? 'locked' : periods.find((p) => p.period === period)?.status || 'open')
  const toggle = async (period: string) => {
    if (!api) return
    setBusy(period)
    try {
      if (lockState(period) === 'locked') {
        await api.unlockPeriod(period)
        notify(`${monthName(period)} is open again.`, 'info')
      } else {
        await api.lockPeriod(period)
        notify(`${monthName(period)} and every month before it are closed.`, 'success')
      }
      await load()
    } catch (cause) {
      notify(errorText(cause, 'That did not work.'), 'error')
    } finally {
      setBusy('')
    }
  }

  if (!api) return null
  return (
    <Stack gap="md">
      {error && <Alert color="danger" variant="light">{error}</Alert>}
      <Group justify="space-between" wrap="wrap" gap="sm">
        <Group gap="xs">
          <Button size={size} radius="xl" mih={surface === 'phone' ? 48 : undefined} leftSection={<IconFileImport size={18} />} onClick={() => setSheet('opening')}>
            Opening balances
          </Button>
          <Button size={size} radius="xl" mih={surface === 'phone' ? 48 : undefined} variant="light" leftSection={<IconFileImport size={18} />} onClick={() => setSheet('unpaid')}>
            Unpaid invoices and bills
          </Button>
          <Button size={size} radius="xl" mih={surface === 'phone' ? 48 : undefined} variant="default" leftSection={<IconPlus size={18} />} onClick={() => setSheet('add')}>
            Add account
          </Button>
        </Group>
        <FinanceViewToggle view={view} onChange={setView} />
      </Group>
      <DataTable
        rows={items}
        columns={columns}
        rowKey={(r) => r.id}
        view={view}
        renderCard={(r) => (
          <Paper withBorder radius="md" p="sm" mih={56}>
            <Group justify="space-between" wrap="nowrap">
              <div>
                <Text size="sm" fw={500}>{r.code} {r.name}</Text>
                <Text size="xs" c="dimmed">{TYPE_WORDS[r.type]}</Text>
              </div>
              <Text size="sm" fw={500} style={{ whiteSpace: 'nowrap' }}>{money(r.balance, currency)}</Text>
            </Group>
          </Paper>
        )}
        sort={state.sort}
        onSortChange={state.setSort}
        paging={paging}
        loading={loading}
        empty="No accounts yet."
        itemWord="account"
        compact={surface === 'phone'}
        minWidth={480}
      />
      <Paper withBorder radius="md" p="md">
        <Text fw={500}>Close a month</Text>
        <Text size="sm" c="dimmed" mb="sm">
          Once a month is closed nothing can be added to it. Anything late lands on the first open day instead. Closing a month closes every month before it.
        </Text>
        <Stack gap={4}>
          {endedMonths().map((period) => {
            const locked = lockState(period) === 'locked'
            return (
              <Group key={period} justify="space-between" wrap="nowrap" mih={48}>
                <Group gap="xs">
                  <Text size="sm">{monthName(period)}</Text>
                  <Badge size="sm" variant="light" color={locked ? 'gray' : 'success'}>{locked ? 'Closed' : 'Open'}</Badge>
                </Group>
                <Button
                  size={size}
                  radius="xl"
                  variant="subtle"
                  mih={surface === 'phone' ? 48 : undefined}
                  leftSection={locked ? <IconLockOpen size={18} /> : <IconLock size={18} />}
                  loading={busy === period}
                  onClick={() => void toggle(period)}
                >
                  {locked ? 'Reopen' : 'Close'}
                </Button>
              </Group>
            )
          })}
        </Stack>
      </Paper>
      <BooksSheet opened={sheet === 'opening'} onClose={() => setSheet(null)} title="Opening balances" surface={surface}>
        <OpeningBalances api={api} surface={surface} notify={notify} onDone={() => { setSheet(null); void load() }} />
      </BooksSheet>
      <BooksSheet opened={sheet === 'unpaid'} onClose={() => setSheet(null)} title="Unpaid invoices and bills" surface={surface}>
        <UnpaidInvoicesAndBills api={api} surface={surface} notify={notify} onDone={() => void load()} />
      </BooksSheet>
      <BooksSheet opened={sheet === 'add'} onClose={() => setSheet(null)} title="Add an account" surface={surface}>
        <AddLedgerAccount api={api} surface={surface} notify={notify} onDone={() => { setSheet(null); void load() }} />
      </BooksSheet>
    </Stack>
  )
}
