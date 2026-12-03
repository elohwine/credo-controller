import { useCallback, useEffect, useState, type CSSProperties, type JSX } from 'react'
import { useRouter } from 'next/router'
import { notifications } from '@mantine/notifications'
import { LottiePlayer } from '@/components/feedback/LottiePlayer'
import { TIP_KEYS, useAppGuides } from '@/lib/guides'
import { GettingStartedChecklist, GuideTip, type ChecklistAction } from '../../../shared/Guides'
import { clearGuideHide, GUIDE_PATHS, guidePathFor, INBOX_CHANGED_EVENT, loadGettingStarted, TOUR_KEYS, type ChecklistStep, type GettingStartedStatus, type GuideKey, type TipKey } from '../../../shared/guides'
import { requestHighlight, requestTour, useAvailableTours } from '../../../shared/GuidedTour'
import { GUIDE_HIGHLIGHTS, tourKeysForTip } from '../../../shared/tours'
import { getPersonalToken, readActiveOrganization, switchOrganizationContext } from '@/utils/organizationContext'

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
export function InboxGettingStarted({ wrap }: { wrap?: CSSProperties }) {
  const router = useRouter()
  const guides = useAppGuides()
  const { client } = guides
  const [status, setStatus] = useState<GettingStartedStatus | null>(null)
  const showGuide = guides.ready && guides.guideMode
  const open = showGuide

  const refresh = useCallback(() => {
    void loadGettingStarted(client).then((value) => value && setStatus(value))
  }, [client])

  useEffect(() => {
    if (!open) return undefined
    refresh()
    const onVisible = () => { if (document.visibilityState === 'visible') refresh() }
    document.addEventListener('visibilitychange', onVisible)
    window.addEventListener('focus', refresh)
    window.addEventListener(INBOX_CHANGED_EVENT, refresh)
    return () => {
      document.removeEventListener('visibilitychange', onVisible)
      window.removeEventListener('focus', refresh)
      window.removeEventListener(INBOX_CHANGED_EVENT, refresh)
    }
  }, [open, refresh])

  const showIdentityCard = async () => {
    try {
      const data = await client.get<any>('/api/wallet/credentials/pending-offers')
      const offers: any[] = Array.isArray(data?.offers) ? data.offers : Array.isArray(data) ? data : []
      const card = offers.find((offer) => offer?.sourceType === 'platform_identity')
      await router.push(card ? `/inbox?item=${encodeURIComponent(card.id || card.offerId)}` : '/inbox')
    } catch {
      await router.push('/inbox')
    }
  }

  /** Moves this person from their own space into the organisation. True once the organisation is open. */
  const switchInto = async (org: NonNullable<GettingStartedStatus['setupToFinish']>): Promise<boolean> => {
    if (readActiveOrganization()?.orgTenantId === org.orgTenantId) return true
    const personalToken = getPersonalToken()
    if (!personalToken) return false
    try {
      await switchOrganizationContext({
        backendUrl: process.env.NEXT_PUBLIC_VC_REPO || 'http://localhost:3000',
        orgTenantId: org.orgTenantId,
        orgName: org.orgName,
        personalToken,
      })
      return true
    } catch {
      return false
    }
  }

  const openOrgSetup = async () => {
    // Setup asks the person to pick the organisation when the switch did not happen.
    if (status?.setupToFinish) await switchInto(status.setupToFinish)
    await router.push('/organization/setup')
  }

  /** Last step of getting started: leave the personal space for the organisation they were added to. */
  const openOrg = async () => {
    const org = status?.orgToOpen
    if (!org) return
    if (!(await switchInto(org))) {
      notifications.show({ position: 'bottom-center', message: `Could not open ${org.orgName}. Try again.`, autoClose: 4000 })
      return
    }
    await guides.mark('org_opened', 'done')
    await router.push('/')
  }

  if (!guides.ready) return null
  let content: JSX.Element | null = null
  if (!open) {
    content = guides.isDone('tip_inbox') ? null : <GuideTip tip="tip_inbox" onDismiss={() => void guides.mark('tip_inbox', 'done')} />
  } else if (status) {
    const inOrg = typeof window !== 'undefined' && window.localStorage.getItem('credoContextMode') === 'org'
    const plan = guidePathFor(status, {
      records: guides.isDone('records_seen'),
      withDevice: false,
      nextUse: guides.isDone('next_use'),
      orgOpened: guides.isDone('org_opened'),
      whereJobs: guides.isDone('where_jobs'),
      inviteTeam: guides.isDone('invite_team'),
      connectMailbox: guides.isDone('connect_mailbox'),
    }, { inOrg })
    const startPractice = async () => {
      const orgTenantId = status.workplace?.orgTenantId
      if (!orgTenantId || !client.post) return
      const pointAtJob = () => requestHighlight([GUIDE_HIGHLIGHTS.practice, GUIDE_HIGHLIGHTS.inbox])
      if (status.practice && !status.practice.done) {
        await router.push('/inbox')
        pointAtJob()
        return
      }
      try {
        await client.post('/api/wallet/credentials/practice-job', { orgTenantId })
        notifications.show({ position: 'bottom-center', message: 'Your practice job is in Inbox.', autoClose: 4000 })
        await router.push('/inbox')
        pointAtJob()
      } catch {
        notifications.show({ position: 'bottom-center', color: 'red', message: 'The practice job could not be started. Try again.', autoClose: 4000 })
      }
    }
    const choose = async (step: ChecklistStep, choiceId: string) => {
      if (step === 'cardSaving') {
        await client.put(GUIDE_PATHS.holderSettings, { autoSaveCards: choiceId === 'on' })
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
      if (choiceId === 'start') void router.push('/organization/setup')
      if (choiceId === 'find') void router.push('/discover')
    }
    const actions: Record<ChecklistStep, () => void> = {
      identityCard: () => void showIdentityCard(),
      records: () => void router.push('/wallet'),
      deviceSignIn: () => undefined,
      moneyConfirm: () => undefined,
      organisation: () => void router.push('/organization/setup'),
      staffCard: () => void router.push(status.staffCardWaiting ? `/inbox?item=${encodeURIComponent(status.staffCardWaiting.offerId)}` : '/inbox'),
      orgSetup: () => void openOrgSetup(),
      openOrg: () => void openOrg(),
      cardSaving: () => void router.push('/settings/cards'),
      nextUse: () => void router.push('/discover'),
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
        void router.push('/hr?tab=team').then(() => requestHighlight([GUIDE_HIGHLIGHTS.team]))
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
    content = (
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
  if (!content) return null
  return wrap ? <div style={wrap}>{content}</div> : content
}
