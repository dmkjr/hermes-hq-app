/** Prices are USD per million tokens. Input includes cached reads unless a separate rate is given. */
export type HQPrice = { input: number; output: number; cached?: number }
export type HQLimits = { daily: number | null; monthly: number | null }
export type HQBudget = HQLimits & {
  agentId: string
  today: number
  month: number
  /** The newest unconfirmed request to be reviewed on this computer. */
  review?: number
}
export type HQCharges = {
  reported: number
  estimated: number
  priced: number
  unknown: number
  input: number
  output: number
}
export type HQSpending = HQCharges & {
  revision: number
  scope: HQBudget
  /** Also shown for a single Bot when a shared limit applies. */
  shared?: HQBudget
  models: ({ model: string; price?: HQPrice } & HQCharges)[]
}
export type HQSpendingChange =
  | ({ kind: 'limits'; agentId: string } & HQLimits)
  | { kind: 'price'; model: string; price: HQPrice | null }
  | { kind: 'review'; agentId: string; through: number }
