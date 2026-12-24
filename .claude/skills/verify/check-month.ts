// Fleet verify: checks one or more months' figures with the app's own journal engine. READ ONLY.
//   node --experimental-strip-types --import ./scripts/ts-loader.mjs .claude/skills/verify/check-month.ts [YYYY-MM ...] [--detail]
// Default month = last month. Run from the repo root (needs scripts/.env). --detail prints the full warnings, which can
// hold staff names: for reading on this PC only, never for a commit, an artifact or a web page.
import fs from 'node:fs'
import { createClient } from '@supabase/supabase-js'
import { avisJournal, cellphoneJournal, claimsJournal, deductionsJournal, firstAutoJournal, insuranceJournal, maintenanceJournal, provisionJournal, trackingJournal, UNDECIDED, type Ctx, type JournalResult } from '../../../src/lib/journal'
import { normReg } from '../../../src/lib/match'

const env: Record<string, string> = {}
for (const l of fs.readFileSync('scripts/.env', 'utf8').split(/\r?\n/)) { const m = l.match(/^([A-Z_]+)\s*=\s*(.+)$/); if (m) env[m[1]] = m[2].trim() }

/** The service key can write, so every request that is not a plain read is refused here. */
const readOnlyFetch: typeof fetch = (input, init) => {
  const method = (init?.method ?? 'GET').toUpperCase()
  if (method !== 'GET' && method !== 'HEAD') throw new Error(`verify is read-only: ${method} refused`)
  return fetch(input, init)
}
const sb = createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false }, global: { fetch: readOnlyFetch } })

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row = Record<string, any>
async function all(table: string, eq: Row = {}, order = 'id'): Promise<Row[]> {
  const out: Row[] = []
  for (let from = 0; ; from += 1000) {
    let q = sb.from(table).select('*'); for (const [k, v] of Object.entries(eq)) q = q.eq(k, v)
    const { data, error } = await q.order(order).range(from, from + 999)
    if (error) throw new Error(`${table}: ${error.message}`)
    out.push(...(data ?? [])); if (!data || data.length < 1000) return out
  }
}

