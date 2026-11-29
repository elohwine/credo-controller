import { PRODUCT_NAME } from '@/utils/orgProfile'
import { useContext, useEffect, useState } from 'react';
import Head from 'next/head';
import { useRouter } from 'next/router';
import Layout from '../../components/Layout';
import axios from 'axios';
import { EnvContext } from '@/pages/_app';
import QRCode from 'react-qr-code';
import { Button, Center, Divider, Group, Image, Paper, Stack, Text, Title } from '@mantine/core';
import { IconCopy, IconDeviceMobile, IconSend } from '@tabler/icons-react';

import { useRequireOrgContext } from '@/lib/portalContext';
import { usePortalOperations } from '@/lib/operations';
import { getOrgScopedToken, readActiveOrganization } from '@/utils/organizationContext';
import { SectionTip } from '@/components/guides/SectionGuides';
import { getPreferredTenantToken } from '@/utils/portalTenant';
import { BooksWorkspace } from '../../../shared/books/BooksWorkspace';
import type { AnyStatement, StatementKind } from '../../../shared/books/BooksStatements';

const STATEMENT_NAMES: Record<Exclude<StatementKind, 'vat'>, string> = {
  profit: 'profit and loss',
  balance: 'balance sheet',
  cash: 'cash flow',
};

/** A signed copy of the statement on screen, for the bank or accountant to keep in their app. */
function SignedCopy({ kind, range }: { kind: StatementKind; range: { from: string; to: string } }) {
  const env = useContext(EnvContext);
  const baseUrl = env.NEXT_PUBLIC_BACKEND_URL || 'http://localhost:3000';
  const [offerUri, setOfferUri] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => setOfferUri(null), [kind, range.from, range.to]);
  if (kind === 'vat') return null;
  const name = STATEMENT_NAMES[kind];
  const create = async () => {
    setBusy(true);
    setError('');
    try {
      const headers = { Authorization: `Bearer ${getOrgScopedToken() || getPreferredTenantToken() || ''}` };
      const path = kind === 'profit' ? 'income-statement' : kind === 'balance' ? 'balance-sheet' : 'cash-flow';
      const body = kind === 'balance' ? { asOfDate: range.to } : { startDate: range.from, endDate: range.to };
      const response = await axios.post(`${baseUrl}/api/finance/${path}/offer`, body, { headers });
      setOfferUri(response.data.uri);
    } catch (err: any) {
      setError(err?.response?.data?.message || 'The signed copy could not be made.');
    } finally {
      setBusy(false);
    }
  };
  return (
    <Paper withBorder radius="md" p="md">
      <Text fw={500} mb="sm">Share a signed copy</Text>
      {!offerUri ? (
        <Button onClick={() => void create()} loading={busy} variant="default" radius="xl" leftSection={<IconSend size={16} />}>
          Create signed {name}
        </Button>
      ) : (
        <Center>
          <Stack gap="md" align="stretch" ta="center" maw={420} w="100%">
            <div>
              <Title order={4}>Save this {name}</Title>
              <Text size="sm" c="dimmed" mt={4}>Scan the QR code or open it in the {PRODUCT_NAME} app</Text>
            </div>
            <Center p="md" bg="white" style={{ borderRadius: 'var(--mantine-radius-md)' }}>
              <QRCode value={offerUri} size={200} viewBox="0 0 256 256" />
            </Center>
            <Button component="a" href={offerUri} radius="xl" leftSection={<IconDeviceMobile size={16} />}>
              Open in app
            </Button>
            <Button variant="default" radius="xl" leftSection={<IconCopy size={16} />} onClick={() => void navigator.clipboard.writeText(offerUri)}>
              Copy link
            </Button>
            <Divider />
            <Group justify="center" gap="xs">
              <Text size="sm" c="dimmed">Secured by {PRODUCT_NAME}</Text>
              <Image src="/brand-logo.svg" alt={PRODUCT_NAME} h={15} w="auto" />
            </Group>
          </Stack>
        </Center>
      )}
      {error && <Text c="red" size="sm" mt="sm">{error}</Text>}
    </Paper>
  );
}

const FinanceReports = () => {
  // Org-only surface: personal sessions are redirected (mirrors mobile /books → /inbox).
  useRequireOrgContext('/inbox');
  const router = useRouter();
  const { books, notify, saveCsv } = usePortalOperations();
  const xeroBack = typeof router.query.xero === 'string' ? router.query.xero : '';
  const oldConnections = router.query.section === 'connections';
  useEffect(() => {
    // Xero used to send the browser back here; its result now belongs on Integrations.
    if (!router.isReady || (!xeroBack && !oldConnections)) return;
    const { section: _section, ...rest } = router.query;
    void router.replace({ pathname: '/integrations', query: rest });
  }, [router, router.isReady, xeroBack, oldConnections]);

  return (
    <Layout>
      <Head>
        <title>{`Books and reports | ${PRODUCT_NAME} Portal`}</title>
      </Head>
      <Stack gap="lg" p={{ base: 'sm', sm: 'lg' }} maw={1100}>
        <div>
          <Title order={2}>Books and reports</Title>
          <Text size="sm" c="dimmed" mt={4}>
            Profit and loss, balance sheet, cash flow and VAT from your books; your bank statements matched to payments; and the accounts your accountant works from.
          </Text>
        </div>
        <SectionTip tip="tip_books" role={readActiveOrganization()?.role} wrap={{ maxWidth: 720 }} />
        <BooksWorkspace
          api={books}
          surface="portal"
          notify={notify}
          saveCsv={saveCsv}
          openAccounts={router.isReady && router.query.section === 'accounts'}
          renderShare={(kind: StatementKind, _report: AnyStatement, range) => <SignedCopy kind={kind} range={range} />}
        />
      </Stack>
    </Layout>
  );
};

export default FinanceReports;
