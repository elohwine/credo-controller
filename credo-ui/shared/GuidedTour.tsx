import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { Button, Drawer, Group, Modal, Stack, Text, Title, Tour } from '@mantine/core'
import { prefersReducedMotion } from './cardMotion'
import styles from './GuidedTour.module.css'
import { guidesAreShowing, type GuideKey, type GuideStatus, type TourKey } from './guides'
import { firstTourFor, onTourPage, tourByKey, tourTarget, toursFor, tourSteps, type TourContext, type TourDef, type TourStep, type TourSurface } from './tours'

/**
 * Runs the guided tours from `tours.ts` on Mantine's Tour. A tour never starts by itself: it is
 * offered once, or started from a tip's "Show me" or from Help. Finishing or skipping is saved
 * with the person's other guides.
 */

const START_EVENT = 'credentis:start-tour'
/** Sent with the target id of the step on screen, and null when the tour closes. */
export const TOUR_STEP_EVENT = 'credentis:tour-step'
const PENDING_KEY = 'credentisTourPending'
const HIGHLIGHT_KEY = 'credentisHighlight'
const DISMISS_HIGHLIGHT_EVENT = 'credentis:dismiss-highlight'
const LAST_PAGE_KEY = 'credentisLastContentPage'
const WAIT_FOR_PAGE_MS = 5000
/** On the phone these sit in the bottom bar, so the words go above them, clear of the bar and the safe area. */
const PHONE_BAR_TARGETS = new Set(['menu', 'inbox', 'scan', 'jobs'])

export function requestTour(candidates: TourKey[]) {
  if (typeof window === 'undefined') return
  window.dispatchEvent(new CustomEvent(START_EVENT, { detail: candidates }))
}

export interface HighlightStep {
  /** `data-tour` id of the control to ring. */
  target: string
  title: string
  body: string
}

/** Points at real controls with the same glowing ring as a tour. It is not saved as a finished tour. */
export function requestHighlight(steps: HighlightStep[]) {
  if (typeof window === 'undefined' || !steps.length) return
  try {
    sessionStorage.setItem(HIGHLIGHT_KEY, JSON.stringify(steps))
  } catch {
    /* the event still starts it on this page */
  }
  window.dispatchEvent(new CustomEvent('credentis:highlight', { detail: steps }))
  window.dispatchEvent(new Event('credentis:tour-pending'))
}

/** Closes any active guide highlight ring and clears a queued one (e.g. when a detail sheet opens). */
export function dismissHighlight(): void {
  if (typeof window === 'undefined') return
  try {
    sessionStorage.removeItem(HIGHLIGHT_KEY)
  } catch {
    /* ignore storage restrictions */
  }
  window.dispatchEvent(new Event(DISMISS_HIGHLIGHT_EVENT))
}

const GLOW_SEEN_KEY = 'credentisGlowSeen'
const ALERT_GLOW_AT_KEY = 'credentisAlertGlowAt'

/**
 * True when a new-job message on the inbox was pointed at a moment ago. The job that message opens
 * does not need a second hint on top of it.
 */
export function pointedAtJobJustNow(withinMs = 90_000): boolean {
  if (typeof window === 'undefined') return false
  try {
    return Date.now() - Number(sessionStorage.getItem(ALERT_GLOW_AT_KEY) || 0) < withinMs
  } catch {
    return false
  }
}

/**
 * The same ring, once for this sign-in. A new job, a section or a job the person has not opened
 * yet. It does nothing once guides are off, and it waits to count until guides are showing.
 */
export function glowOnce(key: string, steps: HighlightStep[]): void {
  if (typeof window === 'undefined' || !key || !steps.length || !guidesAreShowing()) return
  try {
    const seen = JSON.parse(sessionStorage.getItem(GLOW_SEEN_KEY) || '[]') as string[]
    if (seen.includes(key)) return
    sessionStorage.setItem(GLOW_SEEN_KEY, JSON.stringify([...seen, key].slice(-40)))
    if (key.startsWith('job-alert:')) sessionStorage.setItem(ALERT_GLOW_AT_KEY, String(Date.now()))
  } catch {
    return
  }
  requestHighlight(steps)
}

