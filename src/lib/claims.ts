import type { InsuranceClaim, InsuranceClaimItem } from './types'
import { fmtDate, money } from './format'

// Insurance claims: the fixed lists, deadlines, excess rules and broker mail text behind the Insurance claims page.
// The checklist lines themselves are created by the database (fleet_claim_seed_items, migration 050).

export const TYPES: [InsuranceClaim['incident_type'], string][] = [['accident', 'Accident'], ['hijacking', 'Hijacking'], ['theft', 'Theft'], ['break_in', 'Break-in'], ['windscreen', 'Windscreen / glass'], ['third_party', 'Third party'], ['stock_in_transit', 'Stock in transit'], ['equipment', 'Equipment / copier'], ['other', 'Other']]
export const STATUSES: [InsuranceClaim['status'], string][] = [['reported', 'Reported by branch'], ['documents_outstanding', 'Documents outstanding'], ['registered', 'Registered with insurer'], ['assessment', 'Assessment'], ['approved', 'Approved'], ['in_repair', 'In repair'], ['write_off', 'Write-off'], ['settled', 'Settled'], ['not_claimed', 'Below excess – not claimed'], ['rejected', 'Rejected'], ['withdrawn', 'Withdrawn']]
export const CLOSED: InsuranceClaim['status'][] = ['settled', 'not_claimed', 'rejected', 'withdrawn']
export const GROUPS: [InsuranceClaimItem['grp'], string, string][] = [
  ['report', '1. Report – first 24 hours', 'Branch manager'],
  ['photos', '2. Photos the insurer asks for', 'Branch manager'],
  ['documents', '3. Lodge and drive the claim', 'Claims owner'],
  ['write_off', '4. Write-off pack', 'The insurer pays only when every line is in'],
  ['close_out', '5. Close out', 'Claims owner'],
]
export const label = (list: [string, string][], v: string) => list.find((x) => x[0] === v)?.[1] ?? v
export const statusTone = (s: InsuranceClaim['status']) => (s === 'settled' ? 'green' : s === 'rejected' ? 'red' : s === 'withdrawn' || s === 'not_claimed' ? 'slate' : s === 'documents_outstanding' || s === 'reported' ? 'amber' : s === 'write_off' ? 'pink' : s === 'approved' || s === 'in_repair' ? 'teal' : 'purple') as 'green' | 'red' | 'slate' | 'amber' | 'teal' | 'purple' | 'pink'
export const today = () => new Date().toISOString().slice(0, 10)
export const daysBetween = (from: string | null, to?: string | null) => (from ? Math.round(((to ? new Date(to) : new Date(today())).getTime() - new Date(from.slice(0, 10)).getTime()) / 86400000) : null)
const addDays = (iso: string, n: number) => { const d = new Date(iso.slice(0, 10)); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10) }

/** The steps a claim moves through, and how far this one is. */
export const STAGES = ['Reported', 'Lodged', 'Registered', 'Assessed', 'Approved', 'Repair / write-off', 'Paid']
export function stageOf(c: InsuranceClaim): number {
  switch (c.status) {
    case 'settled': return 6
    case 'in_repair': case 'write_off': return 5
    case 'approved': return 4
    case 'assessment': return 3
    case 'registered': return 2
    default: return c.claim_no ? 2 : c.reported_insurer ? 1 : 0
  }
}

export const BROKER_MAIL = 'claims@asi.co.za'
export const INCIDENT_CENTRE = 'ONE incident centre 0861 000 286 / 087 066 0286'
/** The broker's rule: a claim must be reported within 30 days of the date of loss. */
export const REPORT_DAYS = 30
export const policyFor = (incidentDate: string) => (incidentDate < '2026-11-01' ? 'COMM/806363' : 'ONEC/1294647')

/** The 30-day window to lodge with the broker. */
export function lodgeDeadline(c: InsuranceClaim) {
  const due = addDays(c.incident_date, REPORT_DAYS)
  const lodged = c.reported_insurer
  return { due, lodged: !!lodged, daysLeft: daysBetween(today(), due) ?? 0, late: lodged ? lodged > due : today() > due, daysTaken: lodged ? daysBetween(c.incident_date, lodged) : null }
}

