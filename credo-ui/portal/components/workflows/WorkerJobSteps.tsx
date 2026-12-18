import React, { useEffect, useState } from 'react';
import { Alert, Button, Checkbox, Group, Image, Loader, Modal, Progress, Select, Stack, Text, Textarea, TextInput } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { fieldEvidenceResumePayload, type EvidencePhase, type FieldEvidencePayload } from '../../../shared/fieldEvidence';
import { ON_SITE_CHECK_PAUSES, onSiteCheckPayload, validateCheckpointPayload } from '../../../../src/services/workflow/actions/fieldCheckpoints';
import { SAFETY_HOLD_COPY } from '../finance/financeStages';
import { holdWaitsForOrganisation, purchaseReceiptLine, type AuditHold, type PurchaseReceipt } from '../finance/jobAuditTrail';
import LiveJobPhoto, { readJobLocation } from './LiveJobPhoto';
import { locationAttemptWords } from '../../../shared/location';
import { base64Bytes, sendingPhotosWords } from '../../../shared/operations/newJobFileUpload';
import { taskProgress } from '../../../shared/state/taskStore';

export default function WorkerJobSteps({ pauseReason, canWork, held, safetyHold, purchaseReceipts, resume, onRefresh, siteAddress, office }: {
    pauseReason: string;
    canWork: boolean;
    held: boolean;
    safetyHold?: AuditHold;
    purchaseReceipts: PurchaseReceipt[];
    resume: (payload: Record<string, unknown>) => Promise<void>;
    onRefresh: () => void | Promise<unknown>;
    siteAddress?: string;
    office?: boolean;
}) {
    const [busy, setBusy] = useState(false);
    const [busyKey, setBusyKey] = useState('');
    const [completedPause, setCompletedPause] = useState<string | null>(null);
    const [locating, setLocating] = useState('');
    const [error, setError] = useState('');
    const [siteCode, setSiteCode] = useState('');
    const [offSiteReason, setOffSiteReason] = useState('');
    const [decision, setDecision] = useState<string | null>(null);
    const [hazards, setHazards] = useState('');
    const [controls, setControls] = useState('');
    const [ppe, setPpe] = useState(false);
    const [reason, setReason] = useState('');
    const [fixBy, setFixBy] = useState<string | null>('organisation');
    const [whatChanged, setWhatChanged] = useState('');
    const [holdPhoto, setHoldPhoto] = useState<FieldEvidencePayload | null>(null);
    const [photos, setPhotos] = useState<FieldEvidencePayload[]>([]);
    const [notes, setNotes] = useState('');
    const [finished, setFinished] = useState(false);
    const [dialogOpen, setDialogOpen] = useState(false);
    const resetStepInputs = () => {
        setLocating('');
        setError('');
        setSiteCode('');
        setOffSiteReason('');
        setDecision(null);
        setHazards('');
        setControls('');
        setPpe(false);
        setReason('');
        setFixBy('organisation');
        setWhatChanged('');
        setHoldPhoto(null);
        setPhotos([]);
        setNotes('');
        setFinished(false);
    };
    useEffect(() => {
        resetStepInputs();
        setCompletedPause((prev) => (prev && prev !== pauseReason ? null : prev));
    }, [pauseReason]);
    // The before photos belong to the one on-site check, with the site and the safety check.
    const onSiteCheck = ON_SITE_CHECK_PAUSES.has(pauseReason);
    const answersDone = pauseReason === 'await_evidence_before';
    const phase: EvidencePhase | undefined = pauseReason === 'await_evidence_concealed' ? 'concealed'
        : pauseReason === 'await_evidence_after' ? 'after'
            : pauseReason === 'await_evidence_receipt' ? 'receipt' : undefined;
    const isWorkerStep = ['await_worker_start', 'await_arrival'].includes(pauseReason) || onSiteCheck || Boolean(phase);
    if (!isWorkerStep) return null;
    if (!canWork) return <Text size="sm" c="dimmed">The assigned worker continues this step from the portal or mobile app.</Text>;

    const save = async (payload: () => Promise<Record<string, unknown>>, isHold = false, key = 'step') => {
        if (busy) return;
        const evidenceTaskId = `evidence-send:${pauseReason}:${Date.now()}`;
        setBusy(true);
        setBusyKey(key);
        setError('');
        taskProgress.start({
            id: evidenceTaskId,
            kind: 'evidence_send',
            title: photos.length > 0
                ? sendingPhotosWords(photos.map((photo) => base64Bytes(photo.imageBase64 || '')))
                : 'Saving this step…',
            phase: 'sending',
            blocking: false,
        });
        try {
            await resume(await payload());
            setCompletedPause(pauseReason);
            notifications.show({ title: 'Step saved', message: 'Moving to the next step…', color: 'green' });
            resetStepInputs();
            setDialogOpen(false);
        } catch (error) {
            const message = error instanceof Error ? error.message : 'Could not save this step.';
            if (isHold && /on hold/i.test(message)) {
                // A "not safe" call is saved as a hold: the step is done for now, so the dialog steps aside.
                notifications.show({
                    title: SAFETY_HOLD_COPY.savedTitle,
                    message: fixBy === 'worker' ? SAFETY_HOLD_COPY.savedMessageWorker : SAFETY_HOLD_COPY.savedMessage,
                    color: 'orange',
                });
                setDialogOpen(false);
            } else setError(message);
        } finally {
            await Promise.resolve(onRefresh());
            taskProgress.end(evidenceTaskId);
            setBusy(false);
            setBusyKey('');
        }
    };

    const holding = !answersDone && decision === 'not_safe';
    const saveOnSiteCheck = () => save(async () => {
        const answers = answersDone ? {} : onSiteCheckPayload({
            found: hazards,
            decision: decision === 'safe' || decision === 'not_safe' ? decision : '',
            controls,
            ppeConfirmed: ppe,
            whatChanged,
            holdReason: reason,
            holdPhoto: holdPhoto ? {
                photoUri: `data:${holdPhoto.mimeType};base64,${holdPhoto.imageBase64}`,
                evidenceHash: holdPhoto.sha256 || '',
            } : undefined,
            fixBy: fixBy === 'worker' ? 'worker' : 'organisation',
        });
        if ('riskAssessment' in answers) {
            const check = validateCheckpointPayload('risk_assessment', answers.riskAssessment, {
                riskAssessment: { openHold: Boolean(safetyHold), waitingForOrganisation: holdWaitsForOrganisation(safetyHold) },
            });
            if (!check.ok && !check.blocked) throw new Error(check.error);
        }
        if (holding) return answers;
        const [primary, ...attachments] = photos;
        if (!primary) throw new Error('Take at least one before photo, before any work.');
        return { ...answers, ...fieldEvidenceResumePayload({ ...primary, notes, attachments }, 'before') };
    }, holding);

    // The form for one step. It opens in a dialog, as the phone opens its sheet; the job page keeps one button.
    const stepContent = <Stack gap="sm">
            {error && (
                <Alert
                    color="red"
                    title={pauseReason === 'await_arrival' ? 'Arrival not confirmed' : 'Could not save this step'}
                >
                    {error}
                </Alert>
            )}
            {busy && photos.length > 0 && (
                <Stack gap={4} aria-live="polite" role="status">
                    <Text size="sm">{sendingPhotosWords(photos.map((photo) => base64Bytes(photo.imageBase64 || '')))}</Text>
                    <Progress value={100} animated size="sm" aria-label="Sending the photos" />
                </Stack>
            )}
            {pauseReason === 'await_arrival' && <>
                <Text size="sm" c="dimmed">Share this device's location to confirm you are on site, or enter the site code. A location away from the site needs the office to accept it with a reason.</Text>
                <TextInput label="Site code (optional)" value={siteCode} onChange={(event) => setSiteCode(event.currentTarget.value)} />
                {office && (
                    <TextInput
                        label="Accept away from the site (office only)"
                        description="A reason is required when the phone is not at the site."
                        value={offSiteReason}
                        onChange={(event) => setOffSiteReason(event.currentTarget.value)}
                    />
                )}
                {locating && (
                    <Group gap="xs" aria-live="polite" role="status">
                        <Loader size="xs" />
                        <Text size="sm">{locating}</Text>
                    </Group>
                )}
                <Button loading={busy} disabled={held} onClick={() => void save(async () => {
                    const site = siteAddress ? { address: siteAddress } : undefined
                    const accepted = office && offSiteReason.trim()
                        ? { acceptedOffSite: true, offSiteReason: offSiteReason.trim() }
                        : {}
                    if (siteCode.trim()) {
                        return { arrival: { qrToken: siteCode.trim(), site, ...accepted } }
                    }
                    try {
                        const gps = await readJobLocation((attempt) => setLocating(locationAttemptWords(attempt)))
                        return { arrival: { gps, site, ...accepted } }
                    } finally {
                        setLocating('')
                    }
                })}>Share location &amp; confirm</Button>
            </>}
            {onSiteCheck && <>
                <Text size="sm" c="dimmed">
                    {answersDone
                        ? 'Your answers are saved. Take the before photos, before any work.'
                        : 'One check before any work: what you found on site, whether it is safe to start, and the before photos. If it is not safe, the job goes on hold and your organisation is told.'}
                </Text>
                {!answersDone && <>
                    {safetyHold && <Alert color="orange">
                        <Text size="sm">{safetyHold.reason}</Text>
                        {safetyHold.resolutionNote && <Text size="sm">What was done: {safetyHold.resolutionNote}</Text>}
                        {holdWaitsForOrganisation(safetyHold) && <Text size="sm">{SAFETY_HOLD_COPY.waitingHelp}</Text>}
                    </Alert>}
                    <Textarea label={SAFETY_HOLD_COPY.hazardsLabel} description={SAFETY_HOLD_COPY.hazardsHelp} value={hazards} onChange={(event) => setHazards(event.currentTarget.value)} />
                    <Select label="Is it safe to start?" value={decision} onChange={setDecision} data={[
                        { value: 'safe', label: SAFETY_HOLD_COPY.choiceSafe },
                        { value: 'not_safe', label: SAFETY_HOLD_COPY.choiceNotSafe },
                    ]} />
                    {decision === 'safe' && <>
                        <Textarea label="What you did to make it safe (optional)" value={controls} onChange={(event) => setControls(event.currentTarget.value)} />
                        <Checkbox label="I have the protective equipment this job needs" checked={ppe} onChange={(event) => setPpe(event.currentTarget.checked)} />
                        {safetyHold && <Textarea required label={SAFETY_HOLD_COPY.whatChangedLabel} value={whatChanged} onChange={(event) => setWhatChanged(event.currentTarget.value)} />}
                    </>}
                    {decision === 'not_safe' && <>
                        <Textarea required label={SAFETY_HOLD_COPY.reasonLabel} value={reason} onChange={(event) => setReason(event.currentTarget.value)} />
                        <Select label={SAFETY_HOLD_COPY.fixByLabel} value={fixBy} onChange={setFixBy} data={[
                            { value: 'organisation', label: SAFETY_HOLD_COPY.fixByOrganisation },
                            { value: 'worker', label: SAFETY_HOLD_COPY.fixByWorker },
                        ]} />
                        {holdPhoto && <Image src={`data:${holdPhoto.mimeType};base64,${holdPhoto.imageBase64}`} alt="What made the job unsafe" h={140} fit="contain" />}
                        <LiveJobPhoto requireLocation={false} onCapture={setHoldPhoto} />
                    </>}
                </>}
                {(answersDone || decision === 'safe') && <>
                    <Text fw={500} size="sm">Before photos</Text>
                    <Group>
                        {photos.map((photo, index) => <Stack key={`${photo.timestamp}-${index}`} gap={4}>
                            <Image src={`data:${photo.mimeType};base64,${photo.imageBase64}`} alt={`Before photo ${index + 1}`} w={100} h={80} fit="cover" />
                            <Button size="xs" variant="subtle" disabled={busy} onClick={() => setPhotos((current) => current.filter((_, i) => i !== index))}>Remove photo {index + 1}</Button>
                        </Stack>)}
                    </Group>
                    <LiveJobPhoto requireLocation onCapture={(photo) => setPhotos((current) => [...current, photo])} />
                    <Textarea label="Notes (optional)" value={notes} onChange={(event) => setNotes(event.currentTarget.value)} />
                </>}
                <Button color={holding ? 'orange' : 'green'} loading={busy}
                    disabled={held || (answersDone
                        ? photos.length === 0
                        : !decision || (decision === 'safe' && (photos.length === 0 || holdWaitsForOrganisation(safetyHold))))}
                    onClick={() => void saveOnSiteCheck()}>
                    {holding ? SAFETY_HOLD_COPY.submitHold : 'Save the on-site check'}
                </Button>
            </>}
            {phase && <>
                {phase === 'after' && <Checkbox label="Yes, the work is finished" checked={finished} onChange={(event) => setFinished(event.currentTarget.checked)} />}
                {(phase !== 'after' || finished) && <>
                    <Group>
                        {photos.map((photo, index) => <Stack key={`${photo.timestamp}-${index}`} gap={4}>
                            <Image src={`data:${photo.mimeType};base64,${photo.imageBase64}`} alt={`Live photo ${index + 1}`} w={100} h={80} fit="cover" />
                            <Button size="xs" variant="subtle" disabled={busy} onClick={() => setPhotos((current) => current.filter((_, i) => i !== index))}>Remove photo {index + 1}</Button>
                        </Stack>)}
                    </Group>
                    <LiveJobPhoto requireLocation={phase !== 'receipt'} onCapture={(photo) => setPhotos((current) => [...current, photo])} />
                    <Textarea label="Notes (optional)" value={notes} onChange={(event) => setNotes(event.currentTarget.value)} />
                    <Button disabled={held || photos.length === 0 || (busy && busyKey !== 'photos')} loading={busy && busyKey === 'photos'} onClick={() => void save(async () => {
                        const [primary, ...attachments] = photos;
                        if (!primary) throw new Error('Take a live photo first.');
                        return fieldEvidenceResumePayload({ ...primary, notes, attachments }, phase);
                    }, false, 'photos')}>Save {phase} photo{photos.length > 1 ? 's' : ''}</Button>
                </>}
                {phase === 'receipt' && <>
                    {purchaseReceipts.length > 0 && <>
                        {purchaseReceipts.map((receipt, index) => <Text size="sm" key={index}>{purchaseReceiptLine(receipt)}</Text>)}
                        <Button variant="light" loading={busy && busyKey === 'receipts'} disabled={held || (busy && busyKey !== 'receipts')} onClick={() => void save(async () => ({ phase, usePurchaseReceipts: true }), false, 'receipts')}>Use the purchase receipts ({purchaseReceipts.length})</Button>
                    </>}
                    <Button variant="light" color="gray" loading={busy && busyKey === 'noReceipt'} disabled={held || (busy && busyKey !== 'noReceipt')} onClick={() => void save(async () => ({ phase, noReceipt: true }), false, 'noReceipt')}>No materials bought - carry on</Button>
                </>}
            </>}
        </Stack>;

    // The same words the phone puts on its buttons and sheets for each step.
    const dialogTitle = pauseReason === 'await_arrival'
        ? 'Confirm arrival'
        : onSiteCheck
            ? 'On-site check (site, safety, before photos)'
            : phase === 'concealed'
                ? 'Photo the hidden work'
                : phase === 'after'
                    ? 'After photos (work done)'
                    : 'Receipts for materials';
    const ctaLabel = pauseReason === 'await_arrival'
        ? 'Confirm arrival'
        : onSiteCheck
            ? answersDone
                ? 'Take before photos'
                : safetyHold
                    ? SAFETY_HOLD_COPY.redoButton
                    : 'Do the on-site check'
            : phase === 'concealed'
                ? 'Photo the hidden work'
                : phase === 'after'
                    ? 'Work done – take after photos'
                    : 'Add receipts for materials';
    // The worker cannot redo the safety check until the organisation marks the issue resolved.
    const waitingForOrganisation = onSiteCheck && !answersDone && holdWaitsForOrganisation(safetyHold);

    return <Stack gap="xs" data-testid="worker-step">
        {held && <Alert color="orange">This job is waiting for related work. Its next step is held.</Alert>}
        {onSiteCheck && safetyHold && !answersDone && <Alert color="orange" title={SAFETY_HOLD_COPY.savedTitle}>
            <Text size="sm">{safetyHold.reason}</Text>
            {safetyHold.resolutionNote && <Text size="sm">What was done: {safetyHold.resolutionNote}</Text>}
        </Alert>}
        {pauseReason === 'await_worker_start' ? (
            // The job starts by itself once the checks and the before photos are in; no start click.
            <Text size="sm" c="dimmed">Starting the job…</Text>
        ) : waitingForOrganisation ? (
            <>
                <Button color="gray" variant="light" disabled>{SAFETY_HOLD_COPY.waitingButton}</Button>
                <Text size="xs" c="dimmed">{SAFETY_HOLD_COPY.waitingHelp}</Text>
            </>
        ) : completedPause === pauseReason ? (
            <Button color="teal" variant="light" loading disabled>
                Moving to next step…
            </Button>
        ) : (
            <Button color="teal" disabled={held} onClick={() => { setError(''); setDialogOpen(true); }}>
                {ctaLabel}
            </Button>
        )}
        {pauseReason !== 'await_worker_start' && <Modal
            opened={dialogOpen}
            onClose={() => {
                if (!busy) setDialogOpen(false);
            }}
            title={dialogTitle}
            centered
            size="lg"
            radius="lg"
            closeOnClickOutside={!busy}
            closeOnEscape={!busy}
            withCloseButton={!busy}
        >
            {stepContent}
        </Modal>}
    </Stack>;
}
