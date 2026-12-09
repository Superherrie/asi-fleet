// New vehicles: the dates the page works out for a vehicle that is planned, on order or on its way to a branch.
// A date somebody typed in always wins; an empty one is estimated from the order date and the allowances below.
import type { NewVehicle, NewVehicleStatus } from './types'

/** planning allowances, in days */
export const PLAN = {
  /** order to delivery in Johannesburg when the dealer gave no delivery time (the 2026 Mahindras took about 10 weeks, because of the canopies) */
  build: 70,
  /** delivery to branded (branding is done in Johannesburg) */
  brand: 7,
  /** fitting the mine spec kit */
  mineSpec: 7,
  /** getting it to the branch and handing it over */
  move: 7,
}

export const STATUS_LABEL: Record<NewVehicleStatus, string> = {
  planned: 'Planned', quoted: 'Quoted', ordered: 'Ordered', on_its_way: 'On its way', delivered: 'Delivered',
  branding: 'At branding', ready: 'Ready for branch', at_branch: 'At the branch', cancelled: 'Cancelled',
}
export const STATUS_TONE: Record<NewVehicleStatus, 'slate' | 'green' | 'amber' | 'red' | 'purple' | 'teal' | 'pink'> = {
  planned: 'slate', quoted: 'amber', ordered: 'purple', on_its_way: 'purple', delivered: 'teal', branding: 'pink', ready: 'teal', at_branch: 'green', cancelled: 'slate',
}
export const isOpen = (s: NewVehicleStatus) => s !== 'at_branch' && s !== 'cancelled'
export const isOrdered = (s: NewVehicleStatus) => !['planned', 'quoted', 'cancelled'].includes(s)

const pad = (n: number) => String(n).padStart(2, '0')
export const todayIso = () => { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}` }
export const addDays = (iso: string, n: number) => { const d = new Date(iso.slice(0, 10) + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10) }
export const daysBetween = (from: string, to: string) => Math.round((Date.parse(to.slice(0, 10) + 'T00:00:00Z') - Date.parse(from.slice(0, 10) + 'T00:00:00Z')) / 86400000)

export type DateKind = 'actual' | 'given' | 'estimate' | 'if_ordered_today' | 'not_needed'
export interface Forecast {
  /** delivery in Johannesburg */
  delivery: string | null; deliveryKind: DateKind
  branding: string | null; brandingKind: DateKind
  /** handover at the branch */
  branch: string | null; branchKind: DateKind
  /** days the branch date falls after the day the vehicle is needed (0 or less = in time); null when there is no needed-by date */
  lateDays: number | null
}

/** The delivery, branding and branch dates of one vehicle: what was entered, else what the allowances give. */
export function forecast(v: NewVehicle, today = todayIso()): Forecast {
  if (v.status === 'cancelled') return { delivery: null, deliveryKind: 'not_needed', branding: null, brandingKind: 'not_needed', branch: null, branchKind: 'not_needed', lateDays: null }
  const lead = v.lead_weeks != null ? v.lead_weeks * 7 : PLAN.build
  const notBefore = (d: string) => (d < today ? today : d)   // an estimate that has already passed is no use: it cannot be earlier than today

  let delivery: string, deliveryKind: DateKind
  if (v.delivered_on) { delivery = v.delivered_on; deliveryKind = 'actual' }
  else if (v.expected_date) { delivery = v.expected_date; deliveryKind = 'given' }
  else if (v.ordered_on && isOrdered(v.status)) { delivery = notBefore(addDays(v.ordered_on, lead)); deliveryKind = 'estimate' }
  else { delivery = addDays(today, lead); deliveryKind = 'if_ordered_today' }
  const soft: DateKind = deliveryKind === 'if_ordered_today' ? 'if_ordered_today' : 'estimate'

  let branding: string | null, brandingKind: DateKind
  if (v.branding === false) { branding = null; brandingKind = 'not_needed' }
  else if (v.branded_on) { branding = v.branded_on; brandingKind = 'actual' }
  else if (v.branding_date) { branding = v.branding_date; brandingKind = 'given' }
  else { branding = notBefore(addDays(delivery, PLAN.brand)); brandingKind = soft }

  let branch: string, branchKind: DateKind
  if (v.at_branch_on) { branch = v.at_branch_on; branchKind = 'actual' }
  else if (v.branch_date) { branch = v.branch_date; branchKind = 'given' }
  else { branch = notBefore(addDays(branding ?? delivery, (v.mine_spec ? PLAN.mineSpec : 0) + PLAN.move)); branchKind = soft }

  return { delivery, deliveryKind, branding, brandingKind, branch, branchKind, lateDays: v.needed_by ? daysBetween(v.needed_by, branch) : null }
}

/** "3 weeks late", "5 days late" */
export function lateLabel(days: number) {
  return days >= 14 ? `${Math.round(days / 7)} weeks late` : `${days} day${days === 1 ? '' : 's'} late`
}
