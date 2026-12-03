import { useEffect } from 'react'
import { Alert, List, Text } from '@mantine/core'

import { requestHighlight } from '../GuidedTour'
import { guidesAreShowing } from '../guides'
import { GUIDE_HIGHLIGHTS } from '../tours'
import { PRACTICE_JOB_NOTICE, PRACTICE_JOB_STEPS } from './practiceJobCopy'

/** Shown on a practice job. The steps are the same ones a real job uses. */
export function PracticeJobBanner() {
  useEffect(() => {
    if (!guidesAreShowing()) return
    requestHighlight([GUIDE_HIGHLIGHTS.sheet])
  }, [])
  return (
    <Alert color="blue" variant="light" title={PRACTICE_JOB_NOTICE} data-tour="practice-job">
      <Text size="sm">Walk these steps. A real job uses the same ones.</Text>
      <List size="sm" mt={4}>
        {PRACTICE_JOB_STEPS.map((step) => (
          <List.Item key={step}>{step}</List.Item>
        ))}
      </List>
    </Alert>
  )
}
