import React, { useCallback, useEffect, useState } from 'react'
import { Alert, Box, Button, Divider, Group, Paper, SegmentedControl, Stack, Text, TextInput } from '@mantine/core'
import { IconDownload, IconRefresh } from '@tabler/icons-react'

import {
  money,
  type BalanceSheet,
  type BooksApi,
  type CashFlowStatement,
  type IncomeStatement,
  type StatementLine,
  type VatReturn,
} from './booksApi'

export type StatementKind = 'profit' | 'balance' | 'cash' | 'vat'

export type AnyStatement = IncomeStatement | BalanceSheet | CashFlowStatement | VatReturn

const KINDS: Array<{ value: StatementKind; label: string }> = [
  { value: 'profit', label: 'Profit and loss' },
  { value: 'balance', label: 'Balance sheet' },
  { value: 'cash', label: 'Cash flow' },
  { value: 'vat', label: 'VAT' },
]

const today = () => new Date().toISOString().slice(0, 10)
const startOfYear = () => `${new Date().getUTCFullYear()}-01-01`

function Row({ label, value, strong, dimmed, indent }: { label: React.ReactNode; value: string; strong?: boolean; dimmed?: boolean; indent?: boolean }) {
  return (
    <Group justify="space-between" wrap="nowrap" gap="sm" pl={indent ? 'md' : 0} mih={32}>
      <Text size="sm" fw={strong ? 500 : 400} c={dimmed ? 'dimmed' : undefined}>
        {label}
      </Text>
      <Text size="sm" fw={strong ? 500 : 400} style={{ fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }}>
        {value}
      </Text>
    </Group>
  )
}

function Section({ title, lines, total, currency }: { title: string; lines: StatementLine[]; total: number; currency: string }) {
  return (
    <Box>
      <Text size="sm" fw={500} c="dimmed" mb={4}>
        {title}
      </Text>
      {lines.length ? (
        lines.map((line) => <Row key={`${line.section}-${line.code}-${line.name}`} indent label={line.code ? `${line.code} ${line.name}` : line.name} value={money(line.amount, currency)} />)
      ) : (
        <Row indent dimmed label="Nothing yet" value={money(0, currency)} />
      )}
      <Divider my={4} />
      <Row strong label={`Total ${title.toLowerCase()}`} value={money(total, currency)} />
    </Box>
  )
}

function Total({ label, value, currency }: { label: string; value: number; currency: string }) {
  return (
    <Paper p="sm" radius="md" bg="var(--mantine-color-default-hover)">
      <Group justify="space-between" wrap="nowrap">
        <Text fw={500}>{label}</Text>
        <Text fw={500} c={value < 0 ? 'danger' : undefined} style={{ fontVariantNumeric: 'tabular-nums' }}>
          {money(value, currency)}
        </Text>
      </Group>
    </Paper>
  )
}

const of = (lines: StatementLine[], section: string) => lines.filter((line) => line.section === section)

export function ProfitAndLoss({ report }: { report: IncomeStatement }) {
  const c = report.currency
  return (
    <Stack gap="md">
      <Section title="Sales" lines={of(report.lines, 'Sales')} total={report.revenue} currency={c} />
      <Section title="Cost of sales" lines={of(report.lines, 'Cost of sales')} total={report.costOfGoodsSold} currency={c} />
      <Total label="Gross profit" value={report.grossProfit} currency={c} />
      <Section title="Overheads" lines={of(report.lines, 'Overheads')} total={report.operatingExpenses} currency={c} />
      {report.otherIncome !== 0 && <Section title="Other income" lines={of(report.lines, 'Other income')} total={report.otherIncome} currency={c} />}
      <Total label="Net profit" value={report.netIncome} currency={c} />
    </Stack>
  )
}

