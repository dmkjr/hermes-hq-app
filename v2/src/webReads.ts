import { isHQ } from './shared/availability'
import { useHQ } from './store'

/**
 * Whether links and photos in a reply may load by themselves. A Bot that runs in HQ reads mail and files here, and an
 * address it writes could carry some of that away. So there, only a click opens one.
 */
export const useWebReads = () => useHQ((s) => s.prefs.linkPreviews && !isHQ(s.host))
export const usePhotoReads = () => useHQ((s) => !isHQ(s.host))
