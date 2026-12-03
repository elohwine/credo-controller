import React, { useEffect, useMemo, useState } from 'react';
import {
    Box, Stack, Group, ThemeIcon, UnstyledButton, Button,
    useMantineColorScheme, useMantineTheme, Badge, Grid, Card,
    Divider,
} from '@mantine/core';
import {
    IconScan, IconActivity, IconShieldCheck, IconWallet,
} from '@tabler/icons-react';
import { useRouter } from 'next/router';
import { Text } from '@mantine/core';
import { isEmployeeOrgRole, getActiveOrgId, getOrgRoleClaim, getUserRole, getPersonalWalletToken, getWalletToken } from '@/lib/auth';
import { API_BASE_URL } from '@/lib/api';
import { usePhoneOperations } from '@/lib/operations';
import { operationsApi } from '../../../shared/operations/operationsApi';
import { TimeClock } from '../../../shared/people/TimePanels';
import QRCode from 'react-qr-code';
import { StepHelp } from '@/components/help/StepHelp';
import RequestSheet from '@/components/shared/RequestSheet';
import { roleLabel } from '../../../shared/orgPeople';
import { SHOW_REQUEST_MENUS } from '../../../shared/requestCatalog';

interface ActionCenterProps {
    contextMode: 'personal' | 'org';
    inboxCount: number;
    pendingOfferCount: number;
    proofCount: number;
    assignedFieldTaskCount?: number;
    orgLabel?: string | null;
    activeWorkflowTypes?: string[];
    userName?: string | null;
    userAccountId?: string | null;      // Internal account / tenant ID for QR
    expiringCount?: number;
    /** Shown straight under Scan QR code / Make a request (the saved cards on the personal home). */
    belowActions?: React.ReactNode;
}

/* ─── Zone 1 helpers ──────────────────────────────────────────────── */

function getInitial(name: string | null | undefined): string {
    return (name || 'U').charAt(0).toUpperCase();
}

/* ─── Zone 1 — Identity Card ──────────────────────────────────────── */

function IdentityCard({
    userName,
    userAccountId,
    proofCount,
    expiringCount = 0,
    isDark,
}: {
    userName?: string | null;
    userAccountId?: string | null;
    proofCount: number;
    expiringCount?: number;
    isDark: boolean;
}) {
    const [flipped, setFlipped] = useState(false);
    const displayName = userName || 'My Account';
    const qrValue = userAccountId || displayName;

    return (
        <Box
            style={{ perspective: '1000px', width: '100%', height: 160 }}
            onClick={() => setFlipped((f) => !f)}
        >
            <Box
                style={{
                    position: 'relative',
                    width: '100%',
                    height: '100%',
                    transformStyle: 'preserve-3d',
                    transition: 'transform 0.55s cubic-bezier(0.4, 0, 0.2, 1)',
                    transform: flipped ? 'rotateY(180deg)' : 'rotateY(0deg)',
                    cursor: 'pointer',
                    borderRadius: 20,
                }}
            >
                {/* ── Front face ── */}
                <Box
                    style={{
                        position: 'absolute',
                        inset: 0,
                        backfaceVisibility: 'hidden',
                        WebkitBackfaceVisibility: 'hidden',
                        background: isDark
                            ? 'linear-gradient(135deg, #0d3535 0%, #0a2433 100%)'
                            : 'linear-gradient(135deg, #0f4a4a 0%, #0c2f3b 100%)',
                        borderRadius: 20,
                        padding: '18px 20px',
                        display: 'flex',
                        flexDirection: 'column',
                        justifyContent: 'space-between',
                        boxShadow: '0 8px 32px rgba(0,0,0,0.4)',
                        border: '1px solid rgba(45, 212, 191, 0.18)',
                    }}
                >
                    {/* Top row */}
                    <Group justify="space-between" align="flex-start">
                        {/* Avatar */}
                        <Box
                            style={{
                                width: 48,
                                height: 48,
                                borderRadius: '50%',
                                background: 'linear-gradient(135deg, #2dd4bf 0%, #0891b2 100%)',
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                                fontSize: 20,
                                fontWeight: 700,
                                color: '#fff',
                                flexShrink: 0,
                            }}
                        >
                            {getInitial(userName)}
                        </Box>

                        {/* Verified badge */}
                        <Box
                            style={{
                                background: 'rgba(45, 212, 191, 0.15)',
                                border: '1px solid rgba(45, 212, 191, 0.35)',
                                borderRadius: 20,
                                padding: '4px 10px',
                                display: 'flex',
                                alignItems: 'center',
                                gap: 4,
                            }}
                        >
                            <Box
                                style={{
                                    width: 7,
                                    height: 7,
                                    borderRadius: '50%',
                                    background: '#2dd4bf',
                                    flexShrink: 0,
                                }}
                            />
                            <Text size="xs" fw={600} style={{ color: '#2dd4bf' }}>
                                Verified
                            </Text>
                        </Box>
                    </Group>

                    {/* Bottom — name + id + summary */}
                    <Box>
                        <Text fw={800} size="lg" style={{ color: '#fff', lineHeight: 1.2 }}>
                            {displayName}
                        </Text>
                        <Group gap={4} align="center" mt={8}>
                            <Text size="xs" style={{ color: 'rgba(255,255,255,0.8)' }}>
                                {proofCount > 0
                                    ? `${proofCount} saved document${proofCount !== 1 ? 's' : ''}`
                                    : 'No documents yet'}
                                {expiringCount > 0 ? ` · ${expiringCount} expiring soon` : ''}
                            </Text>
                            <Text
                                size="10px"
                                ml="auto"
                                style={{ color: 'rgba(255,255,255,0.7)', cursor: 'pointer' }}
                            >
                                Tap to show QR ↺
                            </Text>
                        </Group>
                    </Box>
                </Box>

                {/* ── Back face (QR) ── */}
                <Box
                    style={{
                        position: 'absolute',
                        inset: 0,
                        backfaceVisibility: 'hidden',
                        WebkitBackfaceVisibility: 'hidden',
                        transform: 'rotateY(180deg)',
                        background: '#fff',
                        borderRadius: 20,
                        display: 'flex',
                        flexDirection: 'column',
                        alignItems: 'center',
                        justifyContent: 'center',
                        gap: 10,
                        boxShadow: '0 8px 32px rgba(0,0,0,0.4)',
                    }}
                >
                    <QRCode value={qrValue} size={110} fgColor="#0c2f3b" bgColor="#fff" />
                    <Text size="xs" c="dimmed" ta="center">
                        Show this to share your account
                    </Text>
                </Box>
            </Box>
        </Box>
    );
}

