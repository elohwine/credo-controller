import React from 'react';
import { Box, Checkbox, Group, Paper, Stack, Text } from '@mantine/core';
import { formatCredentialType, parseCredentialSummary, resolveCredentialId, splitShareClaims } from '@/lib/stepProofShare';

/** The cards that answer a step, each with what is shared and what stays private. The wallet review and the step dialog show the same list. */
export default function StepShareCards({ matches, selectedIds, onChange, disabled }: {
    matches: any[];
    selectedIds: string[];
    onChange: (ids: string[]) => void;
    disabled?: boolean;
}) {
    return (
        <Stack gap="sm">
            {matches.map((match, index) => {
                const cred = parseCredentialSummary(match);
                const credentialId = resolveCredentialId(match);
                const { shared, withheld, basisLine, wholeCard } = splitShareClaims(match);
                const checked = !!credentialId && selectedIds.includes(credentialId);
                return (
                    <Paper key={credentialId || index} p="md" radius="md" withBorder>
                        <Group gap="sm" wrap="nowrap" align="flex-start">
                            <Checkbox
                                mt={2}
                                checked={checked}
                                disabled={disabled || !credentialId}
                                onChange={(event) => {
                                    if (!credentialId) return;
                                    onChange(event.currentTarget.checked
                                        ? Array.from(new Set([...selectedIds, credentialId]))
                                        : selectedIds.filter((id) => id !== credentialId));
                                }}
                                aria-label={`Share ${formatCredentialType(String(cred.type || 'Credential'))}`}
                            />
                            <Box style={{ flex: 1 }}>
                                <Text fw={600}>{formatCredentialType(String(cred.type || 'Credential'))}</Text>
                                <Text size="xs" c="dimmed">Issuer: {cred.issuer}</Text>
                                {basisLine ? <Text size="xs" mt={6}>{basisLine}</Text> : null}
                                {wholeCard && shared.length > 0 ? <Text size="xs" c="dimmed" mt={6}>Whole card is shared</Text> : null}
                                <Text size="xs" fw={700} mt={8}>Shared</Text>
                                <Stack gap={2} mt={2}>
                                    {shared.length > 0 ? shared.map((claim) => (
                                        <Text key={`${credentialId || index}-shared-${claim.label}`} size="xs">{claim.label}: {claim.value}</Text>
                                    )) : (
                                        <Text size="xs" c="dimmed">No details from this record are needed for this step.</Text>
                                    )}
                                </Stack>
                                {withheld.length > 0 ? (
                                    <>
                                        <Text size="xs" fw={700} c="dimmed" mt={8}>Not shared</Text>
                                        <Stack gap={2} mt={2}>
                                            {withheld.map((claim) => (
                                                <Text key={`${credentialId || index}-held-${claim.label}`} size="xs" c="dimmed">{claim.label}: {claim.value}</Text>
                                            ))}
                                        </Stack>
                                    </>
                                ) : shared.length > 0 && wholeCard && !basisLine ? (
                                    <Text size="xs" c="dimmed" mt={6}>This card cannot share part of itself, so every detail above is sent.</Text>
                                ) : null}
                            </Box>
                        </Group>
                    </Paper>
                );
            })}
        </Stack>
    );
}
