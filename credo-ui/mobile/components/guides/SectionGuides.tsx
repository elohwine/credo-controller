import { useCallback, useEffect, useState, type CSSProperties } from 'react'
import { useRouter } from 'next/router'
import { notifications } from '@mantine/notifications'
import { LottiePlayer } from '@/components/feedback/LottiePlayer'
import { supportsDeviceLogin } from '@/lib/deviceTrust'
import { guideClient, TIP_KEYS, useAppGuides } from '@/lib/guides'
import { GettingStartedChecklist, GuideTip, type ChecklistAction } from '../../../shared/Guides'
import { clearGuideHide, GUIDE_PATHS, guidePathFor, loadGettingStarted, phoneSecurityStepsStillOpen, TOUR_KEYS, type ChecklistStep, type GettingStartedStatus, type GuideKey, type TipKey } from '../../../shared/guides'
import { requestHighlight, requestTour, useAvailableTours } from '../../../shared/GuidedTour'
import { GUIDE_HIGHLIGHTS, tourKeysForTip } from '../../../shared/tours'
import { captureOrganizationSwitchContext } from '../../../shared/taskContext'
import { applyOrgContext, clearTaskContext, getActiveOrgId, getPersonalWalletToken } from '@/lib/auth'
import api from '@/lib/api'

/** A one-time tip for a section. Renders nothing until progress is known, so it never flashes. */
export function SectionTip({ tip, when = true, wrap, role }: { tip: TipKey; when?: boolean; wrap?: CSSProperties; role?: string | null }) {
  const guides = useAppGuides()
  const tours = useAvailableTours()
  if (!when || guides.isDone(tip)) return null
  const tourKeys = tourKeysForTip(tip).filter((key) => tours.some((tour) => tour.key === key))
  const content = (
    <GuideTip
      tip={tip}
      role={role}
      onDismiss={() => void guides.mark(tip, 'done')}
      onShowMe={tourKeys.length ? () => requestTour(tourKeys) : undefined}
    />
  )
  return wrap ? <div style={wrap}>{content}</div> : content
}

/** Clears the getting-started checklist, every section tip and every tour so they show again. */
export async function showGuidesAgain(mark: (key: GuideKey, status: 'reset') => Promise<void>) {
  clearGuideHide()
  await Promise.all((['getting_started', 'device_signin', 'next_use', 'org_opened', 'where_jobs', 'invite_team', 'connect_mailbox', ...TIP_KEYS, ...TOUR_KEYS] as GuideKey[]).map((key) => mark(key, 'reset')))
}