/* ─── Zone 1 — Organisation Card ──────────────────────────────────── */

function OrganisationCard({
    orgLabel,
    inboxCount,
    isDark,
}: {
    orgLabel?: string | null;
    inboxCount: number;
    isDark: boolean;
}) {
    const [flipped, setFlipped] = useState(false);
    const orgId = getActiveOrgId();
    const role = getUserRole();
    const displayName = orgLabel || 'My Organisation';
    const qrValue = orgId || displayName;

    return (
        <Box
            style={{ perspective: '1000px', width: '100%', height: 160 }}
            onClick={() => setFlipped((f) => !f)}
        >
            <Box
                style={{
                    position: 'relative',
                    width: '100%',
                    height: '100%',
                    transformStyle: 'preserve-3d',
                    transition: 'transform 0.55s cubic-bezier(0.4, 0, 0.2, 1)',
                    transform: flipped ? 'rotateY(180deg)' : 'rotateY(0deg)',
                    cursor: 'pointer',
                    borderRadius: 20,
                }}
            >
                {/* ── Front face ── */}
                <Box
                    style={{
                        position: 'absolute',
                        inset: 0,
                        backfaceVisibility: 'hidden',
                        WebkitBackfaceVisibility: 'hidden',
                        background: isDark
                            ? 'linear-gradient(135deg, #0b2a44 0%, #0a1d30 100%)'
                            : 'linear-gradient(135deg, #165f93 0%, #0c3554 100%)',
                        borderRadius: 20,
                        padding: '18px 20px',
                        display: 'flex',
                        flexDirection: 'column',
                        justifyContent: 'space-between',
                        boxShadow: '0 8px 32px rgba(0,0,0,0.4)',
                        border: '1px solid rgba(111, 180, 220, 0.25)',
                    }}
                >
                    {/* Top row */}
                    <Group justify="space-between" align="flex-start">
                        {/* Avatar */}
                        <Box
                            style={{
                                width: 48,
                                height: 48,
                                borderRadius: 14,
                                background: 'linear-gradient(135deg, #6FB4DC 0%, #2188CA 100%)',
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                                fontSize: 20,
                                fontWeight: 700,
                                color: '#fff',
                                flexShrink: 0,
                            }}
                        >
                            {getInitial(displayName)}
                        </Box>

                        {/* Role badge */}
                        <Box
                            style={{
                                background: 'rgba(111, 180, 220, 0.16)',
                                border: '1px solid rgba(111, 180, 220, 0.4)',
                                borderRadius: 20,
                                padding: '4px 10px',
                                display: 'flex',
                                alignItems: 'center',
                                gap: 4,
                            }}
                        >
                            <Box
                                style={{
                                    width: 7,
                                    height: 7,
                                    borderRadius: '50%',
                                    background: '#9fd0ec',
                                    flexShrink: 0,
                                }}
                            />
                            <Text size="xs" fw={600} style={{ color: '#cfe8f6' }}>
                                {roleLabel(role || undefined)}
                            </Text>
                        </Box>
                    </Group>

                    {/* Bottom — name + summary */}
                    <Box>
                        <Text fw={800} size="lg" style={{ color: '#fff', lineHeight: 1.2 }} lineClamp={1}>
                            {displayName}
                        </Text>
                        <Group gap={4} align="center" mt={8} wrap="nowrap">
                            <Text size="xs" style={{ color: 'rgba(255,255,255,0.8)' }}>
                                {inboxCount > 0
                                    ? `Organisation account · ${inboxCount} waiting in Inbox`
                                    : 'Organisation account'}
                            </Text>
                            <Text
                                size="10px"
                                ml="auto"
                                style={{ color: 'rgba(255,255,255,0.7)', cursor: 'pointer' }}
                            >
                                Tap to show QR ↺
                            </Text>
                        </Group>
                    </Box>
                </Box>

                {/* ── Back face (QR) ── */}
                <Box
                    style={{
                        position: 'absolute',
                        inset: 0,
                        backfaceVisibility: 'hidden',
                        WebkitBackfaceVisibility: 'hidden',
                        transform: 'rotateY(180deg)',
                        background: '#fff',
                        borderRadius: 20,
                        display: 'flex',
                        flexDirection: 'column',
                        alignItems: 'center',
                        justifyContent: 'center',
                        gap: 10,
                        boxShadow: '0 8px 32px rgba(0,0,0,0.4)',
                    }}
                >
                    <QRCode value={qrValue} size={110} fgColor="#0c3554" bgColor="#fff" />
                    <Text size="xs" c="dimmed" ta="center">
                        Show this to identify {displayName}
                    </Text>
                </Box>
            </Box>
        </Box>
    );
}

