import { type ReactNode, useCallback, useEffect, useState } from 'react'
import { Alert, Badge, Button, Group, Modal, Paper, PasswordInput, SimpleGrid, Stack, Switch, Text, TextInput, ThemeIcon } from '@mantine/core'
import { IconMail, IconReportMoney, IconUsers } from '@tabler/icons-react'

import type { AccountsImportKind, HrImportKind, OldSystemImportPreview, OldSystemImportResult } from '../../../src/config/accountsImport'
import { ACCOUNTS_IMPORT_KIND_INFO, HR_IMPORT_KIND_INFO } from '../../../src/config/accountsImport'
import type { CapabilityRoute, ConnectedCapability, ConnectedProvider } from '../../../src/config/connectedCapabilities'
import { BooksSheet } from '../books/BooksSheet'
import type { BooksApi, XeroLinkStatus, XeroSending, XeroSendingSettings } from '../books/booksApi'
import { readableDateTime, type MailStatus, type OperationsApi } from '../operations/operationsApi'
import {
  ACCOUNTS_WHERE_IT_WENT,
  broughtIn,
  denied,
  HR_WHERE_IT_WENT,
  type Health,
  ImportCheck,
  ImportDone,
  problem,
  WhoKeepsWhat,
  xeroHealth,
} from './ConnectedPanels'

type Surface = 'portal' | 'phone'
type Notify = (message: string, tone: 'success' | 'error' | 'info') => void
type SenseStatus = { status: string | null; employees: boolean; absences: boolean }

/** One outside system on the page. Every system is described in this shape and drawn by the same card. */
interface IntegrationEntry {
  key: string
  icon: ReactNode
  name: string
  tagline: string
  health: Health
  meta?: Array<[string, string]>
  actions?: ReactNode[]
  body?: ReactNode
}

/** Not loaded yet, hidden because this person may not see it, or the value. */
type Slot<T> = { state: 'loading' } | { state: 'hidden' } | { state: 'ready'; value: T }
const loading = { state: 'loading' } as const

async function slot<T>(work: () => Promise<T>): Promise<Slot<T>> {
  try {
    return { state: 'ready', value: await work() }
  } catch (cause) {
    if (denied(cause)) return { state: 'hidden' }
    throw cause
  }
}

function senseHealth(sense: SenseStatus | null): Health {
  if (!sense) return { word: 'Checking', color: 'gray', line: 'Checking the connection.' }
  if (sense.status !== 'connected') {
    return { word: 'Not connected', color: 'gray', line: 'Paste the key SenseHR gave you to bring staff and absence across.' }
  }
  const reads = [sense.employees ? 'staff' : '', sense.absences ? 'holiday and absence' : ''].filter(Boolean)
  return {
    word: 'Healthy',
    color: 'success',
    line: reads.length ? `Connected. Reads ${reads.join(' and ')}. The key is kept on the server.` : 'Connected. The key is kept on the server.',
  }
}

function mailHealth(mail: MailStatus): Health {
  if (!mail.connected) return { word: 'Not set up', color: 'gray', line: 'The mailbox is not set up on this server yet.' }
  if (mail.signedIn === false) {
    return {
      word: 'Needs attention',
      color: 'warning',
      line: `Sign in as ${mail.mailbox || 'the mailbox'} so jobs sent by email come in.`,
    }
  }
  if (mail.lastError) {
    return { word: 'Needs attention', color: 'warning', line: `${mail.mailbox || 'The mailbox'} could not be read: ${mail.lastError}` }
  }
  const bits = [`Reads ${mail.mailbox || 'the mailbox'}`]
  if (mail.lastReadAt) bits.push(`Last sync ${readableDateTime(mail.lastReadAt, mail.mailbox)}`)
  if (mail.imported) bits.push(`${mail.imported} brought in`)
  return { word: 'Healthy', color: 'success', line: `${bits.join(' · ')}.` }
}

