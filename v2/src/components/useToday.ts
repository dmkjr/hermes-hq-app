import { useCallback, useState } from 'react'
import { taskDates } from '../shared/taskViews'
import { useVisibleInterval } from '../useVisibleInterval'

// Today in the chosen timezone. A check every few seconds survives sleep,
// unlike one timer for midnight, and only a new day renders again.
export function useToday(timezone: string) {
  const [, changed] = useState('')
  const today = taskDates('', timezone).today
  const check = useCallback(() => changed(taskDates('', timezone).today), [timezone])
  useVisibleInterval(check, 5000, { runOnVisible: true, runImmediately: true })
  return today
}