/* ─── Main export ─────────────────────────────────────────────────── */

export default function ActionCenter({
    contextMode,
    inboxCount,
    proofCount,
    assignedFieldTaskCount = 0,
    orgLabel,
    activeWorkflowTypes = [],
    userName,
    userAccountId,
    expiringCount = 0,
    belowActions,
}: ActionCenterProps) {
    const theme = useMantineTheme();
    const { colorScheme } = useMantineColorScheme();
    const isDark = colorScheme === 'dark';
    const router = useRouter();
    const [requestOpened, setRequestOpened] = useState(false);
    const { notify } = usePhoneOperations();
    // Work time belongs to the person, so it uses their own account in either mode.
    const [personalToken, setPersonalToken] = useState<string | null>(null);
    useEffect(() => setPersonalToken(getPersonalWalletToken() || getWalletToken()), []);
    const personalApi = useMemo(() => (personalToken ? operationsApi(API_BASE_URL, personalToken) : null), [personalToken]);

    const isOrg = contextMode === 'org';
    const isEmployee = isOrg && isEmployeeOrgRole();
    const hasFieldExecution = activeWorkflowTypes.some((workflowType) => {
        const normalizedType = String(workflowType || '').toLowerCase();
        return normalizedType.includes('field') || normalizedType.includes('fept');
    });
    const canUseFeptUi = isEmployee && hasFieldExecution;

    const glassStyle = {
        background: isDark ? 'rgba(26, 27, 30, 0.65)' : 'rgba(255, 255, 255, 0.7)',
        backdropFilter: 'blur(10px) saturate(180%)',
        border: `1px solid ${isDark ? 'rgba(255, 255, 255, 0.1)' : 'rgba(0, 0, 0, 0.05)'}`,
        borderRadius: theme.radius.lg,
        transition: 'transform 150ms ease, box-shadow 150ms ease',
    };

    return (
        <Box>
            <Stack gap="md">
                {/* ── Zone 1: Identity Card (personal) / Org Hero (org) ── */}
                {!isOrg ? (
                    <IdentityCard
                        userName={userName}
                        userAccountId={userAccountId}
                        proofCount={proofCount}
                        expiringCount={expiringCount}
                        isDark={isDark}
                    />
                ) : (
                    <OrganisationCard
                        orgLabel={orgLabel}
                        inboxCount={inboxCount}
                        isDark={isDark}
                    />
                )}

                <Group align="center" wrap="nowrap" gap="xs">
                    <Group grow wrap="nowrap" style={{ flex: 1 }}>
                        <Button leftSection={<IconScan size={20} />} onClick={() => router.push('/scan')}>
                            Scan QR code
                        </Button>
                        {SHOW_REQUEST_MENUS && (
                            <Button variant="light" onClick={() => setRequestOpened(true)} data-tour="make-request">
                                Make a request
                            </Button>
                        )}
                    </Group>
                    <StepHelp
                        title={SHOW_REQUEST_MENUS ? 'Scan and requests' : 'Scan'}
                        points={
                            SHOW_REQUEST_MENUS
                                ? isOrg
                                    ? [
                                        'Scan checks a record someone shows you.',
                                        'Make a request starts a job, a purchase or a bill for this organisation.',
                                    ]
                                    : [
                                        'Scan checks a record someone shows you.',
                                        'Make a request asks your organisation for time off or an expense, or asks a business you deal with for a quote, a bill or a service.',
                                    ]
                                : ['Scan checks a record someone shows you.']
                        }
                    />
                </Group>
                {belowActions}
                <TimeClock api={personalApi} surface="phone" notify={notify} />
                {/* The org home's "Requests and documents" card already links to requests. */}
                {!isOrg && (
                    <Group gap="xs">
                        {SHOW_REQUEST_MENUS && (
                            <Button variant="subtle" justify="flex-start" mih={48} onClick={() => router.push('/my-requests')} data-tour="my-requests">
                                My requests
                            </Button>
                        )}
                        <Button variant="subtle" justify="flex-start" mih={48} onClick={() => router.push('/my-documents')} data-tour="my-documents">
                            My documents
                        </Button>
                    </Group>
                )}
                {/* Records issued to the organisation and kept in its name; the org tabs have no Records slot. */}
                {isOrg && ['owner', 'admin'].includes(getOrgRoleClaim() || '') && (
                    <Button variant="default" leftSection={<IconWallet size={18} />} onClick={() => router.push('/proofs')}>
                        Organisation records
                    </Button>
                )}
                {SHOW_REQUEST_MENUS && <RequestSheet
                    opened={requestOpened}
                    onClose={() => setRequestOpened(false)}
                    context={{
                        contextMode,
                        activeOrgTenantId: isOrg ? getActiveOrgId() || undefined : undefined,
                        activeOrgName: orgLabel || undefined,
                        activeWorkflowTypes,
                        orgRole: getUserRole() || undefined,
                    }}
                />}

                {/* ── Org-only operational tiles ─────────────────────── */}
                {canUseFeptUi && assignedFieldTaskCount > 0 && (
                    <>
                        <Divider
                            label={
                                <Group gap={4}>
                                    <IconShieldCheck size={14} color={theme.colors.teal[6]} />
                                    <Text size="xs" fw={700} c="teal">
                                        Operations
                                    </Text>
                                </Group>
                            }
                            labelPosition="center"
                        />

                        <Grid gap="md">
                            {canUseFeptUi && assignedFieldTaskCount > 0 && (
                                <Grid.Col span={6}>
                                    <UnstyledButton onClick={() => router.push('/finance?tab=field')} style={{ width: '100%', height: '100%' }}>
                                        <Card
                                            p="md"
                                            radius="lg"
                                            withBorder
                                            h="100%"
                                            style={{
                                                ...glassStyle,
                                                background: isDark ? 'rgba(59, 130, 246, 0.12)' : 'rgba(59, 130, 246, 0.05)',
                                                borderColor: isDark ? 'rgba(59, 130, 246, 0.22)' : 'rgba(59, 130, 246, 0.15)',
                                                boxShadow: '0 4px 12px rgba(59, 130, 246, 0.08)',
                                            }}
                                        >
                                            <Stack gap="xs" h="100%" justify="space-between">
                                                <Group justify="space-between" align="flex-start">
                                                    <ThemeIcon size={40} radius="md" variant="light" color="blue">
                                                        <IconActivity size={24} />
                                                    </ThemeIcon>
                                                    <Badge color="blue" size="xs" variant="filled">
                                                        {assignedFieldTaskCount}
                                                    </Badge>
                                                </Group>
                                                <Box>
                                                    <Text fw={700} size="sm">My Field Jobs</Text>
                                                    <Text size="xs" c="dimmed" mt={2}>Assigned tasks</Text>
                                                </Box>
                                            </Stack>
                                        </Card>
                                    </UnstyledButton>
                                </Grid.Col>
                            )}

                        </Grid>
                    </>
                )}
            </Stack>
        </Box>
    );
}