/** Shared anatomy for every connection, so each one reads the same. */
function IntegrationCard({
  icon,
  name,
  tagline,
  health,
  meta,
  actions,
  children,
}: {
  icon: ReactNode
  name: string
  tagline: string
  health: Health
  meta?: Array<[string, string]>
  actions?: ReactNode
  children?: ReactNode
}) {
  return (
    <Paper withBorder radius="md" p="md" h="100%">
      <Stack gap="sm">
        <Group justify="space-between" align="flex-start" wrap="nowrap" gap="sm">
          <Group gap="sm" wrap="nowrap" align="flex-start" style={{ minWidth: 0 }}>
            <ThemeIcon size={40} radius="md" variant="light" color="credentis">
              {icon}
            </ThemeIcon>
            <div style={{ minWidth: 0 }}>
              <Text fw={500}>{name}</Text>
              <Text size="xs" c="dimmed">
                {tagline}
              </Text>
            </div>
          </Group>
          <Badge variant="light" color={health.color} style={{ flexShrink: 0 }}>
            {health.word}
          </Badge>
        </Group>
        <Text size="sm" c="dimmed">
          {health.line}
        </Text>
        {meta && meta.length > 0 && (
          <Stack gap={4}>
            {meta.map(([label, value]) => (
              <Group key={label} justify="space-between" gap="md" wrap="nowrap">
                <Text size="xs" c="dimmed">
                  {label}
                </Text>
                <Text size="xs" fw={500} ta="right" style={{ overflowWrap: 'anywhere' }}>
                  {value}
                </Text>
              </Group>
            ))}
          </Stack>
        )}
        {actions && <Group gap="xs">{actions}</Group>}
        {children}
      </Stack>
    </Paper>
  )
}

/**
 * Integrations: one card per outside system with its health, then who keeps each money and people job.
 * The same screen on the website and the phone. Owners and admins connect; books and people roles bring records in.
 */