export function BalanceSheetView({ report }: { report: BalanceSheet }) {
  const c = report.currency
  const equity = of(report.lines, 'Equity')
  return (
    <Stack gap="md">
      <Section title="Fixed assets" lines={of(report.lines, 'Fixed assets')} total={report.nonCurrentAssets} currency={c} />
      <Section title="Current assets" lines={of(report.lines, 'Current assets')} total={report.currentAssets} currency={c} />
      <Section title="Current liabilities" lines={of(report.lines, 'Current liabilities')} total={report.currentLiabilities} currency={c} />
      {report.nonCurrentLiabilities !== 0 && (
        <Section title="Long-term liabilities" lines={of(report.lines, 'Long-term liabilities')} total={report.nonCurrentLiabilities} currency={c} />
      )}
      <Total label="Net assets" value={Math.round((report.totalAssets - report.totalLiabilities) * 100) / 100} currency={c} />
      <Section title="Equity" lines={equity} total={report.totalEquity} currency={c} />
    </Stack>
  )
}

export function CashFlowView({ report }: { report: CashFlowStatement }) {
  const c = report.currency
  return (
    <Stack gap={4}>
      <Row label="Cash at the start" value={money(report.beginningCash, c)} />
      <Divider my={4} />
      <Row strong label="From running the business" value={money(report.cashFromOperations, c)} />
      <Row strong label="Equipment and vehicles" value={money(report.cashFromInvesting, c)} />
      {report.capitalExpenditures > 0 && <Row indent dimmed label="Bought" value={money(-report.capitalExpenditures, c)} />}
      {report.assetSales > 0 && <Row indent dimmed label="Sold" value={money(report.assetSales, c)} />}
      <Row strong label="Loans and owners" value={money(report.cashFromFinancing, c)} />
      {report.debtProceeds > 0 && <Row indent dimmed label="Loans in" value={money(report.debtProceeds, c)} />}
      {report.debtRepayments > 0 && <Row indent dimmed label="Loans repaid" value={money(-report.debtRepayments, c)} />}
      {report.dividendsPaid > 0 && <Row indent dimmed label="Paid to owners" value={money(-report.dividendsPaid, c)} />}
      <Divider my={4} />
      <Row strong label="Change in cash" value={money(report.netCashFlow, c)} />
      <Total label="Cash at the end" value={report.endingCash} currency={c} />
    </Stack>
  )
}

export function VatReturnView({ report }: { report: VatReturn }) {
  const c = report.currency
  const rows: Array<[number, string, number]> = [
    [1, 'VAT due on sales', report.box1],
    [2, 'VAT due on goods from the EU (Northern Ireland only)', report.box2],
    [3, 'Total VAT due', report.box3],
    [4, 'VAT reclaimed on purchases', report.box4],
    [6, 'Sales before VAT', report.box6],
    [7, 'Purchases before VAT', report.box7],
    [8, 'Goods sent to the EU (Northern Ireland only)', report.box8],
    [9, 'Goods from the EU (Northern Ireland only)', report.box9],
  ]
  return (
    <Stack gap={4}>
      {rows.map(([box, label, value]) => (
        <Row key={box} label={<><Text span c="dimmed">Box {box} · </Text>{label}</>} value={money(value, c)} />
      ))}
      <Total label={report.box5 >= 0 ? 'Box 5 · VAT to pay' : 'Box 5 · VAT to reclaim'} value={Math.abs(report.box5)} currency={c} />
      <Text size="xs" c="dimmed" mt="xs">
        Worked out from your books. Nothing is sent to HMRC: give these figures, or the files below, to whoever files your return.
      </Text>
    </Stack>
  )
}

/**
 * Profit and loss, balance sheet, cash flow and VAT from the books, with the files an accountant
 * asks for. Same words and order on the portal and the phone; `renderShare` adds the signed copy.
 */
