import { hqProjectID } from './hqHost'
import { absoluteFolder } from './folderPath'

export const madeUpFolder = (path?: string | null) => !!hqProjectID(path)

/** A folder people know: it can be shown and opened. */
export const shownFolder = (path?: string | null) => absoluteFolder(path) && !madeUpFolder(path)

export const projectNameLimit = 120
