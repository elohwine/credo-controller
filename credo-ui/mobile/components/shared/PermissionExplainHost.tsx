import React, { useEffect, useRef, useState } from 'react';
import { Button, Stack, Text } from '@mantine/core';
import BottomSheet from './BottomSheet';
import { PERMISSION_COPY, onPermissionSheet, type PermissionSheetRequest } from '../../lib/nativePermissions';

/**
 * One sheet for every permission request in the phone app. It explains why first ("Allow" leads to
 * the phone's own dialog) or, after a permanent refusal, says where to switch the permission on.
 */
export default function PermissionExplainHost() {
  const [request, setRequest] = useState<PermissionSheetRequest | null>(null);
  const current = useRef<PermissionSheetRequest | null>(null);

  useEffect(() => onPermissionSheet((next) => {
    // A newer request replaces an open one; the older request is answered "not now".
    current.current?.resolve(false);
    current.current = next;
    setRequest(next);
  }), []);

  const close = (agreed: boolean) => {
    current.current?.resolve(agreed);
    current.current = null;
    setRequest(null);
  };

  const copy = request ? PERMISSION_COPY[request.kind] : null;
  const settingsMode = request?.mode === 'settings';

  return (
    <BottomSheet opened={Boolean(request)} onClose={() => close(false)} title={copy?.title} zIndex={2600}>
      {copy && (
        <Stack gap="md" pb="md">
          <Text size="sm">{settingsMode
            ? `${copy.settings} is off for LDK iFacilities. Open Android Settings → Apps → LDK iFacilities → Permissions, turn ${copy.settings} on, then come back.`
            : copy.why}</Text>
          {settingsMode ? (
            <Button radius="xl" mih={48} onClick={() => close(false)}>OK</Button>
          ) : (
            <>
              <Button radius="xl" mih={48} onClick={() => close(true)}>Allow</Button>
              <Button radius="xl" mih={48} variant="subtle" onClick={() => close(false)}>Not now</Button>
            </>
          )}
        </Stack>
      )}
    </BottomSheet>
  );
}