let available: TourDef[] = []
const listeners = new Set<() => void>()
function publish(next: TourDef[]) {
  if (next.map((tour) => tour.key).join() === available.map((tour) => tour.key).join()) return
  available = next
  listeners.forEach((listener) => listener())
}

/** Tours the person can take in the app as it is now (for Help). */
export function useAvailableTours(): TourDef[] {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    () => available,
    () => [],
  )
}

/** The first copy of a control that is actually on screen. A folded menu item is skipped for the one on the page. */
function shownElement(selector: string): HTMLElement | null {
  for (const element of document.querySelectorAll<HTMLElement>(selector)) {
    const box = element.getBoundingClientRect()
    if (box.width < 8 || box.height < 8) continue
    const style = getComputedStyle(element)
    if (style.visibility === 'hidden' || style.display === 'none') continue
    if (box.right > 8 && box.left < window.innerWidth - 8) return element
  }
  return null
}

/** On screen enough to point at. Below the fold counts: the tour scrolls there. A menu slid off the side does not. */
function visible(selector: string): boolean {
  return Boolean(shownElement(selector))
}

function targetId(selector: string): string {
  return selector.match(/data-tour="([^"]+)"/)?.[1] || ''
}

function blockingOverlayOpen(): boolean {
  return Boolean(document.querySelector('.mantine-Modal-content, .mantine-Drawer-content, [aria-labelledby="welcome-title"]'))
}

interface GuidesLike {
  ready: boolean
  isDone: (key: GuideKey) => boolean
  mark: (key: GuideKey, status: GuideStatus | 'reset') => Promise<void>
}

