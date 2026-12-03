import { Alert, Button, Group, Modal, Paper, Stack, Text } from '@mantine/core'
import { IconShieldCheck } from '@tabler/icons-react'

import {
  ORG_SWITCH_COPY,
  ORG_SWITCH_RETURN_LINE,
  ORG_SWITCH_TITLE,
  type OrgSwitchDetail,
  type OrgSwitchPurpose,
} from './orgSwitchCopy'

/**
 * The yes/no a person gives before the app opens an organisation for one task. One dialog for the
 * phone inbox and the website inbox: what it is, the step they are on, who they act for, and that
 * they come back to their personal inbox afterwards.
 */
export function OrgSwitchDialog({
  opened,
  purpose,
  orgName,
  detail,
  loading,
  onCancel,
  onContinue,
}: {
  opened: boolean
  purpose?: OrgSwitchPurpose
  orgName?: string
  detail?: OrgSwitchDetail
  loading?: boolean
  onCancel: () => void
  onContinue: () => void
}) {
  const copy = ORG_SWITCH_COPY[purpose || 'request']
  return (
    <Modal opened={opened} onClose={() => { if (!loading) onCancel() }} title={ORG_SWITCH_TITLE} centered>
      <Stack gap="sm">
        <Alert color="blue" variant="light" icon={<IconShieldCheck size={16} />}>
          {copy.banner}
        </Alert>
        {detail && (detail.title || detail.step) && (
          <Paper withBorder radius="md" p="sm">
            <Stack gap={4}>
              {detail.title && <Text fw={700} size="sm">{detail.title}</Text>}
              {detail.step && <Text size="sm">Your step: {detail.step}</Text>}
              {detail.explanation && <Text size="xs" c="dimmed">{detail.explanation}</Text>}
            </Stack>
          </Paper>
        )}
        <Text size="sm" c="dimmed">
          Continue as <Text span fw={700}>{orgName}</Text> to {copy.action}. {ORG_SWITCH_RETURN_LINE}
        </Text>
        <Group grow mt="sm">
          <Button variant="default" mih={48} radius="xl" onClick={onCancel} disabled={loading}>
            Cancel
          </Button>
          <Button color="indigo" mih={48} radius="xl" onClick={onContinue} loading={loading}>
            Continue
          </Button>
        </Group>
      </Stack>
    </Modal>
  )
}
