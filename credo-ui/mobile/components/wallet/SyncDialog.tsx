/**
 * SyncDialog — unused legacy backup modal (no screen mounts it).
 * Do not call /api/ssi/auth/sync — that endpoint does not exist.
 * Lost-phone access is Credentis Guard recovery (PIN → OTP or dual-admin), then Device Guard re-enrol.
 */
import { PRODUCT_NAME } from '@/lib/orgProfile'
import React, { useState } from 'react';
import {
  Modal,
  Stack,
  Text,
  Button,
  Group,
  ThemeIcon,
  rem,
  Box,
  List,
  Loader,
} from '@mantine/core';
import { notifications } from '@mantine/notifications';
import {
  IconCloudDownload,
  IconCheck,
  IconRefresh,
  IconShieldCheck,
} from '@tabler/icons-react';
import api from '@/lib/api';
import { getPreferredToken } from '@/lib/auth';
import { taskProgress } from '../../../shared/state/taskStore';

interface SyncDialogProps {
  opened: boolean;
  onClose: () => void;
  onSyncComplete?: () => void;
}

export const SyncDialog: React.FC<SyncDialogProps> = ({ opened, onClose, onSyncComplete }) => {
  const [status, setStatus] = useState<'prompt' | 'syncing' | 'complete' | 'error'>('prompt');
  const [errorMsg, setErrorMsg] = useState('');

  const handleSync = async () => {
    const taskId = 'wallet-backup-sync';
    setStatus('syncing');
    setErrorMsg('');
    taskProgress.start({
      id: taskId,
      kind: 'ota',
      title: 'Backing up your wallet…',
      phase: 'syncing',
      blocking: false,
    });
    const token = getPreferredToken();
    try {
      await api.post('/api/ssi/auth/sync', {}, {
        headers: token ? { Authorization: `Bearer ${token}` } : undefined,
      });
      setStatus('complete');
      notifications.show({
        title: 'Wallet synced',
        message: 'Your credentials are backed up and recoverable from any device.',
        color: 'green',
        icon: <IconCheck size={18} />,
      });
      setTimeout(() => {
        onSyncComplete?.();
        onClose();
        setStatus('prompt');
      }, 1400);
    } catch (err: any) {
      const msg = err?.response?.data?.message || err?.message || 'Sync failed';
      setErrorMsg(msg);
      setStatus('error');
    } finally {
      taskProgress.end(taskId);
    }
  };

  const handleClose = () => {
    if (status === 'syncing') return;
    setStatus('prompt');
    setErrorMsg('');
    onClose();
  };

  return (
    <Modal
      opened={opened}
      onClose={handleClose}
      withCloseButton={status !== 'syncing'}
      centered
      size="sm"
      radius="xl"
      padding="xl"
      title={null}
    >
      <Stack gap="xl" align="center">
        <ThemeIcon
          size={72}
          radius={100}
          variant="light"
          color={
            status === 'complete'
              ? 'teal'
              : status === 'error'
              ? 'red'
              : 'credentis'
          }
        >
          {status === 'complete' ? (
            <IconCheck style={{ width: rem(36), height: rem(36) }} />
          ) : status === 'syncing' ? (
            <IconRefresh style={{ width: rem(36), height: rem(36), animation: 'spin 1s linear infinite' }} />
          ) : (
            <IconCloudDownload style={{ width: rem(36), height: rem(36) }} />
          )}
        </ThemeIcon>

        <Stack gap="xs" align="center">
          <Text fw={500} size="xl" ta="center">
            {status === 'complete'
              ? 'Wallet backed up'
              : status === 'syncing'
              ? 'Backing up…'
              : status === 'error'
              ? 'Backup failed'
              : 'Backup & recovery'}
          </Text>
          <Text size="sm" c="dimmed" ta="center" maw={320}>
            {status === 'complete'
              ? 'Your credentials are securely stored and can be recovered on any device using your phone number and PIN.'
              : status === 'syncing'
              ? `Saving a backup of your account to ${PRODUCT_NAME}…`
              : status === 'error'
              ? errorMsg
              : `Back up your account to ${PRODUCT_NAME} so your records come back if you change phones.`}
          </Text>
        </Stack>

        {status === 'prompt' && (
          <Box w="100%">
            <List spacing="xs" size="sm" icon={<ThemeIcon size={18} radius="xl" color="credentis" variant="light"><IconShieldCheck size={12} /></ThemeIcon>}>
              <List.Item>Encrypted backup using your account keys</List.Item>
              <List.Item>Recover credentials on any device</List.Item>
              <List.Item>Web wallet (portal) stays in sync</List.Item>
              <List.Item>No credentials shared with third parties</List.Item>
            </List>
          </Box>
        )}

        {status === 'syncing' && (
          <Stack w="100%" gap="xs" align="center" role="status" aria-live="polite">
            <Loader size="sm" />
            <Text size="xs" c="dimmed" ta="center">Keep this screen open…</Text>
          </Stack>
        )}

        <Group w="100%" grow>
          {status === 'prompt' && (
            <>
              <Button variant="subtle" color="gray" onClick={handleClose}>Later</Button>
              <Button
                color="credentis"
                leftSection={<IconCloudDownload size={16} />}
                onClick={handleSync}
              >
                Sync now
              </Button>
            </>
          )}
          {status === 'error' && (
            <>
              <Button variant="subtle" color="gray" onClick={handleClose}>Close</Button>
              <Button color="credentis" onClick={handleSync}>Retry</Button>
            </>
          )}
        </Group>
      </Stack>

      <style>{`@keyframes spin { from { transform: rotate(0deg); } to { transform: rotate(360deg); } }`}</style>
    </Modal>
  );
};

export default SyncDialog;
