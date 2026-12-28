// Cartrack's monthly health-report mail: three workbooks that together say which units Cartrack has on our account, what each one
// costs and whether it is working. This file reads them, merges them into one snapshot and compares the snapshot with the fleet master.
import type * as XLSX from 'xlsx'
import { colIndex, findHeader, sheetRows, type Row } from './parsers'
import { normKey, normReg } from './match'
import { round2, toIsoDate, toNum } from './format'
import type { CartrackUnit, Staff, TrackingLine, Vehicle } from './types'

export type CartrackFileKind = 'health' | 'contracts' | 'active'
export const CARTRACK_FILE_LABEL: Record<CartrackFileKind, string> = { health: 'Health Report', contracts: 'All Contract Analysis Report', active: 'Active Vehicle List Report' }

export type UnitRow = Omit<CartrackUnit, 'id' | 'report_id' | 'vehicle_id'>
export interface ContactRow { reg: string; position: number; name: string }
interface HealthRow { reg: string; vin: string | null; odometer: number | null; contract_start: string | null; battery_v: number | null; last_ignition: string | null; health_status: string }
interface ContractRow { state: string; reg: string; package: string | null; contract_start: string | null; subscription: number | null; vin: string | null }
interface ActiveRow { reg: string; vin: string | null; broker: string | null; subscription: number | null; unit_type: string | null; contract_start: string | null; fitment_date: string | null; policy_no: string | null; contacts: string[] }
export interface CartrackFile { kind: CartrackFileKind; name: string; reportDate: string | null; account: string | null; health?: HealthRow[]; contracts?: ContractRow[]; active?: ActiveRow[] }

const s = (r: Row, i: number | undefined) => (i == null || i < 0 ? '' : String(r[i] ?? '').trim())
const n = (r: Row, i: number | undefined) => { const v = s(r, i); return v === '' ? null : toNum(r[i as number]) }
const pad = (x: string) => x.padStart(2, '0')
/** Excel serial or 'YYYY-MM-DD HH:MM' text → 'YYYY-MM-DD HH:MM' (the time as Cartrack reports it) */
function toDateTime(v: unknown): string | null {
  if (v == null || v === '') return null
  if (typeof v === 'number') return new Date(Math.round((v - 25569) * 86400 * 1000)).toISOString().slice(0, 16).replace('T', ' ')
  const m = String(v).trim().match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[ T](\d{1,2}):(\d{2}))?/)
  return m ? `${m[1]}-${pad(m[2])}-${pad(m[3])} ${pad(m[4] ?? '0')}:${m[5] ?? '00'}` : null
}
const HEALTH_STATES: [string, string][] = [['healthy', 'Healthy'], ['check vehicle batt', 'Check vehicle battery'], ['limited usage', 'Limited usage'], ['limited gps', 'Limited GPS'], ['no usage', 'No usage last week'], ['no data', 'No data']]
/** Cartrack cuts the status off in the sheet ("Check Vehicle Batter") */
export const healthState = (v: string) => HEALTH_STATES.find(([k]) => normKey(v).startsWith(k))?.[1] ?? v.trim()
export const healthTone = (st: string | null): 'green' | 'amber' | 'red' | 'slate' => (st === 'Healthy' ? 'green' : st === 'No data' || st === 'Check vehicle battery' ? 'red' : st ? 'amber' : 'slate')

/** value next to a "Label:" cell in the lines above the table */
function above(rows: Row[], upto: number, label: RegExp): unknown {
  for (const r of rows.slice(0, upto)) { const i = r.findIndex((c) => label.test(String(c))); if (i >= 0) { const m = String(r[i]).match(/:\s*(\S.*)$/); const v = m?.[1]?.trim() ?? r.slice(i + 1).find((c) => String(c ?? '').trim() !== ''); if (v != null) return v } }
  return null
}
const text = (v: unknown) => (v == null ? null : String(v).trim() || null)

