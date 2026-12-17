import { useEffect, useState } from 'react'
import { notifications } from '@mantine/notifications'
import api from '@/lib/api'
import { getOrgToken } from '@/lib/auth'
import {
  CredentisGuardSettings,
  useCredentisGuardPolicy,
  type GuardMemberOption,
  type GuardNotify,
  type GuardPolicy,
} from '../../../shared/security/CredentisGuardSettings'

const notify: GuardNotify = ({ message, title, color }) => {
  notifications.show({
    position: 'bottom-center',
    message,
    title,
    color: color || 'green',
    autoClose: 5000,
  })
}

/** Organisation Credentis Guard policy on the phone. */
export default function CredentisGuardSettingsCard({
  orgTenantId,
  canEdit,
}: {
  orgTenantId: string | null
  canEdit: boolean
}) {
  const [members, setMembers] = useState<GuardMemberOption[]>([])
  const headers = () => {
    const token = getOrgToken()
    return token ? { Authorization: `Bearer ${token}` } : undefined
  }
  const { policy, saving, onSave } = useCredentisGuardPolicy(
    orgTenantId,
    async (orgId) => {
      const res = await api.get(`/api/organizations/${encodeURIComponent(orgId)}/credentis-guard`, { headers: headers() })
      return res.data as GuardPolicy
    },
    async (orgId, next) => {
      const res = await api.patch(`/api/organizations/${encodeURIComponent(orgId)}/credentis-guard`, next, {
        headers: headers(),
      })
      return res.data as GuardPolicy
    },
    notify,
  )

  useEffect(() => {
    if (!orgTenantId || !canEdit) return
    void api
      .get(`/api/organizations/${encodeURIComponent(orgTenantId)}/members`, { headers: headers() })
      .then((res) => {
        const rows = Array.isArray(res.data) ? res.data : []
        setMembers(
          rows
            .filter((row: { status?: string; userId?: string }) => row.status === 'active' && row.userId)
            .map((row: { userId: string; displayName?: string; role?: string }) => ({
              userId: row.userId,
              label: row.displayName?.trim() || row.role || row.userId,
            })),
        )
      })
      .catch(() => setMembers([]))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [orgTenantId, canEdit])

  return (
    <CredentisGuardSettings
      policy={policy}
      canEdit={canEdit}
      saving={saving}
      onSave={onSave}
      notify={notify}
      members={members}
      onStartRecovery={
        orgTenantId
          ? async (userId) => {
              const res = await api.post(
                `/api/organizations/${encodeURIComponent(orgTenantId)}/credentis-guard/recovery`,
                { userId },
                { headers: headers() },
              )
              return res.data as { requestId: string; expiresAt: string }
            }
          : undefined
      }
      onConfirmRecovery={
        orgTenantId
          ? async (requestId) => {
              await api.post(
                `/api/organizations/${encodeURIComponent(orgTenantId)}/credentis-guard/recovery/${encodeURIComponent(requestId)}/confirm`,
                {},
                { headers: headers() },
              )
            }
          : undefined
      }
    />
  )
}