const TOL = 0.05
const cents = (n: number) => Math.round(n * 100) / 100
const sum = (rows: Row[], key: string) => cents(rows.reduce((s, r) => s + Number(r[key] ?? 0), 0))
const R = (n: number) => `R ${n.toLocaleString('en-ZA', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
const detail = process.argv.includes('--detail')
let periods = process.argv.slice(2).filter((a) => !a.startsWith('--'))
if (periods.some((p) => !/^\d{4}-(0[1-9]|1[0-2])$/.test(p))) { console.error('usage: check-month.ts [YYYY-MM ...] [--detail]'); process.exit(2) }
if (!periods.length) { const d = new Date(); const p = new Date(d.getFullYear(), d.getMonth() - 1, 1); periods = [`${p.getFullYear()}-${String(p.getMonth() + 1).padStart(2, '0')}`] }

const tally = { PASS: 0, FAIL: 0, CHECK: 0 }
function say(level: keyof typeof tally, what: string, note = '') { tally[level]++; console.log(`${level.padEnd(5)} ${what}${note ? ` | ${note}` : ''}`) }

const [branches, vehicles, employees, cards, glmap, settings, allocations, decisions] = await Promise.all([
  all('fleet_branches'), all('fleet_vehicles'), all('fleet_employees'), all('fleet_cards'), all('fleet_gl_map'),
  all('fleet_settings', {}, 'key'), all('fleet_allocations', {}, 'effective_from'), all('fleet_reg_decisions', {}, 'registration'),
])
const ctx = { branches, vehicles, employees, cards, glmap, settings, allocations,
  notOurs: new Set(decisions.filter((d) => d.decision === 'not_ours').map((d) => normReg(d.registration))) } as unknown as Ctx

/** Debits = credits, every line has a real account and branch, nothing waits for a decision. */
function checkJournal(name: string, r: JournalResult, statement: number | null) {
  const dr = sum(r.lines, 'debit'); const cr = sum(r.lines, 'credit')
  say(Math.abs(dr - cr) <= 0.01 ? 'PASS' : 'FAIL', `${name}: journal balances`, `Dr ${R(dr)} / Cr ${R(cr)}`)
  if (statement != null) {
    const creditor = r.lines[r.lines.length - 1]; const net = cents(Number(creditor?.credit ?? 0) - Number(creditor?.debit ?? 0))
    say(Math.abs(net - statement) <= TOL ? 'PASS' : 'FAIL', `${name}: creditor line = supplier total`, `${R(net)} vs ${R(statement)}`)
  }
  const unmapped = r.lines.filter((l) => l.gl_account === 'UNMAPPED' || /_ACCOUNT$/i.test(l.gl_account)).length
  if (unmapped) say('FAIL', `${name}: ${unmapped} line(s) have no GL account`)
  const noBranch = r.lines.filter((l) => !l.branch_code).length
  if (noBranch) say('FAIL', `${name}: ${noBranch} line(s) have no branch`)
  const open = r.lines.filter((l) => l.branch_code === UNDECIDED).length
  if (r.blockers.length || open) say('CHECK', `${name}: ${open} line(s) need a decision before this journal can be saved`, detail ? r.blockers.join(' ') : 'run with --detail')
  if (r.warnings.length) { say('CHECK', `${name}: ${r.warnings.length} warning(s) shown in the app`, detail ? '' : 'run with --detail'); if (detail) r.warnings.forEach((w) => console.log(`        - ${w}`)) }
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const asLines = (rows: Row[]) => rows as any

for (const period of periods) {
  console.log(`\n=== ${period} ===`)
  const [imports, journals, recons] = await Promise.all([all('fleet_imports', { period }), all('fleet_journals', { period }), all('fleet_recons', { period })])
  const [fa, maint, avis, ins, trk, cell, claims, ded] = await Promise.all(
    ['fleet_fa_lines', 'fleet_maint_lines', 'fleet_avis_lines', 'fleet_insurance_lines', 'fleet_tracking_lines', 'fleet_cell_bill_lines', 'fleet_claims', 'fleet_deductions'].map((t) => all(t, { period })))
  const built = new Map<string, JournalResult>()

  const insTotal = cents(sum(ins, 'premium') + sum(ins, 'vat'))
  const groups: { key: string; label: string; rows: Row[]; total: number; imports: Row[]; build: () => JournalResult }[] = [
    { key: 'first_auto', label: 'First Auto', rows: fa, total: sum(fa, 'grand_total'), imports: imports.filter((i) => i.source === 'first_auto'), build: () => firstAutoJournal(ctx, period, asLines(fa)) },
    { key: 'fa_maintenance', label: 'FA Maintenance', rows: maint, total: sum(maint, 'total'), imports: imports.filter((i) => i.source === 'fa_maintenance'), build: () => maintenanceJournal(ctx, period, asLines(maint)) },
    { key: 'avis', label: 'Avis', rows: avis, total: sum(avis, 'amount_due'), imports: imports.filter((i) => i.source === 'avis'), build: () => avisJournal(ctx, period, asLines(avis)) },
    { key: 'insurance', label: 'Insurance', rows: ins, total: insTotal, imports: imports.filter((i) => i.source === 'insurance'), build: () => insuranceJournal(ctx, period, asLines(ins)) },
  ]
  for (const provider of [...new Set([...trk.map((t) => t.provider as string), ...imports.filter((i) => i.source === 'tracking').map((i) => i.provider as string)])]) {
    const rows = trk.filter((t) => t.provider === provider)
    groups.push({ key: `tracking:${provider}`, label: `Tracking ${provider}`, rows, total: sum(rows, 'total'), imports: imports.filter((i) => i.source === 'tracking' && i.provider === provider), build: () => trackingJournal(ctx, period, provider, asLines(rows)) })
  }
  const contracts = cell.length ? await all('fleet_cell_contracts') : []; const staff = cell.length ? await all('fleet_staff') : []
  groups.push({ key: 'cellphone', label: 'Vodacom', rows: cell, total: sum(cell, 'total'), imports: imports.filter((i) => i.source === 'vodacom'), build: () => cellphoneJournal(ctx, period, asLines(cell), asLines(contracts), new Map(staff.map((s) => [s.id as number, s.full_name as string]))) })

  const missing: string[] = []
  for (const g of groups) {
    if (!g.rows.length && !g.imports.length) { missing.push(g.label); continue }
    const imported = sum(g.imports, 'total_amount'); const count = g.imports.reduce((s, i) => s + Number(i.row_count), 0)
    say(Math.abs(g.total - imported) <= TOL ? 'PASS' : 'FAIL', `${g.label}: saved lines add up to the imported statement`, `${g.rows.length} lines ${R(g.total)} vs ${R(imported)}`)
    if (count !== g.rows.length) say('CHECK', `${g.label}: line count differs from the import record`, `${g.rows.length} vs ${count}`)
    // the amount Herman keyed in from the debit order (maintenance has one combined line on the Recon tab)
    if (g.key !== 'cellphone') {
      const actuals = g.key === 'fa_maintenance' ? recons.filter((r) => r.key === 'fa_maintenance').map((r) => r.actual) : g.imports.map((i) => i.control_amount)
      if (!actuals.length || actuals.some((a) => a == null)) say('CHECK', `${g.label}: debit order amount not entered on Recon yet`)
      else { const paid = cents(actuals.reduce((s, a) => s + Number(a), 0)); say(Math.abs(paid - imported) <= TOL ? 'PASS' : 'FAIL', `${g.label}: statement = debit order`, `${R(imported)} vs ${R(paid)}`) }
    }
    const r = g.build(); built.set(g.key, r); checkJournal(g.label, r, g.total)
  }
  // this month's own claims only: the Journals screen also adds late claims, so saved totals are not compared for these two
  if (claims.length) { checkJournal('Travel claims', claimsJournal(ctx, period, asLines(claims)), null); checkJournal('Maintenance accrual', provisionJournal(ctx, period, asLines(claims)), null) } else missing.push('Travel claims')
  if (ded.length) { const r = deductionsJournal(ctx, period, asLines(ded)); built.set('deductions', r); checkJournal('Salary recoveries', r, null) } else missing.push('Salary recoveries')
  if (missing.length) console.log(`info  nothing loaded for: ${missing.join(', ')}`)

  const seen = new Map<string, number>()
  for (const j of journals) {
    const key = j.source === 'tracking' ? `tracking:${j.provider}` : j.source as string; seen.set(key, (seen.get(key) ?? 0) + 1)
    const lines = await all('fleet_journal_lines', { journal_id: j.id }); const dr = sum(lines, 'debit'); const cr = sum(lines, 'credit')
    say(lines.length && Math.abs(dr - cr) <= 0.01 && Math.abs(dr - Number(j.total_debit)) <= 0.01 ? 'PASS' : 'FAIL', `Saved ${key} journal (${j.status}) balances`, `${lines.length} lines, Dr ${R(dr)} / Cr ${R(cr)}`)
    const now = built.get(key)
    if (now && Math.abs(sum(now.lines, 'debit') - dr) > TOL) say('CHECK', `Saved ${key} journal differs from what the app builds today`, `${R(dr)} saved, ${R(sum(now.lines, 'debit'))} now`)
  }
  for (const [k, n] of seen) if (n > 1) say('CHECK', `${n} saved journals for ${k}: make sure only one is posted`)
}
console.log(`\n${tally.PASS} passed, ${tally.FAIL} failed, ${tally.CHECK} to look at`)
process.exitCode = tally.FAIL ? 1 : 0