/** Vehicles the schedule gives a higher minimum own-damage excess. */
const HIGH_EXCESS = ['KX38YXGP', 'LD08JBGP', 'NG70JPGP']
/** The excess the policy schedule sets for this kind of claim, and an estimate when there is an amount to work on. */
export function excessGuide(c: InsuranceClaim, registration?: string | null) {
  const basis = Number(c.authorised_amount ?? c.quote_amount ?? 0) || null
  const night = (() => { const h = Number((c.incident_time ?? '').slice(0, 2)); return c.incident_time ? h >= 23 || h < 4 : false })()
  let pct = 0, min = 0, rule: string; const extra: string[] = []
  switch (c.incident_type) {
    case 'accident': case 'break_in':
      pct = 5; min = registration && HIGH_EXCESS.includes(registration) ? 5000 : 3000; rule = `5% of the claim, minimum R ${money(min)}`
      if (night) { pct += 5; extra.push('+5% because it happened between 23:00 and 04:00') }
      extra.push('+5% if no other vehicle was involved; +5% if the driver is under 25 or over 75'); break
    case 'hijacking': case 'theft':
      pct = 10; min = 5000; rule = `10% of the claim, minimum R ${money(5000)} – nil when the tracker was working, so ask for the waiver`
      if (night) { pct += 5; extra.push('+5% because it happened between 23:00 and 04:00') } break
    case 'windscreen': pct = 25; min = 350; rule = `25%, minimum R ${money(350)} – nil if the glass is repaired, or replaced through the ONE incident centre`; break
    case 'third_party': min = 2500; rule = `flat R ${money(2500)}, invoiced by the insurer`; break
    default: rule = 'see the policy schedule for this section'
  }
  const estimate = basis && (pct || min) ? Math.max(min, Math.round(basis * pct) / 100) : min || null
  const belowExcess = !!basis && ['accident', 'break_in', 'windscreen'].includes(c.incident_type) && basis <= min
  return { rule, extra, estimate, belowExcess, basis, min }
}

/** What the incident cost us once the insurer has paid: the final bill less the payment, else the excess. */
export function ourCost(c: InsuranceClaim): number | null {
  if (c.invoice_amount != null && c.settlement_amount != null) return Math.round((Number(c.invoice_amount) - Number(c.settlement_amount)) * 100) / 100
  if (c.status === 'not_claimed') return c.invoice_amount != null ? Number(c.invoice_amount) : c.quote_amount != null ? Number(c.quote_amount) : null
  return c.excess_amount != null ? Number(c.excess_amount) : null
}

export const itemsOf = (c: InsuranceClaim) => [...(c.fleet_insurance_claim_items ?? [])].sort((a, b) => a.sort - b.sort || a.id - b.id)
/** Required checklist lines still open, for the stages the claim has reached (close-out only counts once the claim is approved). */
export function openItems(c: InsuranceClaim) {
  const late = stageOf(c) >= 4 || CLOSED.includes(c.status)
  return itemsOf(c).filter((i) => i.required && i.status === 'needed' && (i.grp !== 'close_out' || late))
}
export const progress = (c: InsuranceClaim) => { const req = itemsOf(c).filter((i) => i.required && i.status !== 'na'); return { done: req.filter((i) => i.status === 'received').length, total: req.length } }

/** File name for an upload against a checklist line: "<REG> <incident date> <what it is>". */
export function fileBase(c: InsuranceClaim, registration: string | null | undefined, item: InsuranceClaimItem) {
  const what = item.file_label || item.label.split(/[:(,]/)[0].trim().slice(0, 40)
  return `${registration || (c.asset_desc ?? 'Claim').slice(0, 20)} ${c.incident_date} ${what}`.replace(/[\\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim()
}

/** Opens a mail to the broker's claims mailbox in the person's own mail program: to lodge the claim, or to send what was outstanding. */
export function brokerMailto(c: InsuranceClaim, what: string, to = BROKER_MAIL) {
  const items = itemsOf(c); const have = items.filter((i) => i.status === 'received' && i.kind !== 'action' && i.grp !== 'close_out')
  const need = openItems(c).filter((i) => i.grp !== 'close_out' && !['lodged', 'claim_number', 'authorisation', 'wo_letter'].includes(i.code))
  const policy = c.policy_no || policyFor(c.incident_date)
  const subject = `${c.claim_no ? c.claim_no : `New claim - policy ${policy}`} - ${what} - ${label(TYPES, c.incident_type)} - date of loss ${fmtDate(c.incident_date)}`
  const lines = [
    'Good day', '',
    c.claim_no ? `Please find attached the documents for claim ${c.claim_no} (policy ${policy}).` : `Please register a claim under policy ${policy} and send us the claim number.`, '',
    `Vehicle / item: ${what}`,
    `Date of loss: ${fmtDate(c.incident_date)}${c.incident_time ? ` at ${c.incident_time}` : ''}`,
    c.location ? `Place: ${c.location}` : '', c.driver_name ? `Driver: ${c.driver_name}` : '',
    c.police_station || c.police_case_no ? `Police: ${[c.police_station, c.police_case_no].filter(Boolean).join(', ')}` : '',
    c.description ? `What happened: ${c.description}` : '', c.damage ? `Damage: ${c.damage}` : '', c.inspect_at ? `Where it can be inspected: ${c.inspect_at}` : '', '',
    have.length ? `Attached:\n${have.map((i) => `- ${i.file_label || i.label}`).join('\n')}` : '',
    need.length ? `\nTo follow:\n${need.map((i) => `- ${i.file_label || i.label}`).join('\n')}` : '', '',
    'Kind regards,', '',
  ].filter((l, i, a) => l !== '' || a[i - 1] !== '')
  return `mailto:${to}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(lines.join('\n'))}`
}