export function TourHost({
  context,
  path,
  navigate,
  guides,
  notify,
  offer = true,
}: {
  context: TourContext
  /** Current path with its query. */
  path: string
  navigate: (path: string) => void
  guides: GuidesLike
  notify: (message: string) => void
  /** Offer the first tour when it was never taken. */
  offer?: boolean
}) {
  const { surface } = context
  const [running, setRunning] = useState<{ key: TourKey | null; steps: TourStep[]; highlight?: boolean } | null>(null)
  const [step, setStep] = useState(0)
  const stepRef = useRef(0)
  stepRef.current = step
  const [offerOpen, setOfferOpen] = useState(false)
  const contextRef = useRef(context)
  contextRef.current = context

  const tours = toursFor(context)
  useEffect(() => {
    publish(tours)
  })
  useEffect(() => () => publish([]), [])

  useEffect(() => {
    const [pathOnly] = path.split('#')
    if (!pathOnly.startsWith('/help')) {
      try {
        sessionStorage.setItem(LAST_PAGE_KEY, pathOnly)
      } catch {
        /* private mode: Tour this page stays hidden */
      }
    }
  }, [path])

  useEffect(() => {
    const onStart = (event: Event) => {
      const candidates = (event as CustomEvent<TourKey[]>).detail || []
      const key = firstTourFor(candidates, contextRef.current)
      if (!key) {
        notify('There is no tour for this page yet.')
        return
      }
      setOfferOpen(false)
      sessionStorage.setItem(PENDING_KEY, key)
      const page = tourByKey(key)?.page?.[contextRef.current.surface]
      if (page && !onTourPage(page, window.location.pathname + window.location.search)) {
        notify(`Opening ${tourByKey(key)?.label} for the tour…`)
        navigate(page)
      }
      else window.dispatchEvent(new Event('credentis:tour-pending'))
    }
    window.addEventListener(START_EVENT, onStart)
    return () => window.removeEventListener(START_EVENT, onStart)
  }, [navigate, notify])

  const [pendingTick, setPendingTick] = useState(0)
  useEffect(() => {
    const bump = () => setPendingTick((value) => value + 1)
    const dismiss = () => setRunning((prev) => (prev?.highlight ? null : prev))
    window.addEventListener('credentis:tour-pending', bump)
    window.addEventListener(DISMISS_HIGHLIGHT_EVENT, dismiss)
    return () => {
      window.removeEventListener('credentis:tour-pending', bump)
      window.removeEventListener(DISMISS_HIGHLIGHT_EVENT, dismiss)
    }
  }, [])

  // Start a requested tour once its page has drawn at least one of the controls it points at.
  useEffect(() => {
    const key = sessionStorage.getItem(PENDING_KEY) as TourKey | null
    const tour = key ? tourByKey(key) : undefined
    if (!tour || running) return undefined
    if (!onTourPage(tour.page?.[surface], path)) return undefined
    const all = tourSteps(tour, surface)
    const startedAt = Date.now()
    let lastCount = -1
    const timer = window.setInterval(() => {
      // Ask the page to show a control that is mounted but slid away, such as the closed menu.
      const waiting = all.find((item) => document.querySelector(item.target) && !visible(item.target))
      if (waiting) window.dispatchEvent(new CustomEvent(TOUR_STEP_EVENT, { detail: targetId(waiting.target) }))
      const shown = all.filter((item) => visible(item.target))
      const settled = shown.length > 0 && shown.length === lastCount
      lastCount = shown.length
      if (!settled && Date.now() - startedAt < WAIT_FOR_PAGE_MS) return
      window.clearInterval(timer)
      sessionStorage.removeItem(PENDING_KEY)
      if (!shown.length) {
        notify('This tour needs a page that is not open here.')
        return
      }
      setStep(0)
      setRunning({ key: tour.key, steps: shown })
    }, 300)
    return () => window.clearInterval(timer)
  }, [path, surface, running, pendingTick, notify])

  // A guide step points at one control with the same ring. It waits until the control is on screen.
  useEffect(() => {
    if (running) return undefined
    let raw = ''
    try {
      raw = sessionStorage.getItem(HIGHLIGHT_KEY) || ''
    } catch {
      return undefined
    }
    if (!raw) return undefined
    let steps: TourStep[] = []
    try {
      steps = (JSON.parse(raw) as HighlightStep[]).map((step) => ({
        target: tourTarget(step.target),
        title: step.title,
        body: step.body,
      }))
    } catch {
      sessionStorage.removeItem(HIGHLIGHT_KEY)
      return undefined
    }
    const startedAt = Date.now()
    const targetsSheet = steps.some((item) => item.target.includes('job-sheet') || item.target.includes('practice-job'))
    const timer = window.setInterval(() => {
      if (!targetsSheet && blockingOverlayOpen()) {
        if (Date.now() - startedAt >= WAIT_FOR_PAGE_MS) {
          window.clearInterval(timer)
          sessionStorage.removeItem(HIGHLIGHT_KEY)
        }
        return
      }
      const shown = steps.filter((item) => visible(item.target))
      const card = shown.find((item) => item.target.includes('practice-card'))
      const wantsCard = steps.some((item) => item.target.includes('practice-card'))
      const ready = Boolean(card) || (!wantsCard && shown.length > 0 && Date.now() - startedAt >= 700) || Date.now() - startedAt >= WAIT_FOR_PAGE_MS
      if (!ready) return
      window.clearInterval(timer)
      sessionStorage.removeItem(HIGHLIGHT_KEY)
      // A ring is a hint: when its control is not on screen (a worker's job, a sheet on top) it is dropped quietly.
      if (!shown.length) return
      const ordered = card ? [card, ...shown.filter((item) => item !== card)] : shown
      setStep(0)
      setRunning({ key: null, steps: ordered, highlight: true })
    }, 300)
    return () => window.clearInterval(timer)
  }, [path, running, pendingTick, notify])

  // The one offer, after the welcome screen and any open sheet are gone.
  useEffect(() => {
    if (!offer || !guides.ready || guides.isDone('tour_orientation') || running) return undefined
    const timer = window.setInterval(() => {
      if (blockingOverlayOpen()) return
      window.clearInterval(timer)
      setOfferOpen(true)
    }, 2500)
    return () => window.clearInterval(timer)
  }, [offer, guides.ready, guides.isDone('tour_orientation'), running])

  useEffect(() => {
    const target = running ? targetId(running.steps[step]?.target || '') || null : null
    window.dispatchEvent(new CustomEvent(TOUR_STEP_EVENT, { detail: target }))
  }, [running, step])

  const finishRef = useRef(false)
  useEffect(() => {
    if (!running) return undefined
    finishRef.current = false
    const onClick = (event: MouseEvent) => {
      const button = (event.target as HTMLElement | null)?.closest('button')
      if (button?.textContent?.trim() === 'Done') finishRef.current = true
      if (!running.highlight || (event.target as HTMLElement | null)?.closest('.credentis-tour-tooltip')) return
      // "Tap the card" must work: the overlay covers the ringed control, so a tap inside its box presses it.
      const element = shownElement(running.steps[stepRef.current]?.target || '')
      const box = element?.getBoundingClientRect()
      if (!element || !box) return
      if (event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom) return
      event.preventDefault()
      event.stopPropagation()
      setRunning(null)
      window.setTimeout(() => element.click(), 0)
    }
    document.addEventListener('click', onClick, true)
    return () => document.removeEventListener('click', onClick, true)
  }, [running])
  // A hint belongs to the screen it points at. When that control leaves (the job was signed off and
  // the person moved on, or the sheet closed), the hint goes with it and does not follow them.
  useEffect(() => {
    if (!running?.highlight) return undefined
    let missing = 0
    const timer = window.setInterval(() => {
      const target = running.steps[stepRef.current]?.target || ''
      missing = target && visible(target) ? 0 : missing + 1
      if (missing >= 3) setRunning(null)
    }, 400)
    return () => window.clearInterval(timer)
  }, [running])

  const close = () => {
    if (!running) return
    const finished = finishRef.current
    finishRef.current = false
    if (running.key && !running.highlight) void guides.mark(running.key, finished ? 'done' : 'dismissed')
    setRunning(null)
    if (finished && !running.highlight) notify('Tour finished. Help & Feedback can show it again.')
  }

  const declineOffer = () => {
    setOfferOpen(false)
    void guides.mark('tour_orientation', 'dismissed')
  }
  const acceptOffer = () => {
    setOfferOpen(false)
    requestTour(['tour_orientation'])
  }

  const phone = surface === 'phone'
  const still = typeof window !== 'undefined' && prefersReducedMotion()
  const offerBody = (
    <Stack gap="md">
      <Text size="sm">A few steps that point at the menu, Inbox and Help. You can skip at any time, and Help shows it again.</Text>
      <Group justify="flex-end" gap="sm">
        <Button variant="subtle" radius="xl" mih={48} onClick={declineOffer}>Not now</Button>
        <Button radius="xl" mih={48} onClick={acceptOffer}>Show me around</Button>
      </Group>
    </Stack>
  )

  return (
    <>
      {phone ? (
        <Drawer
          opened={offerOpen}
          onClose={declineOffer}
          position="bottom"
          size="auto"
          radius="lg"
          title={<Title order={3} size="h4" fw={500}>Take a quick tour?</Title>}
          styles={{ content: { paddingBottom: 'var(--app-safe-bottom, 0px)' } }}
        >
          {offerBody}
        </Drawer>
      ) : (
        <Modal opened={offerOpen} onClose={declineOffer} centered size="sm" title={<Text fw={500}>Take a quick tour?</Text>}>
          {offerBody}
        </Modal>
      )}
      <Tour
        active={Boolean(running)}
        step={step}
        onStepChange={setStep}
        onClose={close}
        closeOnEscape
        overlayColor="rgba(8, 12, 20, 0.66)"
        spotlightPadding={10}
        scrollToHandler={(element) => element.scrollIntoView({ block: 'center', inline: 'nearest', behavior: still ? 'auto' : 'smooth' })}
        spotlightRadius={phone ? 16 : 8}
        maxWidth={phone ? 340 : 360}
        stepTransitionDuration={still ? 0 : 300}
        transitionProps={still ? { duration: 0 } : undefined}
        labels={{
          skip: 'Skip tour',
          back: 'Back',
          next: 'Next',
          close: 'Done',
          stepCounter: (current, total) => `Step ${current} of ${total}`,
        }}
        classNames={{ tooltip: 'credentis-tour-tooltip', closeButton: 'credentis-tour-close' }}
        styles={{
          // The dimming must not take the page's touches. A guide on a job was swallowing scroll, zoom and tab taps.
          overlay: { pointerEvents: 'none' },
          tooltip: { borderRadius: 'var(--mantine-radius-lg)', background: 'var(--mantine-color-body)', color: 'var(--mantine-color-text)', pointerEvents: 'auto' },
          title: { fontSize: 16, fontWeight: 500 },
          body: { fontSize: 14, lineHeight: 1.5 },
          stepCounter: { fontSize: 13, color: 'var(--mantine-color-dimmed)', whiteSpace: 'nowrap' },
          navigationButton: phone ? { minHeight: 48, borderRadius: 999, paddingInline: 14, fontSize: 14 } : { borderRadius: 999 },
          closeButton: phone ? { minWidth: 48, minHeight: 48 } : undefined,
        }}
      >
        {(running?.steps || []).map((item) => {
          const id = targetId(item.target)
          return (
            <Tour.Step
              key={item.target}
              target={item.target}
              title={
                <>
                  <span className={styles.eyebrow}>{running!.highlight ? 'Guide' : `${tourByKey(running!.key as TourKey)?.label || 'Guide'} tour`}</span>
                  {item.title}
                </>
              }
              position={phone && PHONE_BAR_TARGETS.has(id) ? 'top' : id === 'menu' ? 'right' : 'bottom'}
            >
              {item.body}
            </Tour.Step>
          )
        })}
      </Tour>
      {running && running.steps[step] ? (
        <TourRing key={running.steps[step].target} target={running.steps[step].target} radius={phone ? 16 : 8} />
      ) : null}
    </>
  )
}

