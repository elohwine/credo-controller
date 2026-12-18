/**
 * Organisation Credentis Guard policy (G1/G2/G3). Same words on portal and phone.
 * Notifications are injected so this shared file does not import @mantine/notifications
 * (mobile/portal each resolve that package from their own tree).
 */
import { useEffect, useState } from 'react'
import { Button, Paper, Select, Stack, Switch, Text, TextInput, Title } from '@mantine/core'

export type GuardLevel = 'G1' | 'G2' | 'G3'

export interface GuardPolicy {
  orgTenantId: string
  minLevel: GuardLevel
  allowOtpRecovery: boolean
  dualAdminRecovery: boolean
  updatedAt: string
}

export interface GuardMemberOption {
  userId: string
  label: string
}

export type GuardNotify = (input: {
  message: string
  title?: string
  color?: string
}) => void

const LEVEL_OPTIONS = [
  { value: 'G1', label: 'G1 Baseline — PIN only' },
  { value: 'G2', label: 'G2 Device Guard — PIN + enrolled phone' },
  { value: 'G3', label: 'G3 Card Guard — PIN + phone + staff/identity card' },
]

export function CredentisGuardSettings({
  policy,
  canEdit,
  saving,
  onSave,
  members,
  onStartRecovery,
  onConfirmRecovery,
  notify,
}: {
  policy: GuardPolicy | null
  canEdit: boolean
  saving?: boolean
  onSave: (next: Partial<Pick<GuardPolicy, 'minLevel' | 'allowOtpRecovery' | 'dualAdminRecovery'>>) => void | Promise<void>
  members?: GuardMemberOption[]
  onStartRecovery?: (userId: string) => Promise<{ requestId: string; expiresAt: string }>
  onConfirmRecovery?: (requestId: string) => Promise<void>
  notify: GuardNotify
}) {
  const [targetUserId, setTargetUserId] = useState<string | null>(null)
  const [pendingRequestId, setPendingRequestId] = useState('')
  const [confirmId, setConfirmId] = useState('')
  const [busyKey, setBusyKey] = useState<string | null>(null)
  const busy = busyKey !== null

  if (!policy) return null

  const startWipe = async () => {
    if (!onStartRecovery || !targetUserId) return
    setBusyKey('start')
    try {
      const started = await onStartRecovery(targetUserId)
      setPendingRequestId(started.requestId)
      setConfirmId(started.requestId)
      notify({ message: 'Recovery started. A second owner or admin must confirm.', color: 'green' })
    } catch (err: any) {
      notify({
        title: 'Could not start recovery',
        message: err?.response?.data?.message || err?.message || 'Please try again.',
        color: 'red',
      })
    } finally {
      setBusyKey(null)
    }
  }

  const confirmWipe = async () => {
    if (!onConfirmRecovery || !confirmId.trim()) return
    setBusyKey('confirm')
    try {
      await onConfirmRecovery(confirmId.trim())
      setPendingRequestId('')
      setConfirmId('')
      setTargetUserId(null)
      notify({ message: 'Enrolled phones wiped. They can recover with PIN and re-enrol.', color: 'green' })
    } catch (err: any) {
      notify({
        title: 'Could not confirm',
        message: err?.response?.data?.message || err?.message || 'A different owner or admin must confirm.',
        color: 'red',
      })
    } finally {
      setBusyKey(null)
    }
  }

  return (
    <Paper withBorder radius="md" p="lg">
      <Stack gap="sm">
        <Title order={4}>Credentis Guard</Title>
        <Text size="sm" c="dimmed">
          Proprietary sign-in assurance: a device-bound key unlocked by fingerprint or face on the phone, and optionally
          a live staff or identity card. Not SMS codes or passkeys. Biometrics never leave the phone.
        </Text>
        <Select
          label="Minimum level for team members"
          data={LEVEL_OPTIONS}
          value={policy.minLevel}
          disabled={!canEdit || saving}
          onChange={(value) => {
            if (value === 'G1' || value === 'G2' || value === 'G3') void onSave({ minLevel: value })
          }}
        />
        <Switch
          label="Allow lost-phone recovery with a text or email code"
          description="Only when the person chooses “I lost my phone”. Not a silent bypass of Device Guard."
          checked={policy.allowOtpRecovery}
          disabled={!canEdit || saving}
          onChange={(event) => void onSave({ allowOtpRecovery: event.currentTarget.checked })}
        />
        <Switch
          label="Dual-admin recovery"
          description="Two owners or admins must confirm before wiping a member’s enrolled phones."
          checked={policy.dualAdminRecovery}
          disabled={!canEdit || saving}
          onChange={(event) => void onSave({ dualAdminRecovery: event.currentTarget.checked })}
        />

        {policy.dualAdminRecovery && canEdit && onStartRecovery && onConfirmRecovery ? (
          <Stack gap="sm" mt="xs">
            <Text size="sm" fw={500}>
              Wipe a member’s enrolled phones
            </Text>
            <Text size="sm" c="dimmed">
              One owner or admin starts. A different owner or admin confirms. The person then signs in with PIN and turns
              Device Guard on again.
            </Text>
            <Select
              label="Team member"
              placeholder="Choose who lost their phone"
              data={(members || []).map((m) => ({ value: m.userId, label: m.label }))}
              value={targetUserId}
              onChange={(value) => setTargetUserId(typeof value === 'string' ? value : null)}
              searchable
              nothingFoundMessage="No members loaded"
            />
            <Button
              variant="light"
              h={48}
              disabled={!targetUserId || busy}
              loading={busyKey === 'start'}
              onClick={() => void startWipe()}
            >
              Start recovery
            </Button>
            {pendingRequestId ? (
              <Text size="xs" c="dimmed">
                Give this code to a second owner or admin: {pendingRequestId}
              </Text>
            ) : null}
            <TextInput
              label="Confirm recovery code"
              description="A second owner or admin pastes the code from Start recovery."
              value={confirmId}
              onChange={(event) => setConfirmId(event.currentTarget.value.trim())}
            />
            <Button
              color="red"
              variant="light"
              h={48}
              disabled={!confirmId || busy}
              loading={busyKey === 'confirm'}
              onClick={() => void confirmWipe()}
            >
              Confirm wipe
            </Button>
          </Stack>
        ) : null}
      </Stack>
    </Paper>
  )
}

export function useCredentisGuardPolicy(
  orgTenantId: string | null | undefined,
  load: (orgId: string) => Promise<GuardPolicy>,
  save: (orgId: string, next: Partial<GuardPolicy>) => Promise<GuardPolicy>,
  notify: GuardNotify,
) {
  const [policy, setPolicy] = useState<GuardPolicy | null>(null)
  const [saving, setSaving] = useState(false)

  const refresh = () => {
    if (!orgTenantId) return
    void load(orgTenantId)
      .then(setPolicy)
      .catch(() => setPolicy(null))
  }

  useEffect(() => {
    refresh()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [orgTenantId])

  const onSave = async (next: Partial<Pick<GuardPolicy, 'minLevel' | 'allowOtpRecovery' | 'dualAdminRecovery'>>) => {
    if (!orgTenantId) return
    setSaving(true)
    try {
      const updated = await save(orgTenantId, next)
      setPolicy(updated)
      notify({ message: 'Credentis Guard saved.', color: 'green' })
    } catch (err: any) {
      notify({
        title: 'Could not save',
        message: err?.response?.data?.message || err?.message || 'Please try again.',
        color: 'red',
      })
      refresh()
    } finally {
      setSaving(false)
    }
  }

  return { policy, saving, onSave, refresh }
}
