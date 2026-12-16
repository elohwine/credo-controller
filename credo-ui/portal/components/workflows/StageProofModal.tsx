import React, { useContext, useEffect, useState } from 'react';
import { useRouter } from 'next/router';
import { Modal, Stack, Text, Paper, Button, Center, Loader, Alert, Collapse, Group, UnstyledButton, Checkbox, Progress, Title } from '@mantine/core';
import { IconWallet, IconExternalLink, IconCopy, IconId, IconChevronDown, IconShieldCheck, IconRefresh } from '@tabler/icons-react';
import QRCode from 'react-qr-code';
import { EnvContext } from '@/pages/_app';
import { feedback } from '@/lib/feedback';
import { LottiePlayer } from '@/components/feedback/LottiePlayer';
import { shareWithLines } from '@/components/finance/financeStages';
import { clientStageOf, matchStepCards, resolveCredentialId, shareAndFinishStep, SHARE_STEP_PHASES, SHARE_STEP_PERCENT, stepConsentOf, type ShareStepPhase, type StepReview } from '@/lib/stepProofShare';
import StepShareCards from './StepShareCards';
import { SignOffSuccess } from '../../../shared/SignOffSuccess';
import { JOB_SIGNOFF_REDIRECT_DELAY_MS, jobActivityPath, orgRoleOfToken, signOffStaysOnJob } from '../../../shared/jobActivity';
import { isOrgContextActive } from '@/utils/portalTenant';
import { getPortalTaskPass } from '@/utils/organizationContext';
import { leaveTaskTo } from '@/lib/portalContext';
import { taskProgress } from '../../../shared/state/taskStore';

interface StageProofModalProps {
    opened: boolean;
    onClose: () => void;
    title: string;
    description: string;
    requestUrl: string | null;
    /** The second request the server prepared for this step, tried when the first is not accepted. */
    fallbackRequestUrl?: string | null;
    /** Proof request id, carried to the review screen so the step can finish after the person shares. */
    requestId?: string | null;
    /** Extra details the review screen needs (which job or request, and which step). */
    review?: Record<string, string>;
    creating: boolean;
    error?: string | null;
    /**
     * The step is finished inside this dialog: the person picks the card, sees what is shared,
     * agrees and confirms here. Called when the person closes the dialog after the step is saved, so the screen can reload it.
     */
    onFinished?: () => void;
    /** Make a new request for the same step (a used or refused request cannot be shared again). */
    onStartAgain?: () => void;
}

function toWalletLink(requestUrl: string): string {
    try {
        const requestUri = new URL(requestUrl).searchParams.get('request_uri');
        if (requestUri) return `openid4vp://authorize?request_uri=${encodeURIComponent(requestUri)}`;
    } catch {
        // keep the raw request URL
    }
    return requestUrl;
}

/** QR codes hold ~2.9 KB; local-dev requests are sent by value and can be far larger. */
const MAX_QR_LINK_LENGTH = 2500;

/** The API says this when the wallet has no role card for the organization yet. */
export function isMissingRoleCardError(message?: string | null): boolean {
    return /role card/i.test(String(message || ''));
}

/** Drop the "(missing: …)" log hint the API appends so people only see the plain sentence. */
const GENERIC_STEP_ERROR = 'This step could not be completed right now. Please try again, or ask your administrator for help.';

