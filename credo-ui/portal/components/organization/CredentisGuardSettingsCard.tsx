import { useEffect, useState } from 'react'
import axios from 'axios'
import { notifications } from '@mantine/notifications'
import {
  CredentisGuardSettings,
  useCredentisGuardPolicy,
  type GuardMemberOption,
  type GuardNotify,
  type GuardPolicy,
} from '../../../shared/security/CredentisGuardSettings'
import { getOrgScopedToken } from '@/utils/organizationContext'

const notify: GuardNotify = ({ message, title, color }) => {
  notifications.show({
    position: 'bottom-center',
    message,
    title,
    color: color || 'green',
    autoClose: 5000,
  })
}

/** Organisation Credentis Guard policy on the website. */
export default function CredentisGuardSettingsCard({ orgTenantId, canEdit }: { orgTenantId: string; canEdit: boolean }) {
  const backendUrl = process.env.NEXT_PUBLIC_VC_REPO || 'http://localhost:3000'
  const [members, setMembers] = useState<GuardMemberOption[]>([])
  const authHeaders = () => {
    const token = getOrgScopedToken()
    if (!token) throw new Error('Sign in to the organisation first.')
    return { Authorization: `Bearer ${token}` }
  }
  const { policy, saving, onSave } = useCredentisGuardPolicy(
    orgTenantId,
    async (orgId) => {
      const res = await axios.get(`${backendUrl}/api/organizations/${encodeURIComponent(orgId)}/credentis-guard`, {
        headers: authHeaders(),
      })
      return res.data as GuardPolicy
    },
    async (orgId, next) => {
      const res = await axios.patch(
        `${backendUrl}/api/organizations/${encodeURIComponent(orgId)}/credentis-guard`,
        next,
        { headers: authHeaders() },
      )
      return res.data as GuardPolicy
    },
    notify,
  )

  useEffect(() => {
    if (!orgTenantId || !canEdit) return
    void axios
      .get(`${backendUrl}/api/organizations/${encodeURIComponent(orgTenantId)}/members`, {
        headers: authHeaders(),
      })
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
  }, [orgTenantId, canEdit, backendUrl])

  return (
    <CredentisGuardSettings
      policy={policy}
      canEdit={canEdit}
      saving={saving}
      onSave={onSave}
      notify={notify}
      members={members}
      onStartRecovery={async (userId) => {
        const res = await axios.post(
          `${backendUrl}/api/organizations/${encodeURIComponent(orgTenantId)}/credentis-guard/recovery`,
          { userId },
          { headers: authHeaders() },
        )
        return res.data as { requestId: string; expiresAt: string }
      }}
      onConfirmRecovery={async (requestId) => {
        await axios.post(
          `${backendUrl}/api/organizations/${encodeURIComponent(orgTenantId)}/credentis-guard/recovery/${encodeURIComponent(requestId)}/confirm`,
          {},
          { headers: authHeaders() },
        )
      }}
    />
  )
}