export function IntegrationsDashboard({
  books,
  ops,
  surface,
  canChange,
  notify,
  returnNote,
  canSignInMailbox = false,
}: {
  books: BooksApi | null
  ops: OperationsApi | null
  surface: Surface
  canChange: boolean
  /** Owners, admins, dispatchers and managers sign the jobs mailbox in. The server checks it again. */
  canSignInMailbox?: boolean
  notify: Notify
  /** Set when Xero sends the browser back here. */
  returnNote?: string
}) {
  const size = surface === 'phone' ? 'md' : 'sm'
  const [xero, setXero] = useState<Slot<XeroLinkStatus>>(loading)
  const [sending, setSending] = useState<XeroSending | null>(null)
  const [moneyRoutes, setMoneyRoutes] = useState<CapabilityRoute[]>([])
  const [sense, setSense] = useState<Slot<SenseStatus>>(loading)
  const [peopleRoutes, setPeopleRoutes] = useState<CapabilityRoute[]>([])
  const [mail, setMail] = useState<Slot<MailStatus>>(loading)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState('')

  const [moneyPreview, setMoneyPreview] = useState<OldSystemImportPreview<AccountsImportKind> | null>(null)
  const [moneyResult, setMoneyResult] = useState<OldSystemImportResult<AccountsImportKind> | null>(null)
  const [peoplePreview, setPeoplePreview] = useState<OldSystemImportPreview<HrImportKind> | null>(null)
  const [peopleResult, setPeopleResult] = useState<OldSystemImportResult<HrImportKind> | null>(null)
  const [landing, setLanding] = useState(false)
  const [form, setForm] = useState<XeroSendingSettings & { on?: boolean }>({})
  const [confirmOff, setConfirmOff] = useState<'xero' | 'sensehr' | null>(null)
  const [senseSheet, setSenseSheet] = useState(false)
  const [apiKey, setApiKey] = useState('')
  const [employeesUrl, setEmployeesUrl] = useState('')
  const [absencesUrl, setAbsencesUrl] = useState('')

  const load = useCallback(async () => {
    setError('')
    const tasks: Array<Promise<unknown>> = []
    if (books) {
      tasks.push(
        slot(() => books.xeroStatus()).then(setXero),
        books.xeroSending().then(setSending, () => setSending(null)),
        books.connected().then(setMoneyRoutes, () => setMoneyRoutes([])),
      )
    }
    if (ops) {
      tasks.push(
        slot(() => ops.senseStatus()).then(setSense),
        ops.hrConnected().then(setPeopleRoutes, () => setPeopleRoutes([])),
        slot(() => ops.mailStatus()).then(setMail, () => setMail({ state: 'hidden' })),
      )
    }
    const results = await Promise.allSettled(tasks)
    const failed = results.find((item) => item.status === 'rejected') as PromiseRejectedResult | undefined
    if (failed) setError(problem(failed.reason, 'Some connections could not be checked. Try again.'))
  }, [books, ops])

  useEffect(() => void load(), [load])

  const run = async (key: string, work: () => Promise<void>, fallback: string) => {
    setBusy(key)
    setError('')
    try {
      await work()
    } catch (cause) {
      setError(problem(cause, fallback))
    } finally {
      setBusy('')
    }
  }

  const xeroStatus = xero.state === 'ready' ? xero.value : null
  const xeroConnected = xeroStatus?.status === 'connected'
  const senseStatus = sense.state === 'ready' ? sense.value : null
  const senseConnected = senseStatus?.status === 'connected'

  const button = (label: string, onClick: () => void, options: { key?: string; variant?: string; color?: string } = {}) => (
    <Button
      key={label}
      size={size}
      radius="xl"
      mih={48}
      variant={options.variant || 'light'}
      color={options.color}
      loading={Boolean(options.key) && busy === options.key}
      onClick={onClick}
    >
      {label}
    </Button>
  )

  const xeroActions: ReactNode[] = []
  if (xeroStatus?.configured && canChange && !xeroConnected) {
    xeroActions.push(
      button('Connect Xero', () => void run('connect', async () => window.location.assign((await books!.startXero()).url), 'Xero could not be opened.'), {
        key: 'connect',
        variant: 'filled',
      }),
    )
  }
  if (xeroConnected && xeroStatus?.canSend === false && canChange) {
    xeroActions.push(
      button('Connect Xero again', () => void run('connect', async () => window.location.assign((await books!.startXero()).url), 'Xero could not be opened.'), {
        key: 'connect',
        variant: 'filled',
      }),
    )
  }
  if (xeroConnected && canChange && xeroStatus?.canSend !== false) {
    xeroActions.push(
      button('How invoices land in Xero', () => {
        setForm({ ...(sending?.settings || {}), on: Boolean(sending?.on) })
        setLanding(true)
      }),
    )
  }
  if (xeroConnected) {
    for (const kind of ACCOUNTS_IMPORT_KIND_INFO) {
      xeroActions.push(
        button(
          `Bring in ${kind.label.toLowerCase()}`,
          () =>
            void run(
              kind.kind,
              async () => {
                setMoneyResult(null)
                setMoneyPreview(await books!.previewXero(kind.kind))
              },
              'Xero could not be read.',
            ),
          { key: kind.kind },
        ),
      )
    }
  }
  if (xeroConnected && canChange) xeroActions.push(button('Disconnect', () => setConfirmOff('xero'), { variant: 'subtle', color: 'danger' }))

  const senseKinds = HR_IMPORT_KIND_INFO.filter((kind) => (kind.kind === 'sensehr_staff' ? senseStatus?.employees : senseStatus?.absences))
  const senseActions: ReactNode[] = []
  if (canChange && !senseConnected) {
    senseActions.push(
      button(
        'Connect SenseHR',
        () => {
          setError('')
          setSenseSheet(true)
        },
        { variant: 'filled' },
      ),
    )
  }
  if (senseConnected) {
    for (const kind of senseKinds) {
      senseActions.push(
        button(
          `Bring in ${kind.label.toLowerCase()}`,
          () =>
            void run(
              kind.kind,
              async () => {
                setPeopleResult(null)
                setPeoplePreview(await ops!.previewSense(kind.kind))
              },
              'SenseHR could not be read.',
            ),
          { key: kind.kind },
        ),
      )
    }
  }
  if (senseConnected && canChange) senseActions.push(button('Disconnect', () => setConfirmOff('sensehr'), { variant: 'subtle', color: 'danger' }))

  const xeroMeta: Array<[string, string]> = []
  if (xeroConnected && sending) {
    xeroMeta.push(['Sending to Xero', sending.on ? 'On' : 'Off'])
    if (sending.sent || sending.waiting || sending.failed) {
      xeroMeta.push(['Sent', `${sending.sent} sent · ${sending.waiting} waiting · ${sending.failed} not sent`])
    }
    const checked = broughtIn(sending.lastChecked)
    if (checked) xeroMeta.push(['Last checked', checked])
  }
  const moneyLinked = moneyRoutes.reduce((total, route) => total + (route.linked || 0), 0)
  if (xeroConnected) xeroMeta.push(['Records linked', String(moneyLinked)])

  const peopleLinked = peopleRoutes.reduce((total, route) => total + (route.linked || 0), 0)
  const senseMeta: Array<[string, string]> = senseConnected ? [['Records linked', String(peopleLinked)]] : []
  const lastPeople = peopleRoutes.map((route) => route.lastBroughtIn).filter(Boolean).sort().pop()
  if (senseConnected && lastPeople) senseMeta.push(['Last brought in', broughtIn(lastPeople)])

  const xeroBody = (
    <>
      {xeroStatus?.configured && !xeroConnected && !canChange && (
        <Text size="xs" c="dimmed">
          An owner or admin can connect Xero.
        </Text>
      )}
      {xeroStatus?.configured && !xeroConnected && canChange && (
        <Text size="xs" c="dimmed">
          Xero opens in the browser. Sign in to your own Xero and approve. You come back to this page on the website.
        </Text>
      )}
      {books &&
        sending?.failedItems.map((item) => (
          <Group key={item.id} justify="space-between" wrap="nowrap" align="flex-start">
            <div>
              <Text size="sm">
                {item.what}
                {item.description ? ` · ${item.description}` : ''}
              </Text>
              <Text size="xs" c="dimmed">
                {item.error || 'Could not be sent.'}
              </Text>
            </div>
            {button(
              'Try again',
              () =>
                void run(
                  item.id,
                  async () => {
                    await books.retryXeroSend(item.id)
                    notify('Trying again.', 'info')
                    await load()
                  },
                  'That could not be tried again.',
                ),
              { key: item.id },
            )}
          </Group>
        ))}
      {books && moneyPreview && (
        <ImportCheck
          preview={moneyPreview}
          surface={surface}
          busy={busy === 'save-money'}
          where={ACCOUNTS_WHERE_IT_WENT[moneyPreview.kind]}
          onCancel={() => setMoneyPreview(null)}
          onSave={() =>
            void run(
              'save-money',
              async () => {
                const done = await books.runXero(moneyPreview.kind)
                setMoneyResult(done)
                setMoneyPreview(null)
                notify(`${done.added} added${done.alreadyThere ? `, ${done.alreadyThere} already here` : ''}.`, done.added ? 'success' : 'info')
                await load()
              },
              'The import did not finish. Nothing new was lost.',
            )
          }
        />
      )}
      {moneyResult && <ImportDone result={moneyResult} where={ACCOUNTS_WHERE_IT_WENT[moneyResult.kind]} />}
    </>
  )

  const senseBody = (
    <>
      {!senseConnected && !canChange && (
        <Text size="xs" c="dimmed">
          An owner or admin can connect SenseHR.
        </Text>
      )}
      {ops && peoplePreview && (
        <ImportCheck
          preview={peoplePreview}
          surface={surface}
          busy={busy === 'save-people'}
          where={HR_WHERE_IT_WENT[peoplePreview.kind]}
          onCancel={() => setPeoplePreview(null)}
          onSave={() =>
            void run(
              'save-people',
              async () => {
                const done = await ops.runSense(peoplePreview.kind)
                setPeopleResult(done)
                setPeoplePreview(null)
                notify(`${done.added} added${done.alreadyThere ? `, ${done.alreadyThere} already here` : ''}.`, done.added ? 'success' : 'info')
                await load()
              },
              'The import did not finish. Nothing new was lost.',
            )
          }
        />
      )}
      {peopleResult && <ImportDone result={peopleResult} where={HR_WHERE_IT_WENT[peopleResult.kind]} />}
    </>
  )

  const entries: IntegrationEntry[] = []
  if (xero.state !== 'hidden' && books) {
    entries.push({
      key: 'xero',
      icon: <IconReportMoney size={22} />,
      name: 'Xero',
      tagline: 'Customer invoices, supplier bills and payments',
      health: xeroHealth(xeroStatus, sending),
      meta: xeroMeta,
      actions: xeroActions,
      body: xeroBody,
    })
  }
  if (sense.state !== 'hidden' && ops) {
    entries.push({
      key: 'sensehr',
      icon: <IconUsers size={22} />,
      name: 'SenseHR',
      tagline: 'Staff records, holiday and absence',
      health: senseHealth(senseStatus),
      meta: senseMeta,
      actions: senseActions,
      body: senseBody,
    })
  }
  if (mail.state === 'ready' && ops) {
    const mailStatus = mail.value
    entries.push({
      key: 'mailbox',
      icon: <IconMail size={22} />,
      name: 'Microsoft 365 mailbox',
      tagline: 'Incoming email read into new work',
      health: mailHealth(mailStatus),
      meta: mailStatus.connected && mailStatus.repeats ? [['Possible repeats', String(mailStatus.repeats)]] : undefined,
      actions: mailStatus.connected
        ? [
            ...(canSignInMailbox
              ? [
                  button(
                    mailStatus.signedIn ? 'Sign in again' : 'Sign in',
                    () =>
                      void run(
                        'mail-sign-in',
                        async () => window.location.assign((await ops.mailSignIn()).url),
                        'The mailbox sign-in could not be opened.',
                      ),
                    { key: 'mail-sign-in', variant: mailStatus.signedIn ? 'light' : 'filled' },
                  ),
                ]
              : []),
            button(
              'Sync jobs',
              () =>
                void run(
                  'mail',
                  async () => {
                    const done = await ops.mailSync()
                    if (done.error) {
                      notify(done.error, 'error')
                    } else {
                      const parts: string[] = []
                      if (done.imported) parts.push(`${done.imported} new from email`)
                      if (done.completionEmails) {
                        parts.push(
                          done.completionEmails === 1
                            ? '1 completion email matched'
                            : `${done.completionEmails} completion emails matched`,
                        )
                      }
                      notify(parts.length ? `${parts.join('; ')}.` : 'Mailbox read. Nothing new to match.', 'success')
                    }
                    await load()
                  },
                  'The mailbox could not be read.',
                ),
              { key: 'mail' },
            ),
          ]
        : undefined,
    })
  }

  const healthy = entries.filter((entry) => entry.health.word === 'Healthy').length
  const attention = entries.filter((entry) => entry.health.word === 'Needs attention').length
  const notConnected = entries.filter((entry) => entry.health.word === 'Not connected' || entry.health.word === 'Not set up').length
  const routes = [...moneyRoutes, ...peopleRoutes]

  return (
    <Stack gap="lg">
      {returnNote && <Alert variant="light">{returnNote}</Alert>}
      {error && (
        <Alert color="danger" variant="light">
          {error}
        </Alert>
      )}

      {entries.length > 0 && (
        <SimpleGrid cols={3} spacing="sm">
          {(
            [
              ['Healthy', healthy, 'success'],
              ['Needs attention', attention, 'warning'],
              ['Not connected', notConnected, 'gray'],
            ] as Array<[string, number, string]>
          ).map(([label, count, color]) => (
            <Paper key={label} radius="md" p="sm" bg={`var(--mantine-color-${color}-light)`}>
              <Text size="xs" c="dimmed">
                {label}
              </Text>
              <Text size="xl" fw={500}>
                {count}
              </Text>
            </Paper>
          ))}
        </SimpleGrid>
      )}

      <SimpleGrid cols={surface === 'phone' ? 1 : { base: 1, md: 2 }} spacing="md">
        {entries.map((entry) => (
          <IntegrationCard
            key={entry.key}
            icon={entry.icon}
            name={entry.name}
            tagline={entry.tagline}
            health={entry.health}
            meta={entry.meta}
            actions={entry.actions && entry.actions.length ? entry.actions : undefined}
          >
            {entry.body}
          </IntegrationCard>
        ))}
      </SimpleGrid>

      {routes.length > 0 && (
        <WhoKeepsWhat
          routes={routes}
          surface={surface}
          canChange={canChange}
          onChange={async (capability: ConnectedCapability, provider: ConnectedProvider) => {
            const route = routes.find((item) => item.capability === capability)
            if (route?.area === 'people') await ops!.setHrConnected(capability, provider)
            else await books!.setConnected(capability, provider)
            notify('Saved.', 'success')
            await load()
          }}
        />
      )}

      <BooksSheet opened={landing} onClose={() => setLanding(false)} title="How invoices land in Xero" surface={surface}>
        <Stack gap="sm" p="md">
          <Switch
            label="Send invoices and bills to Xero"
            checked={Boolean(form.on)}
            onChange={(event) => setForm((current) => ({ ...current, on: event.currentTarget.checked }))}
            size={size}
          />
          <TextInput label="First day to send from" type="date" value={form.sendFrom || ''} onChange={(event) => setForm((current) => ({ ...current, sendFrom: event.currentTarget.value }))} />
          <TextInput label="Sales account code" value={form.salesAccount || ''} onChange={(event) => setForm((current) => ({ ...current, salesAccount: event.currentTarget.value }))} />
          <TextInput label="Purchase account code" value={form.purchaseAccount || ''} onChange={(event) => setForm((current) => ({ ...current, purchaseAccount: event.currentTarget.value }))} />
          <TextInput label="Sales tax type" value={form.salesTaxType || ''} onChange={(event) => setForm((current) => ({ ...current, salesTaxType: event.currentTarget.value }))} />
          <TextInput label="Purchase tax type" value={form.purchaseTaxType || ''} onChange={(event) => setForm((current) => ({ ...current, purchaseTaxType: event.currentTarget.value }))} />
          <TextInput
            label="Bank account code for payments taken here"
            description="Leave this empty and payments taken here stay here. Payments made in Xero still come back."
            value={form.paymentAccount || ''}
            onChange={(event) => setForm((current) => ({ ...current, paymentAccount: event.currentTarget.value }))}
          />
          <Button
            radius="xl"
            mih={48}
            loading={busy === 'landing'}
            onClick={() =>
              void run(
                'landing',
                async () => {
                  const next = await books!.setXeroSending(form)
                  setSending(next)
                  setLanding(false)
                  notify(next.on ? 'Invoices and bills made from today go to Xero.' : 'Sending to Xero is off.', 'success')
                },
                'That could not be saved.',
              )
            }
          >
            Save
          </Button>
        </Stack>
      </BooksSheet>

      <BooksSheet opened={senseSheet} onClose={() => setSenseSheet(false)} title="Connect SenseHR" surface={surface}>
        <Stack gap="sm">
          <Text size="sm" c="dimmed">
            Paste the key and the two addresses SenseHR gave this organisation. They are saved on the server and not shown again.
          </Text>
          <PasswordInput size={size} label="API key" value={apiKey} onChange={(event) => setApiKey(event.currentTarget.value)} />
          <TextInput
            size={size}
            label="Staff address"
            placeholder="https://api.automate.sensewp.com/package/http/endpoint/…"
            value={employeesUrl}
            onChange={(event) => setEmployeesUrl(event.currentTarget.value)}
          />
          <TextInput
            size={size}
            label="Holiday and absence address"
            placeholder="https://api.automate.sensewp.com/package/http/endpoint/…"
            value={absencesUrl}
            onChange={(event) => setAbsencesUrl(event.currentTarget.value)}
          />
          {error && (
            <Alert color="danger" variant="light">
              {error}
            </Alert>
          )}
          <Button
            size={size}
            radius="xl"
            mih={48}
            loading={busy === 'sense-connect'}
            disabled={apiKey.trim().length < 8 || !employeesUrl.trim() || !absencesUrl.trim()}
            onClick={() =>
              void run(
                'sense-connect',
                async () => {
                  await ops!.connectSense({ apiKey: apiKey.trim(), employeesUrl: employeesUrl.trim(), absencesUrl: absencesUrl.trim() })
                  setApiKey('')
                  setEmployeesUrl('')
                  setAbsencesUrl('')
                  setSenseSheet(false)
                  notify('SenseHR is connected.', 'success')
                  await load()
                },
                'SenseHR could not be connected.',
              )
            }
          >
            Connect
          </Button>
        </Stack>
      </BooksSheet>

      <Modal
        opened={confirmOff !== null}
        onClose={() => setConfirmOff(null)}
        centered
        radius="xl"
        title={confirmOff === 'xero' ? 'Disconnect Xero?' : 'Disconnect SenseHR?'}
      >
        <Stack gap="sm">
          <Text size="sm">
            {confirmOff === 'xero'
              ? 'Invoices and bills already brought in stay. New ones wait until Xero is connected again.'
              : 'People and absence already brought in stay. The key is deleted from this server.'}
          </Text>
          <Group>
            <Button
              color="danger"
              radius="xl"
              mih={48}
              loading={busy === 'disconnect'}
              onClick={() =>
                void run(
                  'disconnect',
                  async () => {
                    if (confirmOff === 'xero') {
                      await books!.disconnectXero()
                      setMoneyPreview(null)
                      setMoneyResult(null)
                      notify('Xero is disconnected. Records already brought in stay.', 'info')
                    } else {
                      await ops!.disconnectSense()
                      setPeoplePreview(null)
                      setPeopleResult(null)
                      notify('SenseHR is disconnected. Records already brought in stay.', 'info')
                    }
                    setConfirmOff(null)
                    await load()
                  },
                  'That could not be disconnected.',
                )
              }
            >
              Disconnect
            </Button>
            <Button variant="default" radius="xl" mih={48} onClick={() => setConfirmOff(null)}>
              Cancel
            </Button>
          </Group>
        </Stack>
      </Modal>
    </Stack>
  )
}