/** Reads one of the three workbooks; null when it is none of them. */
export function parseCartrackWorkbook(wb: XLSX.WorkBook, name: string): CartrackFile | null {
  for (const sheet of wb.SheetNames) {
    const rows = sheetRows(wb, sheet)
    let h = findHeader(rows, ['registration', 'fleet unit status'], 60)
    if (h >= 0) {
      const c = colIndex(rows[h]); const col = { reg: c.get('registration'), vin: c.get('vin'), odo: c.get('odometer'), start: c.get('contract start'), batt: c.get('vehicle battery'), ign: c.get('last ignition date'), st: c.get('fleet unit status') }
      const health = rows.slice(h + 1).filter((r) => s(r, col.reg) && s(r, col.st)).map((r): HealthRow => ({
        reg: s(r, col.reg), vin: s(r, col.vin) || null, odometer: n(r, col.odo) == null ? null : Math.round(n(r, col.odo)!), contract_start: toIsoDate(r[col.start ?? -1]),
        battery_v: n(r, col.batt), last_ignition: toDateTime(r[col.ign ?? -1]), health_status: healthState(s(r, col.st)),
      }))
      return { kind: 'health', name, reportDate: toIsoDate(above(rows, h, /report date/i)), account: text(above(rows, h, /username/i)), health }
    }
    h = findHeader(rows, ['contract state', 'registration'], 60)
    if (h >= 0) {
      const c = colIndex(rows[h]); const col = { state: c.get('contract state'), reg: c.get('registration'), pkg: c.get('product package'), start: c.get('contract start date'), sub: c.get('subscription'), vin: c.get('chassis nr') }
      const contracts = rows.slice(h + 1).filter((r) => s(r, col.state) && s(r, col.reg)).map((r): ContractRow => ({ state: s(r, col.state), reg: s(r, col.reg), package: s(r, col.pkg) || null, contract_start: toIsoDate(r[col.start ?? -1]), subscription: n(r, col.sub), vin: s(r, col.vin) || null }))
      return { kind: 'contracts', name, reportDate: null, account: text(above(rows, h, /client/i)), contracts }
    }
    h = findHeader(rows, ['reg number', 'unit type'], 60)
    if (h >= 0) {
      const c = colIndex(rows[h]); const col = { reg: c.get('reg number'), vin: c.get('chassis number'), broker: c.get('insurance broker'), sub: c.get('subscription'), type: c.get('unit type'), start: c.get('contract start date'), fit: c.get('fitment date'), pol: c.get('insurance policy no') }
      const who = ['first contact', 'second contact', 'third contact', 'fourth contact', 'fifth contact'].map((k) => c.get(k))
      const active = rows.slice(h + 1).filter((r) => s(r, col.reg) && s(r, col.type)).map((r): ActiveRow => ({
        reg: s(r, col.reg), vin: s(r, col.vin) || null, broker: s(r, col.broker) || null, subscription: n(r, col.sub), unit_type: s(r, col.type) || null,
        contract_start: toIsoDate(r[col.start ?? -1]), fitment_date: toIsoDate(r[col.fit ?? -1]), policy_no: s(r, col.pol) || null, contacts: who.map((i) => s(r, i)),
      }))
      return { kind: 'active', name, reportDate: null, account: text(above(rows, h, /username/i)), active }
    }
  }
  return null
}

/** The same unit in two of the workbooks: the same registration, or (Cartrack cuts long ones off) one is the start of the other.
 *  A vehicle's main unit and its backup tag (MY25YPGP and MY25YPGPS1) are two units, so a short registration never matches a longer one. */
function findUnit<T extends { reg: string }>(list: T[], reg: string): T | undefined {
  const x = normReg(reg)
  return list.find((u) => normReg(u.reg) === x) ?? list.find((u) => { const y = normReg(u.reg); return Math.min(x.length, y.length) >= 10 && (x.startsWith(y) || y.startsWith(x)) })
}

