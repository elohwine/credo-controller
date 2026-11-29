import React, { useEffect, useState } from 'react'
import { SegmentedControl, Stack } from '@mantine/core'

import { BooksAccounts } from './BooksAccounts'
import { BooksBank } from './BooksBank'
import { BooksStatements, type AnyStatement, type StatementKind } from './BooksStatements'
import type { BooksApi } from './booksApi'

export type BooksSection = 'statements' | 'bank' | 'accounts'

/** Books and reports: statements, bank matching and the accounts, in that order on both apps. Connections live on Integrations. */
export function BooksWorkspace({
  api,
  surface,
  notify,
  saveCsv,
  renderShare,
  initialSection = 'statements',
  openAccounts = false,
}: {
  api: BooksApi | null
  surface: 'portal' | 'phone'
  notify: (message: string, tone: 'success' | 'error' | 'info') => void
  saveCsv: (name: string, body: string) => Promise<void>
  renderShare?: (kind: StatementKind, report: AnyStatement, range: { from: string; to: string }) => React.ReactNode
  initialSection?: BooksSection
  /** Open Accounts once. */
  openAccounts?: boolean
}) {
  const [section, setSection] = useState<BooksSection>(initialSection)
  useEffect(() => {
    if (openAccounts) setSection('accounts')
  }, [openAccounts])
  return (
    <Stack gap="md">
      <SegmentedControl
        fullWidth
        size={surface === 'phone' ? 'md' : 'sm'}
        value={section}
        onChange={(value) => setSection(value as BooksSection)}
        data={[
          { value: 'statements', label: 'Reports' },
          { value: 'bank', label: 'Bank' },
          { value: 'accounts', label: 'Accounts' },
        ]}
      />
      {section === 'statements' && <BooksStatements api={api} surface={surface} notify={notify} saveCsv={saveCsv} renderShare={renderShare} />}
      {section === 'bank' && <BooksBank api={api} surface={surface} notify={notify} />}
      {section === 'accounts' && <BooksAccounts api={api} surface={surface} notify={notify} />}
    </Stack>
  )
}