/** Getting-started checklist for the personal inbox; the inbox tip takes its place once it is closed. */
export function InboxGettingStarted({
  refreshKey,
  onShowIdentityCard,
}: {
  refreshKey: unknown
  onShowIdentityCard: () => void
}) {
  const router = useRouter()
  const guides = useAppGuides()
  const [status, setStatus] = useState<GettingStartedStatus | null>(null)
  const [deviceLogin, setDeviceLogin] = useState(false)
  const showGuide = guides.ready && guides.guideMode
  const open = showGuide
  const devicePromptDone = guides.isDone('device_signin')

  const refresh = useCallback(() => {
    void loadGettingStarted(guideClient).then((value) => value && setStatus(value))
  }, [])

  useEffect(() => {
    setDeviceLogin(supportsDeviceLogin())
  }, [])

  useEffect(() => {
    if (open || (guides.ready && deviceLogin && !devicePromptDone)) refresh()
  }, [open, refresh, refreshKey, guides.ready, deviceLogin, devicePromptDone])

  useEffect(() => {
    if (!open && !(deviceLogin && !devicePromptDone)) return undefined
    const onVisible = () => { if (document.visibilityState === 'visible') refresh() }
    document.addEventListener('visibilitychange', onVisible)
    return () => document.removeEventListener('visibilitychange', onVisible)
  }, [open, refresh, deviceLogin, devicePromptDone])

  /** Moves this person from their own space into the organisation. True once the organisation is open. */
  const switchInto = async (org: NonNullable<GettingStartedStatus['setupToFinish']>): Promise<boolean> => {
    if (getActiveOrgId() === org.orgTenantId) return true
    const personalToken = getPersonalWalletToken()
    if (!personalToken) return false
    try {
      const assertContextUnchanged = captureOrganizationSwitchContext(localStorage)
      const response = await api.post(`/api/organizations/${encodeURIComponent(org.orgTenantId)}/switch`, {}, {
        headers: { Authorization: 'Bearer ' + personalToken },
      })
      assertContextUnchanged()
      if (typeof response.data?.token !== 'string' || !response.data.token) return false
      clearTaskContext()
      applyOrgContext({
        orgId: org.orgTenantId, orgName: org.orgName, orgToken: response.data.token,
        orgRole: response.data.orgRole, sector: response.data.sector, workflowTypes: response.data.workflowTypes,
      })
      return true
    } catch {
      return false
    }
  }

  const openOrgSetup = async (org: GettingStartedStatus['setupToFinish']) => {
    // Setup asks the person to pick the organisation when the switch did not happen.
    if (org) await switchInto(org)
    await router.push('/settings/org/')
  }

  /** Last step of getting started: leave the personal space for the organisation they were added to. */
  const openOrg = async (org: GettingStartedStatus['orgToOpen']) => {
    if (!org) return
    if (!(await switchInto(org))) {
      notifications.show({ position: 'bottom-center', message: `Could not open ${org.orgName}. Try again.`, autoClose: 4000 })
      return
    }
    await guides.mark('org_opened', 'done')
    await router.push('/')
  }

  const securityActions: Pick<Record<ChecklistStep, () => void>, 'deviceSignIn' | 'moneyConfirm'> = {
    deviceSignIn: () => void router.push('/settings/security/?turnOn=signin'),
    moneyConfirm: () => void router.push('/settings/security/?turnOn=money'),
  }

  if (!guides.ready) return null
  if (!open) {
    const securitySteps = status ? phoneSecurityStepsStillOpen(status, { deviceLogin, devicePromptDone }) : []
    if (status && securitySteps.length) {
      return (
        <GettingStartedChecklist
          status={{
            ...status,
            moneyConfirm: Boolean(status.moneyConfirm),
            records: true, identityCard: true, organisation: true, cardSaving: true, orgSetup: true, staffCard: true, nextUse: true, openOrg: true,
            practiceJob: true, whereJobs: true, youAreIn: true, inviteTeam: true, connectMailbox: true,
          }}
          steps={securitySteps.map((step) => ({ step, onAction: securityActions[step as keyof typeof securityActions] }))}
          onDismiss={() => void guides.mark('device_signin', 'dismissed')}
        />
      )
    }
    return guides.isDone('tip_inbox') ? null : <GuideTip tip="tip_inbox" onDismiss={() => void guides.mark('tip_inbox', 'done')} />
  }
  if (!status) return null

  const inOrg = Boolean(getActiveOrgId())
  const plan = guidePathFor(status, {
    records: guides.isDone('records_seen'),
    withDevice: deviceLogin,
    nextUse: guides.isDone('next_use'),
    orgOpened: guides.isDone('org_opened'),
    whereJobs: guides.isDone('where_jobs'),
    inviteTeam: guides.isDone('invite_team'),
    connectMailbox: guides.isDone('connect_mailbox'),
  }, { inOrg })
  const startPractice = async () => {
    const orgTenantId = status.workplace?.orgTenantId
    if (!orgTenantId || !guideClient.post) return
    const pointAtJob = () => requestHighlight([GUIDE_HIGHLIGHTS.practice, GUIDE_HIGHLIGHTS.inbox])
    if (status.practice && !status.practice.done) {
      await router.push('/inbox')
      pointAtJob()
      return
    }
    try {
      await guideClient.post('/api/wallet/credentials/practice-job', { orgTenantId })
      notifications.show({ position: 'bottom-center', message: 'Your practice job is in Inbox.', autoClose: 4000 })
      await router.push('/inbox')
      pointAtJob()
    } catch {
      notifications.show({ position: 'bottom-center', color: 'red', message: 'The practice job could not be started. Try again.', autoClose: 4000 })
    }
  }
  const choose = async (step: ChecklistStep, choiceId: string) => {
    if (step === 'cardSaving') {
      await guideClient.put(GUIDE_PATHS.holderSettings, { autoSaveCards: choiceId === 'on' })
      notifications.show({
        position: 'bottom-center',
        message: choiceId === 'on' ? 'Receipts, staff cards and records will be saved for you' : 'You will accept each card yourself',
        autoClose: 4000,
      })
      refresh()
      return
    }
    if (choiceId === 'keep') {
      await guides.mark('next_use', 'done')
      return
    }
    if (choiceId === 'start') void router.push('/settings/org/?create=1')
    if (choiceId === 'find') void router.push('/organizations/?tab=discover')
  }
  const actions: Record<ChecklistStep, () => void> = {
    identityCard: onShowIdentityCard,
    records: () => void router.push('/proofs/'),
    ...securityActions,
    organisation: () => void router.push('/settings/org/?create=1'),
    staffCard: () => void router.push(status.staffCardWaiting ? `/inbox?item=${encodeURIComponent(status.staffCardWaiting.offerId)}` : '/inbox'),
    orgSetup: () => void openOrgSetup(status.setupToFinish),
    openOrg: () => void openOrg(status.orgToOpen),
    cardSaving: () => void router.push('/settings/cards/'),
    nextUse: () => void router.push('/organizations/?tab=discover'),
    practiceJob: () => void startPractice(),
    whereJobs: () => {
      void guides.mark('where_jobs', 'done')
      requestHighlight([GUIDE_HIGHLIGHTS.inbox])
    },
    youAreIn: () => {
      const point = () => requestHighlight([GUIDE_HIGHLIGHTS.account])
      if (inOrg) {
        void guides.mark('org_opened', 'done')
        point()
      } else if (status.workplace) {
        void switchInto(status.workplace).then((opened) => {
          if (!opened) return
          void guides.mark('org_opened', 'done')
          point()
        })
      }
    },
    inviteTeam: () => {
      void guides.mark('invite_team', 'done')
      void router.push('/people').then(() => requestHighlight([GUIDE_HIGHLIGHTS.team]))
    },
    connectMailbox: () => {
      void guides.mark('connect_mailbox', 'done')
      void router.push('/integrations').then(() => requestHighlight([GUIDE_HIGHLIGHTS.mailbox]))
    },
  }
  const steps: ChecklistAction[] = plan.steps.map((step) => ({
    step,
    onAction: actions[step],
    onChoice: step === 'cardSaving' || step === 'nextUse' ? (choiceId) => void choose(step, choiceId) : undefined,
  }))
  return (
    <GettingStartedChecklist
      status={plan.status}
      steps={steps}
      copy={plan.copy}
      celebration={<LottiePlayer kind="workflow_complete" size={72} loop={false} />}
      persist
      onDismiss={() => undefined}
      onTurnOff={() => void guides.setGuideMode(false)}
    />
  )
}
