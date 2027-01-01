/**
 * Whether HQ offers “Run Bots on this Mac”. An app people install has it unless built with HQ_OWN_BOTS=0. Keep it even then
 * when they already have such Bots, so a later version never takes them away. HQ run from its source always has it,
 * unless HQ_OWN_BOTS=0. Nothing set on a person's computer turns it on in an installed app.
 */
export function offersOwnBots({ packaged, built, setting, saved }: {
  packaged: boolean
  /** What the build was made with. */
  built: boolean
  /** HQ_OWN_BOTS where HQ was started. Only heard outside an installed app. */
  setting?: string
  /** Looks for Bots from before. When it fails, there are none. */
  saved(): boolean
}) {
  if (packaged ? built : setting !== '0') return true
  try {
    return saved()
  } catch {
    return false
  }
}
