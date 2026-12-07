import React, { useContext, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/router';
import axios from 'axios';
import { Alert, Box, Button, Center, Checkbox, Loader, Paper, PasswordInput, Stack, Text, TextInput, Title } from '@mantine/core';
import { IconAlertCircle, IconUserCheck } from '@tabler/icons-react';
import { EnvContext } from '@/pages/_app';
import { applyPersonalLogin } from '@/lib/personalSession';
import { roleLabel } from '../../../shared/orgPeople';
import { PhoneField } from '../../../shared/PhoneField';
import { countryForDigits } from '../../../shared/phoneCountries';
import { SecretField, secretProblem } from '../../../shared/security/SecretField';
import { BrandMark } from '../../../shared/BrandMark';

interface InviteSummary {
  orgName: string;
  role: string;
  proposedName?: string;
  phoneHint?: string;
  /** Invited by email only: they give the number they will sign in with. */
  needsPhone?: boolean;
  /** Invited by email only: the email signs them in, so the phone can wait. */
  phoneOptional?: boolean;
  /** They already chose a PIN or password. The link confirms they are on the team. */
  alreadySignedIn?: boolean;
  /** Country code of the invited number (or of whoever invited them): the phone field opens there. */
  phoneCountryDigits?: string;
}

/** A missing invite is the only dead link. A slow reply can be opened again. */
function inviteLoadError(err: any): string {
  if (err?.response?.status === 404) return err.response.data?.message || 'This invite link has expired or was replaced by a newer one.';
  return err?.response?.data?.message || 'The invitation could not be loaded. Wait a moment and open the link again.';
}

/**
 * Opened from the invite link an organisation emailed or texted. Same steps as the phone app's
 * join page: confirm the name and invited number, choose a PIN only this person knows.
 */
export default function JoinPage() {
  const router = useRouter();
  const env = useContext(EnvContext);
  // The invite itself is read on this site. The staff card is saved on the API after they join.
  const backend = env.NEXT_PUBLIC_VC_REPO || process.env.NEXT_PUBLIC_VC_REPO || '';
  const code = typeof router.query.code === 'string' ? router.query.code : '';
  const [invite, setInvite] = useState<InviteSummary | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [pin, setPin] = useState('');
  const [confirmPin, setConfirmPin] = useState('');
  const [whatsappAlerts, setWhatsappAlerts] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const submitting = useRef(false);

  useEffect(() => {
    if (!router.isReady) return;
    if (!code) {
      setLoadError('This invite link is incomplete. Ask the person who invited you to send it again.');
      return;
    }
    let current = true;
    axios
      .get(`/api/invite/${encodeURIComponent(code)}`)
      .then((res) => {
        if (!current) return;
        setLoadError(null);
        setInvite(res.data);
        setName(res.data?.proposedName || '');
      })
      .catch((err) => {
        if (current) setLoadError(inviteLoadError(err));
      });
    return () => {
      current = false;
    };
  }, [router.isReady, code]);

  const pinError = pin ? (secretProblem(pin) ?? null) : null;
  const confirmError = confirmPin && confirmPin !== pin ? 'They do not match' : null;
  const phoneDigits = phone.replace(/\D/g, '');
  const phoneOk = invite?.phoneOptional ? phoneDigits.length === 0 || phoneDigits.length >= 9 : phoneDigits.length >= 9;
  const ready = name.trim().length >= 2 && phoneOk && !pinError && !confirmError && Boolean(pin) && Boolean(confirmPin);

  const accept = async () => {
    if (!ready || submitting.current) return;
    submitting.current = true;
    setSaving(true);
    setError(null);
    try {
      const res = await axios.post('/api/invite/accept', {
        code,
        name: name.trim(),
        phone: phoneDigits ? phone.trim() : undefined,
        pin,
        whatsappAlerts,
      });
      // The number the server kept: the invited one, even when the field was left on another country.
      const signInPhone = res.data.phone || phone.trim();
      applyPersonalLogin(
        { token: res.data.token, tenantId: res.data.tenantId, claims: { displayName: res.data.name || name.trim(), phone: signInPhone } },
        signInPhone,
      );
      // Joining is the yes: save the staff card now. If it fails it stays in Inbox and the guide points there.
      if (res.data.staffCardOfferUri) {
        await axios
          .post(
            `${backend}/api/wallet/credentials/accept-offer`,
            { offerUri: res.data.staffCardOfferUri },
            { headers: { Authorization: `Bearer ${res.data.token}` }, timeout: 20000 },
          )
          .catch(() => undefined);
      }
      router.replace('/');
    } catch (err: any) {
      setError(err.response?.data?.message ?? err.message ?? 'Could not accept the invite');
    } finally {
      submitting.current = false;
      setSaving(false);
    }
  };

  return (
    <Box p="md" style={{ minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
      <Paper withBorder radius="md" p="lg" w="100%" maw={420}>
        {!invite && !loadError ? (
          <Center py="xl"><Loader size="sm" /></Center>
        ) : loadError || !invite ? (
          <Stack gap="sm">
            <Alert color="red" icon={<IconAlertCircle size={16} />}>{loadError}</Alert>
            <Button variant="light" onClick={() => router.replace('/auth/login')}>Go to sign in</Button>
          </Stack>
        ) : invite.alreadySignedIn ? (
          <Stack gap="sm">
            <BrandMark size={36} />
            <IconUserCheck size={28} />
            <Title order={4}>You're on the team</Title>
            <Text size="sm">
              You're already on the team at {invite.orgName}, as {roleLabel(invite.role)}. Sign in with your phone or email and your PIN or password.
            </Text>
            <Button onClick={() => router.replace('/auth/login')}>Sign in</Button>
          </Stack>
        ) : (
          <Stack gap="sm">
            <BrandMark size={36} />
            <Stack gap={2}>
              <IconUserCheck size={28} />
              <Title order={4}>Join {invite.orgName}</Title>
              <Text size="sm" c="dimmed">
                You were added as {roleLabel(invite.role)}. Confirm your name and choose your own PIN or password. Only you will know it.
                Joining saves your staff card from {invite.orgName}; it lets you sign off the jobs you handle.
              </Text>
            </Stack>
            <TextInput label="Your name" description="This is how your team sees you." value={name} onChange={(e) => setName(e.target.value)} required />
            <PhoneField
              surface="portal"
              label="Your phone number"
              description={invite.phoneOptional ? 'Optional. You were invited by email, so your email signs you in. Add a number to sign in with it too.' : invite.needsPhone ? 'You sign in with this number from now on.' : invite.phoneHint ? `The number you were invited with (ends ${invite.phoneHint.replace(/\D/g, '')})` : 'The number you were invited with'}
              value={phone}
              onChange={setPhone}
              defaultCountry={countryForDigits(invite.phoneCountryDigits)}
              required={!invite.phoneOptional}
            />
            <SecretField
              choosing
              required
              label="Choose a PIN or password"
              description="4 to 6 digits, or 8 or more characters with letters and a digit. It works with your phone and your email."
              value={pin}
              error={pinError}
              onChange={(value) => {
                setPin(value);
                setConfirmPin('');
              }}
            />
            <PasswordInput
              label="The same again"
              inputMode={/^\d*$/.test(pin) ? 'numeric' : 'text'}
              maxLength={64}
              value={confirmPin}
              onChange={(e) => setConfirmPin(e.target.value)}
              error={confirmError}
              required
            />
            <Checkbox
              label={`Send me WhatsApp alerts from ${invite.orgName}`}
              description="New jobs, approvals and payments. Turn them off any time in Settings."
              checked={whatsappAlerts}
              onChange={(e) => setWhatsappAlerts(e.currentTarget.checked)}
            />
            {error && <Alert color="red" icon={<IconAlertCircle size={16} />}>{error}</Alert>}
            <Button onClick={() => void accept()} loading={saving} disabled={!ready}>Join and sign in</Button>
          </Stack>
        )}
      </Paper>
    </Box>
  );
}