export function BooksStatements({
  api,
  surface,
  notify,
  saveCsv,
  renderShare,
}: {
  api: BooksApi | null
  surface: 'portal' | 'phone'
  notify: (message: string, tone: 'success' | 'error' | 'info') => void
  saveCsv: (name: string, body: string) => Promise<void>
  renderShare?: (kind: StatementKind, report: AnyStatement, range: { from: string; to: string }) => React.ReactNode
}) {
  const size = surface === 'phone' ? 'md' : 'sm'
  const [kind, setKind] = useState<StatementKind>('profit')
  const [from, setFrom] = useState(startOfYear)
  const [to, setTo] = useState(today)
  const [report, setReport] = useState<AnyStatement | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [saving, setSaving] = useState('')

  const load = useCallback(async () => {
    if (!api) return
    setBusy(true)
    setError('')
    try {
      setReport(
        kind === 'profit'
          ? await api.incomeStatement(from, to)
          : kind === 'balance'
            ? await api.balanceSheet(to)
            : kind === 'cash'
              ? await api.cashFlow(from, to)
              : await api.vatReturn(from, to),
      )
    } catch (cause) {
      setReport(null)
      setError(cause instanceof Error ? cause.message : 'The figures could not be loaded.')
    } finally {
      setBusy(false)
    }
  }, [api, kind, from, to])

  useEffect(() => {
    void load()
  }, [load])

  const download = async (file: 'journals' | 'trial-balance' | 'vat-return' | 'vat-transactions') => {
    if (!api) return
    setSaving(file)
    try {
      const body = await api.csv(file, { from, to })
      await saveCsv(`${file}-${from}-to-${to}.csv`, body)
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : 'The file could not be made.', 'error')
    } finally {
      setSaving('')
    }
  }

  return (
    <Stack gap="md">
      <SegmentedControl
        fullWidth
        size={size}
        value={kind}
        onChange={(value) => {
          setReport(null)
          setKind(value as StatementKind)
        }}
        data={KINDS}
      />
      <Group align="flex-end" gap="sm" wrap="wrap">
        {kind !== 'balance' && (
          <TextInput type="date" size={size} label="From" value={from} onChange={(e) => setFrom(e.currentTarget.value)} />
        )}
        <TextInput type="date" size={size} label={kind === 'balance' ? 'On' : 'To'} value={to} onChange={(e) => setTo(e.currentTarget.value)} />
        <Button size={size} variant="default" radius="xl" leftSection={<IconRefresh size={18} />} onClick={() => void load()} loading={busy}>
          Refresh
        </Button>
      </Group>
      {error && (
        <Alert color="danger" variant="light">
          {error}
        </Alert>
      )}
      {report && (
        <Paper withBorder radius="md" p={surface === 'phone' ? 'md' : 'lg'}>
          {'organizationName' in report && report.organizationName && (
            <Text size="sm" c="dimmed" mb="sm">
              {report.organizationName}
            </Text>
          )}
          {kind === 'profit' && <ProfitAndLoss report={report as IncomeStatement} />}
          {kind === 'balance' && <BalanceSheetView report={report as BalanceSheet} />}
          {kind === 'cash' && <CashFlowView report={report as CashFlowStatement} />}
          {kind === 'vat' && <VatReturnView report={report as VatReturn} />}
        </Paper>
      )}
      <Paper withBorder radius="md" p="md">
        <Text fw={500} mb={4}>
          Files for your accountant
        </Text>
        <Text size="sm" c="dimmed" mb="sm">
          For the dates above. They open in Excel, Google Sheets or Xero.
        </Text>
        <Group gap="xs" wrap="wrap">
          {(kind === 'vat'
            ? ([
                ['vat-return', 'VAT return'],
                ['vat-transactions', 'VAT lines'],
              ] as const)
            : ([
                ['journals', 'All entries'],
                ['trial-balance', 'Trial balance'],
              ] as const)
          ).map(([file, label]) => (
            <Button
              key={file}
              size={size}
              mih={surface === 'phone' ? 48 : undefined}
              radius="xl"
              variant="light"
              leftSection={<IconDownload size={18} />}
              loading={saving === file}
              onClick={() => void download(file)}
            >
              {label}
            </Button>
          ))}
        </Group>
      </Paper>
      {report && kind !== 'vat' && renderShare?.(kind, report, { from, to })}
    </Stack>
  )
}