export interface CartrackSnapshot { reportDate: string | null; account: string | null; units: UnitRow[]; contacts: ContactRow[]; warnings: string[] }
/** One snapshot from whichever of the three workbooks were dropped. The contract list gives every contract; the health and active lists add to the active ones. */
export function mergeCartrack(files: CartrackFile[]): CartrackSnapshot {
  const health = files.find((f) => f.kind === 'health'), con = files.find((f) => f.kind === 'contracts'), act = files.find((f) => f.kind === 'active')
  const warnings: string[] = []
  const blank = { vin: null, package: null, subscription: null, contract_start: null, fitment_date: null, health_status: null, battery_v: null, last_ignition: null, odometer: null, insurance_broker: null, policy_no: null }
  const units: UnitRow[] = (con?.contracts ?? []).map((c) => ({ ...blank, reg: c.reg, vin: c.vin, contract_state: c.state, package: c.package, subscription: c.subscription, contract_start: c.contract_start }))
  const activeUnits = () => units.filter((u) => u.contract_state === 'Active')
  const contacts: ContactRow[] = []
  for (const a of act?.active ?? []) {
    let u = findUnit(activeUnits(), a.reg)
    if (!u) { u = { ...blank, reg: a.reg, vin: a.vin, contract_state: 'Active', package: a.unit_type, subscription: a.subscription, contract_start: a.contract_start }; units.push(u); if (con) warnings.push(`${a.reg} is on the Active Vehicle List but not active on the contract list.`) }
    u.fitment_date = a.fitment_date; u.insurance_broker = a.broker; u.policy_no = a.policy_no
    a.contacts.forEach((name, i) => { if (name) contacts.push({ reg: u!.reg, position: i + 1, name }) })
  }
  for (const hr of health?.health ?? []) {
    let u = findUnit(activeUnits(), hr.reg)
    if (!u) { u = { ...blank, reg: hr.reg, vin: hr.vin, contract_state: 'Active', contract_start: hr.contract_start }; units.push(u); if (con || act) warnings.push(`${hr.reg} is on the Health Report but not active on the contract list.`) }
    u.health_status = hr.health_status; u.battery_v = hr.battery_v; u.last_ignition = hr.last_ignition; u.odometer = hr.odometer
  }
  if (health && (con || act)) for (const u of activeUnits()) if (!u.health_status && (u.subscription ?? 0) > 0) warnings.push(`${u.reg} is an active contract with no line on the Health Report.`)
  return { reportDate: health?.reportDate ?? null, account: health?.account ?? con?.account ?? act?.account ?? null, units, contacts, warnings }
}

/** Cartrack adds its own endings to a registration (S1 for a backup tag, OLD, N, -STOLEN, LMW ...): match the registration, then the registration without its ending. */
export function matchVehicle(index: Map<string, Vehicle>, reg: string): Vehicle | undefined {
  const k = normReg(reg)
  for (let cut = 0; cut <= 7 && k.length - cut >= 6; cut++) { const v = index.get(k.slice(0, k.length - cut)); if (v) return v }
  return undefined
}

