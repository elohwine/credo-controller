import { useId, useState } from 'react'
import { feedbackChannels, helpTopics, type HelpTopic } from './orgHelp'
import { ORG_SETTINGS_GROUPS, type OrgSettingsItemId } from './orgSettings'
import styles from './OrgSetupOverview.module.css'
import { PRODUCT_NAME } from '../../src/config/productEdition'
import type { WherePlace } from './whereToFind'

const settingLabel = (id: OrgSettingsItemId) =>
  ORG_SETTINGS_GROUPS.flatMap((group) => group.items).find((item) => item.id === id)?.label ?? 'Settings'

/** Help & Feedback screen: common questions first, then a way to tell us what is missing. */
export function HelpAndFeedback({
  context,
  canOpenSetting,
  onOpenSetting,
  onOpenSetup,
  onShowGuides,
  onTurnOffGuides,
  places,
  surface,
  onOpenPlace,
}: {
  /** The places this person can open, from `whereToFindFor`. Left out, the list is not shown. */
  places?: WherePlace[]
  surface?: 'portal' | 'phone'
  onOpenPlace?: (path: string) => void
  /** Where the person came from, added to the feedback message. */
  context: string
  canOpenSetting: (id: OrgSettingsItemId) => boolean
  onOpenSetting: (id: OrgSettingsItemId) => void
  onOpenSetup?: () => void
  onShowGuides?: () => void
  onTurnOffGuides?: () => void
}) {
  const placesId = useId()
  const topicsId = useId()
  const feedbackId = useId()
  const channels = feedbackChannels(context)
  const [copied, setCopied] = useState(false)

  const action = (topic: HelpTopic) => {
    if (topic.setting && canOpenSetting(topic.setting)) {
      const id = topic.setting
      return (
        <button type="button" className={styles.secondary} onClick={() => onOpenSetting(id)}>
          Open {settingLabel(id)}
        </button>
      )
    }
    if (topic.opensSetup && onOpenSetup) {
      return (
        <button type="button" className={styles.secondary} onClick={onOpenSetup}>
          Open Setup
        </button>
      )
    }
    return null
  }

  const copyNote = async () => {
    try {
      await navigator.clipboard.writeText(
        `${PRODUCT_NAME} feedback\nWhere: ${context}\n\nWhat happened or what would help?\n`,
      )
      setCopied(true)
    } catch {
      setCopied(false)
    }
  }

  return (
    <div className={styles.overview}>
      {places && places.length > 0 && onOpenPlace && (
        <section aria-labelledby={placesId}>
          <h3 id={placesId} className={styles.title}>
            Where to find things
          </h3>
          <p className={styles.muted}>Tap a place to open it.</p>
          <ul className={styles.list}>
            {places.map((place) => {
              const spot = surface === 'phone' ? place.phone : place.portal
              return (
                <li key={place.id}>
                  <button
                    type="button"
                    className={styles.place}
                    onClick={() => onOpenPlace(spot.path)}
                    aria-label={`${place.label}. ${place.line} ${spot.where}. Opens it.`}
                  >
                    <span className={styles.placeText}>
                      <span className={styles.placeLabel}>{place.label}</span>
                      <span className={styles.placeLine}>{place.line}</span>
                      <span className={styles.placeWhere}>{spot.where}</span>
                    </span>
                    <span aria-hidden="true" className={styles.placeGo}>
                      ›
                    </span>
                  </button>
                </li>
              )
            })}
          </ul>
        </section>
      )}
      <section aria-labelledby={topicsId}>
        <h3 id={topicsId} className={styles.title}>
          Common questions
        </h3>
        <ul className={styles.list}>
          {helpTopics().map((topic) => (
            <li key={topic.id}>
              <details className={styles.details}>
                <summary>{topic.question}</summary>
                <p className={styles.muted}>{topic.answer}</p>
                {action(topic)}
              </details>
            </li>
          ))}
        </ul>
        {onShowGuides && (
          <button type="button" className={styles.secondary} onClick={onShowGuides}>
            Show tips and the tour again
          </button>
        )}
        {onTurnOffGuides && (
          <button type="button" className={styles.secondary} onClick={onTurnOffGuides}>
            Turn off guides
          </button>
        )}
      </section>
      <section aria-labelledby={feedbackId}>
        <h3 id={feedbackId} className={styles.title}>
          Send feedback
        </h3>
        <p className={styles.muted}>Something unclear or missing? Tell us what you were trying to do.</p>
        {channels.length > 0 ? (
          channels.map((channel) => (
            <a key={channel.id} className={styles.secondary} href={channel.href} target="_blank" rel="noreferrer">
              {channel.label}
            </a>
          ))
        ) : (
          <>
            <button type="button" className={styles.secondary} onClick={() => void copyNote()}>
              Copy a feedback note
            </button>
            <p className={styles.muted} role="status">
              {copied
                ? `Copied. Paste it into a message to your ${PRODUCT_NAME} contact.`
                : `Paste it into a message to your ${PRODUCT_NAME} contact.`}
            </p>
          </>
        )}
      </section>
    </div>
  )
}