export function plainProofError(message?: string | null): string {
    const cleaned = String(message || '').replace(/\s*\(missing:[^)]*\)\s*$/i, '').replace(/^Presentation failed:\s*/i, '').trim();
    if (/presentations? failed verification|PEX submission failed/i.test(cleaned)) {
        return 'Your staff card was not accepted for this step. Start again; if it happens again, ask the office to send your staff card again.';
    }
    if (/request_object|failed with status code '?400/i.test(cleaned)) {
        return 'This request was already used. Start again to make a new one.';
    }
    // Raw technical dumps (JSON, stack traces, credential ids) are not for end users.
    if (cleaned.length > 240 || /[{}"]|_jwt_vc|\bTS\d+\b|Error:/.test(cleaned)) return GENERIC_STEP_ERROR;
    return cleaned;
}

type Phase = 'loading' | 'review' | 'none' | 'busy' | 'done' | 'failed';

/**
 * Wallet-proof step. The person reviews what will be shared before anything is sent. With
 * `onFinished` the whole step happens here, as on the phone: the card, what it shares, agree,
 * confirm, done. Without it the review opens on the wallet page. Another phone can scan the code,
 * or any wallet that understands the link can open it.
 */
export default function StageProofModal({
    opened, onClose, title, description, requestUrl, fallbackRequestUrl, requestId, review, creating, error, onFinished, onStartAgain,
}: StageProofModalProps) {
    const router = useRouter();
    const env = useContext(EnvContext);
    const backend = env?.NEXT_PUBLIC_VC_REPO || 'http://localhost:3000';
    const embedded = Boolean(onFinished);
    const [moreOpen, setMoreOpen] = useState(false);
    const [phase, setPhase] = useState<Phase>('loading');
    const [matches, setMatches] = useState<any[]>([]);
    const [selected, setSelected] = useState<string[]>([]);
    const [agreed, setAgreed] = useState(false);
    const [busyStep, setBusyStep] = useState<ShareStepPhase>('sharing');
    const [failure, setFailure] = useState('');
    const [attempt, setAttempt] = useState(0);
    // Decided when the step is saved: an owner or admin stays on the job; a worker with only a pass for it goes to their activity.
    const [staysOnJob, setStaysOnJob] = useState(true);
    const walletLink = requestUrl ? toWalletLink(requestUrl) : '';
    const canShowQr = walletLink.length > 0 && walletLink.length <= MAX_QR_LINK_LENGTH;
    const missingRoleCard = isMissingRoleCardError(error);
    const stepReview = (review || {}) as StepReview;
    const jobSignOff = stepReview.proofStage === 'acknowledgement';

    useEffect(() => {
        if (!embedded || !opened || !requestUrl) return;
        const controller = new AbortController();
        setPhase('loading');
        setMatches([]);
        setSelected([]);
        setAgreed(false);
        setFailure('');
        matchStepCards({
            backend,
            requestUrl,
            fallbackRequestUrl,
            stage: clientStageOf(stepReview),
            orgTenantId: stepReview.orgTenantId,
            workflowRunId: stepReview.workflowRunId,
            signal: controller.signal,
        }).then((found) => {
            if (controller.signal.aborted) return;
            setMatches(found);
            setSelected(found.map((match) => resolveCredentialId(match)).filter((id): id is string => Boolean(id)));
            setPhase(found.length > 0 ? 'review' : 'none');
        }).catch((err: any) => {
            if (controller.signal.aborted) return;
            setFailure(plainProofError(err?.response?.data?.message || err?.message || 'Your wallet could not be checked.'));
            setPhase('failed');
        });
        return () => controller.abort();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [embedded, opened, requestUrl, fallbackRequestUrl, attempt]);

    const reviewOnThisDevice = () => {
        if (!requestUrl || typeof window === 'undefined') return;
        const ref = `vp-review-${Date.now()}`;
        window.sessionStorage.setItem(ref, requestUrl);
        const params = new URLSearchParams({
            mode: 'approval',
            presentationRequestRef: ref,
            returnTo: router.asPath.split('#')[0] || '/finance',
        });
        if (requestId) params.set('requestId', requestId);
        for (const [key, value] of Object.entries(review || {})) {
            if (value) params.set(key, value);
        }
        void router.push(`/wallet?${params.toString()}`);
    };

    const share = async () => {
        if (!requestUrl) return;
        const shareTaskId = `share-finish:${requestId || requestUrl.slice(-24)}`;
        setPhase('busy');
        setBusyStep('sharing');
        taskProgress.start({
            id: shareTaskId,
            kind: 'share_finish',
            title: SHARE_STEP_PHASES.sharing,
            phase: 'sharing',
            percent: SHARE_STEP_PERCENT.sharing,
            blocking: false,
        });
        try {
            await shareAndFinishStep({
                backend,
                requestUrl,
                fallbackRequestUrl,
                requestId,
                selectedCredentials: selected,
                review: stepReview,
                onPhase: (next) => {
                    setBusyStep(next);
                    taskProgress.update(shareTaskId, {
                        title: SHARE_STEP_PHASES[next],
                        phase: next,
                        percent: SHARE_STEP_PERCENT[next],
                    });
                },
            });
            setStaysOnJob(signOffStaysOnJob({ orgContext: isOrgContextActive(), taskPass: Boolean(getPortalTaskPass()), orgRole: orgRoleOfToken(window.localStorage.getItem('credoOrgToken')) }));
            setPhase('done');
        } catch (err: any) {
            setFailure(plainProofError(err?.response?.data?.message || err?.response?.data?.error || err?.message));
            setPhase('failed');
        } finally {
            taskProgress.end(shareTaskId);
        }
    };

    const startAgain = () => {
        setFailure('');
        if (onStartAgain) onStartAgain();
        else setAttempt((value) => value + 1);
    };

    const close = () => {
        if (phase === 'busy') return;
        setMoreOpen(false);
        if (phase === 'done' && stepReview.workflowRunId && !staysOnJob) {
            // A worker holds a pass for this one job: their own activity keeps the exact summary for their audit.
            onClose();
            leaveTaskTo(router, jobActivityPath(stepReview.workflowRunId));
            return;
        }
        onClose();
        // The screen reloads the step after the person has seen it is done; reloading earlier closes this dialog.
        if (phase === 'done') onFinished?.();
    };

    const otherWays = requestUrl && (
        <>
            <UnstyledButton onClick={() => setMoreOpen((open) => !open)} aria-expanded={moreOpen}>
                <Group gap={6} justify="center">
                    <Text size="sm" c="dimmed">Other ways</Text>
                    <IconChevronDown size={16} style={{ transform: moreOpen ? 'rotate(180deg)' : undefined }} />
                </Group>
            </UnstyledButton>
            <Collapse expanded={moreOpen}>
                <Stack align="center" gap="xs" w="100%">
                    {canShowQr ? (
                        <>
                            <Text size="xs" c="dimmed" ta="center">
                                Scan with the app, or with any other wallet, on your phone.
                            </Text>
                            <Paper p="md" radius="md" withBorder bg="white">
                                <QRCode value={walletLink} size={160} />
                            </Paper>
                        </>
                    ) : (
                        <Text size="xs" c="dimmed" ta="center">
                            Scanning is not available for this link.
                        </Text>
                    )}
                    <Button
                        variant="subtle" color="gray" size="xs" fullWidth
                        leftSection={<IconExternalLink size={14} />}
                        onClick={() => window.open(walletLink, '_blank')}
                    >
                        Open in a wallet on this device
                    </Button>
                    <Button
                        variant="subtle" color="gray" size="xs" fullWidth
                        leftSection={<IconCopy size={14} />}
                        onClick={() => {
                            void navigator.clipboard?.writeText(walletLink || requestUrl)
                                .then(() => feedback.success('Paste it into a wallet to share your card.', { title: 'Link copied' }))
                                .catch(() => feedback.error('Copy did not work on this browser. Use the code instead.', { title: 'Could not copy' }));
                        }}
                    >
                        Copy link
                    </Button>
                </Stack>
            </Collapse>
        </>
    );

    const shareWith = shareWithLines({
        orgName: stepReview.orgName,
        mode: 'approval',
        stage: stepReview.proofStage,
    });

    const embeddedBody = (
        <Stack gap="md" w="100%">
            {(creating || phase === 'loading') && (
                <Group justify="center" py="md" role="status">
                    <Loader size="sm" />
                    <Text size="sm">{creating ? 'Preparing this step…' : 'Finding your staff card…'}</Text>
                </Group>
            )}
            {!creating && phase === 'review' && (
                <>
                    <Paper withBorder radius="md" p="md" data-testid="share-with">
                        <Text size="xs" c="dimmed">Who receives this</Text>
                        <Text fw={600}>{shareWith.who.charAt(0).toUpperCase() + shareWith.who.slice(1)}</Text>
                        {shareWith.why && (
                            <>
                                <Text size="xs" c="dimmed" mt="xs">What it is for</Text>
                                <Text size="sm">{shareWith.why}</Text>
                            </>
                        )}
                    </Paper>
                    <StepShareCards matches={matches} selectedIds={selected} onChange={setSelected} />
                    <Checkbox
                        checked={agreed}
                        onChange={(event) => setAgreed(event.currentTarget.checked)}
                        label={stepConsentOf(stepReview)}
                    />
                    <Button
                        fullWidth
                        size="md"
                        radius="xl"
                        color="grape"
                        leftSection={<IconShieldCheck size={18} />}
                        disabled={selected.length === 0 || !agreed}
                        onClick={() => void share()}
                    >
                        {jobSignOff ? 'Share and sign off' : 'Share and continue'}
                    </Button>
                    <Text size="xs" c="dimmed" ta="center">Nothing is sent until you confirm.</Text>
                </>
            )}
            {!creating && phase === 'none' && (
                <>
                    <Alert color="orange" variant="light" title="No staff card for this step">
                        Your wallet has no card that answers this step. Accept your staff card from your personal inbox, or ask the office to send it again. Nothing was shared and the step is still waiting.
                    </Alert>
                    <Button variant="light" radius="xl" leftSection={<IconRefresh size={16} />} onClick={() => setAttempt((value) => value + 1)}>
                        Check again
                    </Button>
                </>
            )}
            {phase === 'busy' && (
                <Stack gap={6} role="status" aria-live="polite">
                    <Text size="sm">{SHARE_STEP_PHASES[busyStep]}</Text>
                    <Progress
                        value={SHARE_STEP_PERCENT[busyStep]}
                        animated
                        size="sm"
                        aria-label="Finishing this step"
                    />
                    <Text size="xs" c="dimmed">Keep this window open.</Text>
                </Stack>
            )}
            {phase === 'done' && (
                <SignOffSuccess
                    animation={<LottiePlayer kind="workflow_complete" size={140} loop={false} />}
                    title={jobSignOff ? 'Your job sign-off is saved' : 'This step is done'}
                    detail={stepReview.workflowRunId && !staysOnJob
                        ? 'Your name, the time and each step are kept in your activity.'
                        : 'The job shows it now, with your name and the time.'}
                    staysOnJob={staysOnJob}
                    autoCloseMs={stepReview.workflowRunId ? JOB_SIGNOFF_REDIRECT_DELAY_MS : undefined}
                    closeLabel={stepReview.workflowRunId ? 'Close' : 'Done'}
                    onClose={close}
                />
            )}
            {!creating && phase === 'failed' && (
                <>
                    <Alert color="red" variant="light" title={jobSignOff ? 'We could not confirm the sign-off' : 'This step was not confirmed'}>
                        {failure || GENERIC_STEP_ERROR}
                    </Alert>
                    <Button radius="xl" color="red" variant="light" leftSection={<IconRefresh size={16} />} onClick={startAgain}>
                        Start again
                    </Button>
                </>
            )}
            {!creating && (phase === 'review' || phase === 'none' || phase === 'failed') && otherWays}
        </Stack>
    );

    return (
        <Modal
            opened={opened}
            onClose={close}
            title={title}
            centered
            size={embedded ? 'lg' : 'md'}
            closeOnClickOutside={phase !== 'busy'}
            closeOnEscape={phase !== 'busy'}
            withCloseButton={phase !== 'busy'}
        >
            <Stack align="center" py="sm">
                {phase !== 'done' && <Text size="sm" ta="center" c="dimmed">{description}</Text>}
                {embedded && !error && (creating || requestUrl) && embeddedBody}
                {!embedded && creating && <Center py="lg"><Loader /></Center>}
                {!embedded && !creating && requestUrl && (
                    <>
                        <Button
                            fullWidth
                            leftSection={<IconWallet size={16} />}
                            onClick={reviewOnThisDevice}
                        >
                            Review and share on this device
                        </Button>
                        <Text size="xs" c="dimmed" ta="center">
                            You will see exactly what is shared before you confirm.
                        </Text>
                        {otherWays}
                    </>
                )}
                {!creating && !requestUrl && !error && (
                    <Text c="red" size="sm">We could not prepare this step. Close and try again.</Text>
                )}
                {error && (
                    <Alert color="red" variant="light" w="100%">
                        <Stack gap="xs">
                            <Text size="sm">{plainProofError(error)}</Text>
                            {missingRoleCard && (
                                <Button
                                    size="xs" variant="light" color="red"
                                    leftSection={<IconId size={14} />}
                                    onClick={() => { onClose(); void router.push('/organization/actors'); }}
                                >
                                    Add my role card under Who does what
                                </Button>
                            )}
                        </Stack>
                    </Alert>
                )}
            </Stack>
        </Modal>
    );
}