// ---------------------------------------------------------------------------- findings
export interface UnitV extends UnitRow { vehicle?: Vehicle }
export interface Findings {
  active: UnitV[]
  /** active units on vehicles that left the fleet: cancel */
  gone: UnitV[]
  /** active, paid-for units on a registration that is not on the fleet master */
  unknown: UnitV[]
  /** active vehicles with no active Cartrack unit (pending = a fitment is waiting) */
  noUnit: { vehicle: Vehicle; pending: boolean }[]
  /** units on vehicles we still have that are not healthy */
  attention: UnitV[]
  /** fee on the contract list differs from the last invoice */
  feeDiffers: { u: UnitV; billed: number; fee: number }[]
  /** active, paid-for units that are not on the last Cartrack invoice loaded */
  unbilled: UnitV[]
  billedPeriod: string | null
  monthly: number
}
/** a dealer-fitted backup tag reports no trips, so "limited usage" on it means nothing */
export const isBackupTag = (u: { package: string | null }) => /back ?up|\btag\b/i.test(u.package ?? '')
const isSubscription = (l: TrackingLine) => /subscription/i.test(l.description ?? '')
export function cartrackFindings(units: UnitRow[], vehicles: Vehicle[], index: Map<string, Vehicle>, billedLines: TrackingLine[]): Findings {
  const all: UnitV[] = units.map((u) => ({ ...u, vehicle: matchVehicle(index, u.reg) }))
  const active = all.filter((u) => u.contract_state === 'Active'); const paid = active.filter((u) => (u.subscription ?? 0) > 0)
  const withUnit = new Set(active.map((u) => u.vehicle?.id).filter((x): x is number => x != null))
  const pending = new Set(all.filter((u) => /pending/i.test(u.contract_state)).map((u) => u.vehicle?.id))
  // last invoice: the subscription lines per vehicle (once-off hardware is left out); without a description every line counts
  const subs = billedLines.some(isSubscription) ? billedLines.filter(isSubscription) : billedLines
  const billed = new Map<string, number>(); const partMonth = new Set<string>()
  for (const l of subs) {
    const v = vehicles.find((x) => x.id === l.vehicle_id) ?? matchVehicle(index, l.reg ?? ''); const k = v ? `v${v.id}` : normReg(l.reg)
    billed.set(k, round2((billed.get(k) ?? 0) + Number(l.total)))
    if (/pro ?rata/i.test(l.description ?? '')) partMonth.add(k)   // a first, part month: on the invoice, but not a fee to compare
  }
  const billedFor = (u: UnitV) => billed.get(u.vehicle ? `v${u.vehicle.id}` : normReg(u.reg))
  // a vehicle with a main unit and a backup tag is billed once: compare the vehicle's units together
  const feeOf = new Map<string, number>(); for (const u of paid) { const k = u.vehicle ? `v${u.vehicle.id}` : normReg(u.reg); feeOf.set(k, round2((feeOf.get(k) ?? 0) + (u.subscription ?? 0))) }
  const seen = new Set<string>(); const feeDiffers: { u: UnitV; billed: number; fee: number }[] = []; const unbilled: UnitV[] = []
  if (billedLines.length) for (const u of paid) {
    const k = u.vehicle ? `v${u.vehicle.id}` : normReg(u.reg); const b = billedFor(u)
    if (b == null) unbilled.push(u)
    else if (!seen.has(k) && !partMonth.has(k) && Math.abs(b - (feeOf.get(k) ?? 0)) > 1) feeDiffers.push({ u, billed: b, fee: feeOf.get(k) ?? 0 })
    seen.add(k)
  }
  return {
    active,
    gone: active.filter((u) => u.vehicle && !u.vehicle.active),
    unknown: paid.filter((u) => !u.vehicle),
    noUnit: vehicles.filter((v) => v.active && !withUnit.has(v.id)).map((vehicle) => ({ vehicle, pending: pending.has(vehicle.id) })),
    attention: active.filter((u) => u.vehicle?.active && u.health_status && u.health_status !== 'Healthy' && !isBackupTag(u)),
    feeDiffers, unbilled, billedPeriod: billedLines[0]?.period ?? null,
    monthly: round2(paid.reduce((t, u) => t + (u.subscription ?? 0), 0)),
  }
}

// ---------------------------------------------------------------------------- emergency contacts
export interface ContactSummary { name: string; units: number; first: number; staff: 'active' | 'left' | 'unknown' }
const nameTokens = (v: string) => normKey(v).replace(/[^a-z\s]/g, ' ').split(/\s+/).filter((t) => t && !['mr', 'mrs', 'ms', 'mnr', 'mev', 'dr'].includes(t))
/** Is this contact a person on the staff list? Matched on the surname plus the first name or its initial. */
function staffStatus(name: string, staff: Staff[]): ContactSummary['staff'] {
  const t = nameTokens(name); if (t.length < 2) return 'unknown'
  const surname = t[t.length - 1], first = t[0]
  const hits = staff.filter((p) => { const pt = nameTokens(p.full_name); return pt.includes(surname) && pt.some((x) => x !== surname && (first.length <= 2 ? x.startsWith(first[0]) : x === first || (x.length <= 2 && first.startsWith(x[0])))) })
  return hits.some((p) => p.status === 'active') ? 'active' : hits.length ? 'left' : 'unknown'
}
/** One line per person Cartrack would phone, with how many units they are a contact on and whether they are still on the staff list. */
export function contactSummary(contacts: ContactRow[], staff: Staff[]): ContactSummary[] {
  const people = staff.filter((p) => p.kind === 'person')
  const by = new Map<string, ContactSummary>()
  for (const c of contacts) {
    const key = nameTokens(c.name).join(' ') || normKey(c.name)
    const e = by.get(key) ?? { name: c.name, units: 0, first: 0, staff: staffStatus(c.name, people) }
    e.units++; if (c.position === 1) e.first++
    by.set(key, e)
  }
  return [...by.values()].sort((a, b) => (a.staff === 'active' ? 1 : 0) - (b.staff === 'active' ? 1 : 0) || b.units - a.units)
}