/** A pulsing ring around the control the step is about, following it as the page scrolls or the menu opens. */
function TourRing({ target, radius }: { target: string; radius: number }) {
  const [box, setBox] = useState<{ top: number; left: number; width: number; height: number } | null>(null)
  useEffect(() => {
    let frame = 0
    let last = ''
    const measure = () => {
      const element = shownElement(target)
      const rect = element?.getBoundingClientRect()
      if (rect && rect.width > 0) {
        const next = { top: rect.top - 10, left: rect.left - 10, width: rect.width + 20, height: rect.height + 20 }
        const key = `${Math.round(next.top)}:${Math.round(next.left)}:${Math.round(next.width)}:${Math.round(next.height)}`
        if (key !== last) {
          last = key
          setBox(next)
        }
      }
      frame = window.requestAnimationFrame(measure)
    }
    frame = window.requestAnimationFrame(measure)
    return () => window.cancelAnimationFrame(frame)
  }, [target])
  if (!box) return null
  return <div aria-hidden="true" className={styles.ring} style={{ ...box, borderRadius: radius + 4 }} />
}

/** The tours list in Help: Show me around, Tour this page, then the other tours this person can take. */
export function TourPicker({ surface }: { surface: TourSurface }) {
  const tours = useAvailableTours()
  const [lastPage, setLastPage] = useState('')
  useEffect(() => {
    try {
      setLastPage(sessionStorage.getItem(LAST_PAGE_KEY) || '')
    } catch {
      setLastPage('')
    }
  }, [tours])
  if (!tours.length) return null
  const pageTour = tours.find((tour) => tour.page && onTourPage(tour.page[surface], lastPage))
  const rest = tours.filter((tour) => tour.key !== 'tour_orientation' && tour.key !== pageTour?.key)
  const tall = surface === 'phone' ? 48 : undefined
  return (
    <Stack gap="xs" aria-labelledby="tours-title">
      <Title id="tours-title" order={3} size="h5" fw={500}>Tours</Title>
      <Text size="sm" c="dimmed">Short walks that point at the real buttons. Skip at any time.</Text>
      <Group gap="sm">
        {tours.some((tour) => tour.key === 'tour_orientation') && (
          <Button radius="xl" mih={tall} onClick={() => requestTour(['tour_orientation'])} aria-label="Show me around: The menu, Inbox, switching account and where Help is.">
            Show me around
          </Button>
        )}
        {pageTour && (
          <Button
            variant="light"
            radius="xl"
            mih={tall}
            onClick={() => requestTour([pageTour.key])}
            aria-label={`Tour this page: ${pageTour.summary}`}
          >
            Tour this page
          </Button>
        )}
        {rest.map((tour) => (
          <Button
            key={tour.key}
            variant="light"
            radius="xl"
            mih={tall}
            onClick={() => requestTour([tour.key])}
            aria-label={`${tour.label}: ${tour.summary}`}
          >
            {tour.label}
          </Button>
        ))}
      </Group>
    </Stack>
  )
}
