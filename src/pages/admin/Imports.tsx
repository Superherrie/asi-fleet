import { useCallback, useEffect, useMemo, useState } from 'react'
import { pdfTextLines } from '../../lib/pdfText'
import { detectProvider, parseCartrackLines, parseTrackerLines, type TrackingPdfParse } from '../../lib/trackingPdf'
import { NavLink, Navigate, Route, Routes } from 'react-router-dom'
import { supabase } from '../../lib/supabase'
import { useMasters, type Masters } from '../../hooks/useMasters'
import { parseAvis, parseFirstAuto, parseInsurance, parseOpeningBalances, parseTracking, parseTravelLogWorkbook, parseVodacomBill, readWorkbook, sheetRows, type AvisRow, type FaRow, type InsuranceRow, type OpeningRow, type TrackingRow, type TravelLogParse, type VodacomRow } from '../../lib/parsers'
import { empNoFromDriver, employeeByEmpNo, employeeByName, normKey, normReg, parseFaNameCode, vehicleIndex } from '../../lib/match'
import { parseMaintenanceRows, isMaintenanceWork, type MaintParse, type MaintRow } from '../../lib/maintenance'
import { cardDeducts, maintenanceToAccrual } from '../../lib/rules'
import { currentPeriod, money, msisdnKey, num, periodLabel, prevPeriod, round2 } from '../../lib/format'
import { PasswordError } from '../../lib/ooxmlDecrypt'
import { Page, Card, Button, PeriodPicker, FileDrop, Table, Td, Money, Alert, Badge, Input, Field, Select, Spinner, Stat } from '../../components/ui'
import type { ReactNode } from 'react'

/** What to drop: exact file name pattern, where it comes from, what it must contain and what the import does with it. */
function SourceGuide({ file, from, needs, does, avoid }: { file: ReactNode; from: ReactNode; needs: ReactNode; does: ReactNode; avoid?: ReactNode }) {
  const dt = 'font-semibold text-slate-500 whitespace-nowrap'
  return (
    <div className="rounded-lg border border-slate-200 bg-slate-50 px-4 py-3 text-xs text-slate-700">
      <dl className="grid grid-cols-[6.5rem_1fr] gap-x-3 gap-y-1.5">
        <dt className={dt}>File</dt><dd>{file}</dd>
        <dt className={dt}>Comes from</dt><dd>{from}</dd>
        <dt className={dt}>Must contain</dt><dd>{needs}</dd>
        <dt className={dt}>What happens</dt><dd>{does}</dd>
        {avoid && <><dt className={dt}>Not this</dt><dd>{avoid}</dd></>}
      </dl>
    </div>
  )
}
/** Shown above an import preview when the file carries registrations that are not on the fleet master: nothing is allocated automatically. */
function NewRegsOnFile({ regs }: { regs: string[] }) {
  const u = [...new Set(regs.filter(Boolean))]; if (!u.length) return null
  return <div className="mb-2"><Alert tone="red"><b>{u.length} new registration{u.length > 1 ? 's' : ''} on this file:</b> {u.join(', ')}. {u.length > 1 ? 'They are' : 'It is'} not on the fleet master. After the import, decide each under Fleet → New registrations (add it with its branch and category, or mark it not ours) — nothing is allocated automatically, and the journal cannot be saved until then.</Alert></div>
}
const F = ({ children }: { children: ReactNode }) =><code className="rounded bg-white px-1 py-0.5 font-mono text-[11px] text-slate-900 ring-1 ring-slate-200">{children}</code>
import type { Category, Import } from '../../lib/types'

const tab = ({ isActive }: { isActive: boolean }) => `rounded-md px-3 py-1.5 text-sm font-medium ${isActive ? 'bg-brand-purple text-white' : 'text-slate-600 hover:bg-brand-card'}`

export default function Imports() {
  const m = useMasters()
  const [period, setPeriod] = useState(prevPeriod(currentPeriod()))
  return (
    <Page title="Imports" subtitle="Load the month's source files. Each import replaces any earlier import of the same source and month." actions={<PeriodPicker value={period} onChange={setPeriod} />}>
      <nav className="mb-4 flex flex-wrap gap-1 border-b border-brand-hairline pb-2">
        <NavLink to="/imports/first-auto" className={tab}>First Auto</NavLink><NavLink to="/imports/maintenance" className={tab}>FA Maintenance</NavLink><NavLink to="/imports/avis" className={tab}>Avis</NavLink><NavLink to="/imports/insurance" className={tab}>Insurance</NavLink>
        <NavLink to="/imports/tracking" className={tab}>Tracking</NavLink><NavLink to="/imports/vodacom" className={tab}>Vodacom</NavLink>
        <NavLink to="/fleet/tracker" className="ml-auto rounded-md px-3 py-1.5 text-sm font-medium text-brand-purple hover:bg-brand-card" title="Cartrack's monthly health-report workbooks are loaded under Fleet → Tracker health (they are a snapshot, not a month's cost)">Cartrack health report →</NavLink>
      </nav>
      <ReconHint period={period} />
      {m.loading ? <Spinner /> : (
        <Routes>
          <Route index element={<Navigate to="first-auto" replace />} />
          <Route path="first-auto" element={<FirstAutoImport m={m} period={period} />} />
          <Route path="maintenance" element={<MaintenanceImport m={m} period={period} />} />
          <Route path="avis" element={<AvisImport m={m} period={period} />} />
          <Route path="insurance" element={<InsuranceImport m={m} period={period} />} />
          <Route path="tracking" element={<TrackingImport m={m} period={period} />} />
          <Route path="vodacom" element={<VodacomImport m={m} period={period} />} />
        </Routes>
      )}
    </Page>
  )
}

const SOURCE_LABEL: Record<string, string> = { first_auto: 'First Auto', fa_maintenance: 'FA Maintenance', avis: 'Avis', insurance: 'Insurance', tracking: 'Tracking', vodacom: 'Vodacom', travel_log: 'Travel logs', accrual_opening: 'Accrual opening' }

const IMPORT_SOURCES = ['first_auto', 'fa_maintenance', 'avis', 'insurance', 'tracking', 'vodacom']
/** Sources with no statement balance check on the Reconciliation tab. */
const NO_BALANCE_CHECK = ['fa_maintenance', 'vodacom']

/** What has already been loaded for the month: one line per imported file with its lines, total, who loaded it and when, plus the balance-check status and a link to the Reconciliation tab. */
function ReconHint({ period }: { period: string }) {
  const [imports, setImports] = useState<(Import & { imported_by?: string | null })[]>([]); const [names, setNames] = useState<Record<string, string>>({})
  const load = useCallback(() => supabase.from('fleet_imports').select('*').eq('period', period).in('source', IMPORT_SOURCES).order('imported_at').then(({ data }) => setImports((data ?? []) as Import[])), [period])
  useEffect(() => { void load() }, [load])
  useEffect(() => { const h = () => void load(); window.addEventListener('fleet-imported', h); return () => window.removeEventListener('fleet-imported', h) }, [load])
  useEffect(() => { void supabase.from('fleet_profiles').select('user_id,full_name,email').then(({ data }) => setNames(Object.fromEntries((data ?? []).map((p: { user_id: string; full_name: string; email: string }) => [p.user_id, p.full_name || p.email])))) }, [])
  const missing = IMPORT_SOURCES.filter((s) => !imports.some((i) => i.source === s)).map((s) => SOURCE_LABEL[s])
  if (!imports.length) return <div className="mb-4 rounded-md border border-dashed border-slate-300 bg-white px-3 py-2 text-sm text-slate-500">Nothing has been imported for {periodLabel(period)} yet.</div>
  const unreconciled = (i: Import) => !NO_BALANCE_CHECK.includes(i.source) && (i.control_amount == null || Math.abs(Number(i.control_amount) - Number(i.total_amount)) > 0.05)
  const open = imports.filter(unreconciled).length
  const when = (iso: string) => new Date(iso).toLocaleString('en-ZA', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })
  return (
    <div className="mb-4">
      <Card title={`Already imported for ${periodLabel(period)}`} actions={<div className="flex items-center gap-3 text-sm">{open ? <Badge tone="amber">{open} still to reconcile</Badge> : <Badge tone="green">all reconciled</Badge>}<NavLink to="/recon" className="text-brand-purple hover:underline">Open Reconciliation →</NavLink></div>}>
        <Table head={['Source', 'File', 'Lines', 'Total', 'Imported', 'By', 'Balance check']}>
          {imports.map((i) => (
            <tr key={i.id}>
              <Td className="whitespace-nowrap font-medium">{SOURCE_LABEL[i.source] ?? i.source}{i.provider && i.source !== 'fa_maintenance' ? ` · ${i.provider}` : ''}</Td>
              <Td className="break-all">{(i.file_name ?? '').split(', ').filter(Boolean).map((n) => <div key={n}>{n}</div>)}{!i.file_name && <span className="text-slate-400">file name not recorded</span>}{i.source === 'fa_maintenance' && i.provider && <div className="text-xs text-slate-500">Invoice{i.provider.includes(',') ? 's' : ''} {i.provider.split(',').join(', ')}</div>}</Td>
              <Td num>{i.row_count}</Td>
              <Td num><Money v={Number(i.total_amount)} /></Td>
              <Td className="whitespace-nowrap">{when(i.imported_at)}</Td>
              <Td className="whitespace-nowrap">{(i.imported_by && names[i.imported_by]) || <span className="text-slate-400">loaded by script</span>}</Td>
              <Td>{NO_BALANCE_CHECK.includes(i.source) ? <span className="text-slate-400">n/a</span> : unreconciled(i) ? <Badge tone="amber">{i.control_amount == null ? 'not reconciled' : 'differs from statement'}</Badge> : <Badge tone="green">reconciled</Badge>}</Td>
            </tr>
          ))}
        </Table>
        {missing.length > 0 && <p className="mt-2 text-xs text-amber-700">Not imported yet for this month: {missing.join(', ')}.</p>}
        <p className="mt-1 text-xs text-slate-500">Importing a file again for the same source and month replaces the one listed here.</p>
      </Card>
    </div>
  )
}

/** delete an earlier import of the same key, create the new import row, return its id */
async function replaceImport(source: string, period: string, provider: string | null, fileName: string, rowCount: number, total: number) {
  let q = supabase.from('fleet_imports').delete().eq('source', source).eq('period', period)
  q = provider == null ? q.is('provider', null) : q.eq('provider', provider)
  const { error: dErr } = await q; if (dErr) throw dErr
  const user = (await supabase.auth.getUser()).data.user
  const { data, error } = await supabase.from('fleet_imports').insert({ source, period, provider, file_name: fileName, row_count: rowCount, total_amount: round2(total), imported_by: user?.id }).select('id').single()
  if (error) throw error
  setTimeout(() => window.dispatchEvent(new Event('fleet-imported')), 300) // refresh the balance-check panel
  return data.id as number
}
async function insertChunked(table: string, rows: object[]) {
  for (let i = 0; i < rows.length; i += 500) { const { error } = await supabase.from(table).insert(rows.slice(i, i + 500)); if (error) throw error }
}
function useStatus() {
  const [msg, setMsg] = useState<{ tone: 'red' | 'green' | 'amber'; text: string } | null>(null)
  const [busy, setBusy] = useState(false)
  return { msg, setMsg, busy, setBusy, run: async (fn: () => Promise<string>) => { setBusy(true); setMsg(null); try { setMsg({ tone: 'green', text: await fn() }) } catch (e) { setMsg({ tone: 'red', text: (e as Error).message }) } finally { setBusy(false) } } }
}

// ---------------------------------------------------------------- First Auto
function FirstAutoImport({ m, period }: { m: Masters; period: string }) {
  const [rows, setRows] = useState<FaRow[] | null>(null); const [file, setFile] = useState(''); const [filePeriod, setFilePeriod] = useState<string | null>(null)
  const st = useStatus()
  const cardKey = useMemo(() => new Map(m.cards.map((c) => [`${c.fa_driver_name.trim().toUpperCase()}|${normReg(c.fa_reg)}`, c])), [m.cards])
  const matched = useMemo(() => (rows ?? []).map((r) => ({ r, card: cardKey.get(`${r.fa_driver_name.toUpperCase()}|${r.fa_reg}`) ?? null })), [rows, cardKey])
  const total = matched.reduce((s, x) => s + x.r.grand_total, 0)
  const newCards = matched.filter((x) => !x.card).length
  const unalloc = matched.filter((x) => x.card?.holder_type === 'unallocated').length

  async function onFile(f: File) {
    st.setMsg(null)
    try { const p = parseFirstAuto(await readWorkbook(f)); setRows(p.rows); setFile(f.name); setFilePeriod(p.period); if (!p.rows.length) st.setMsg({ tone: 'amber', text: 'No statement lines found.' }) }
    catch (e) { st.setMsg({ tone: 'red', text: (e as Error).message }) }
  }
  async function commit() {
    await st.run(async () => {
      // 1. create missing cards (unallocated, but pre-filled from the statement's cost code)
      const vidx = vehicleIndex(m.vehicles); const eidx = employeeByEmpNo(m.employees)
      // rule: reg is a person's private vehicle (card holders' vehicle_reg) → that person's staff card; reg on the fleet master → vehicle card
      // (even when First Auto prints a driver like "1740-STEFANUS KOEN"); else the emp-no prefix → staff card; else unallocated
      const owners = new Map(m.employees.filter((e) => e.vehicle_reg).map((e) => [normReg(e.vehicle_reg), e]))
      const toCreate = matched.filter((x) => !x.card).map(({ r }) => {
        const { category, branchCode } = parseFaNameCode(r.fa_name_code); const branch = branchCode ? m.bm.find(branchCode) : null
        const owner = owners.get(r.fa_reg); const veh = !owner ? vidx.get(r.fa_reg) : null
        const empNo = empNoFromDriver(r.fa_driver_name); const emp = owner ?? (!veh && empNo ? eidx.get(empNo) : null)
        return { fa_driver_name: r.fa_driver_name, fa_reg: r.fa_reg, holder_type: emp ? 'staff' : veh ? 'vehicle' : 'unallocated', employee_id: emp?.id ?? null, vehicle_id: veh?.id ?? null, branch_id: branch?.id ?? emp?.branch_id ?? veh?.branch_id ?? null, category: category ?? emp?.category ?? veh?.category ?? null, notes: `Created from statement ${period}${!emp && !veh ? ` — cost code ${r.fa_name_code}` : ''}` }
      })
      if (toCreate.length) { const { error } = await supabase.from('fleet_cards').upsert(toCreate, { onConflict: 'fa_driver_name,fa_reg' }); if (error) throw error }
      const { data: cards } = await supabase.from('fleet_cards').select('*')
      const ck = new Map((cards ?? []).map((c) => [`${c.fa_driver_name.trim().toUpperCase()}|${normReg(c.fa_reg)}`, c]))
      // 2. import
      const importId = await replaceImport('first_auto', period, null, file, matched.length, total)
      const lines = matched.map(({ r }) => ({ import_id: importId, period, card_id: ck.get(`${r.fa_driver_name.toUpperCase()}|${r.fa_reg}`)?.id ?? null, ...r }))
      await insertChunked('fleet_fa_lines', lines)
      // 3. staff deductions
      // payroll's rule (matches Tracey's sheet to the cent): deduction = fuel + oil excl VAT; repairs/tyres/service on a staff card come out of the person's accrual; toll and fees are company cost
      const { data: saved } = await supabase.from('fleet_fa_lines').select('id,card_id,fuel,oil_excl,repairs_excl,tyres_excl,accident_excl,maint_excl,overhaul_excl,other_excl,fa_driver_name,fa_reg').eq('import_id', importId)
      const user2 = (await supabase.auth.getUser()).data.user
      const ded: object[] = []; const txns: object[] = []
      for (const l of saved ?? []) {
        const c = (cards ?? []).find((x) => x.id === l.card_id); if (!(c?.holder_type === 'staff' && cardDeducts(c, period) && c.employee_id)) continue
        ded.push({ period, employee_id: c.employee_id, card_id: c.id, fa_line_id: l.id, amount: round2(Number(l.fuel) + Number(l.oil_excl)) })
        const maint = round2(Number(l.repairs_excl) + Number(l.tyres_excl) + Number(l.accident_excl) + Number(l.maint_excl) + Number(l.overhaul_excl) + Number(l.other_excl))
        if (maint) txns.push({ employee_id: c.employee_id, txn_date: `${period}-01`, period, kind: 'payout', amount: -maint, description: `Fleet card maintenance ${period} (repairs/tyres/service on own vehicle, excl VAT)`, reference: `${l.fa_driver_name} ${l.fa_reg}`, import_id: importId, created_by: user2?.id })
      }
      await supabase.from('fleet_deductions').delete().eq('period', period)
      if (ded.length) { const { error } = await supabase.from('fleet_deductions').insert(ded); if (error) throw error }
      if (txns.length) await insertChunked('fleet_accrual_txns', txns)
      await m.reload(); setRows(null)
      return `Imported ${lines.length} statement lines (R ${money(total)} = debit order) for ${periodLabel(period)}; ${ded.length} staff deductions (fuel + oil) prepared, ${txns.length} staff-card maintenance lines set off against accruals${toCreate.length ? `; ${toCreate.length} new cards added — allocate them under Fleet → Cards` : ''}.`
    })
  }
  return (
    <div className="space-y-3">
      <SourceGuide
        file={<><F>UsageVAT &lt;Month&gt;.csv</F> — e.g. <F>UsageVAT August.csv</F>. Also accepted: <F>Detailed FA Report 33857 &lt;Month&gt; &lt;Year&gt;.xlsx</F> or the <F>FA &lt;Month&gt; &lt;Year&gt; Combined Statement.xlsx</F> (its maintenance / repairs / tyres columns and Inv Scrutiny fee are skipped — they are the WesBank maintenance invoices, imported under Maintenance).</>}
        from="First Auto (WesBank) fleet-card portal — the month's Usage VAT export, one line per card."
        needs="Monthend Date, Name (cost code), Driver Name, Reg Num, Fuel Mth Sum, Oil / Toll excl VAT + VAT, Fixed Fee, Fee Interest, Fee Magnetic Media, Transaction Fee, Vat Fees Levied, Grand Total, Odo Close / Odo Prev. The month is read from Monthend Date."
        does="Grand Total = the fuel-card debit order (Recon). Staff cards: deduction = fuel + oil excl VAT (Payroll → Deductions). Fuel / oil / toll expensed by branch and category; card fees → bank charges; VAT → input VAT. Odometer span feeds the KM check on travel logs."
        avoid={<><F>&lt;Month&gt; Statement.csv</F> (the Monthly Cost Report) — it has fuel but no fees or VAT, so the grand total will not match the debit order.</>}
      />
      <FileDrop onFile={(f) => void onFile(f)} label="Drop the UsageVAT CSV here (or click to choose)" />
      {st.msg && <Alert tone={st.msg.tone}>{st.msg.text}</Alert>}
      {rows && rows.length > 0 && (
        <Card title={`${file} — ${rows.length} lines · R ${money(total)}`} actions={<Button disabled={st.busy} onClick={() => void commit()}>Import for {periodLabel(period)}</Button>}>
          {filePeriod && filePeriod !== period && <div className="mb-2"><Alert tone="amber">The file says it is for {periodLabel(filePeriod)} but {periodLabel(period)} is selected.</Alert></div>}
          {(newCards > 0 || unalloc > 0) && <div className="mb-2"><Alert tone="amber">{newCards} card{newCards === 1 ? '' : 's'} not seen before will be created; {unalloc} existing card{unalloc === 1 ? '' : 's'} still unallocated. Allocate them under Fleet → Cards before generating the journal.</Alert></div>}
          <Table head={['Cost code', 'Driver / card', 'Reg', 'Holder', 'Fuel', 'Maint.*', 'Toll', 'Fees', 'Grand total', 'km']}>
            {matched.slice(0, 400).map(({ r, card }, i) => (
              <tr key={i} className={!card ? 'bg-amber-50' : card.holder_type === 'unallocated' ? 'bg-red-50' : ''}>
                <Td className="text-xs">{r.fa_name_code}</Td><Td>{r.fa_driver_name}</Td><Td>{r.fa_reg}</Td>
                <Td>{card ? <Badge tone={card.holder_type === 'staff' ? 'purple' : card.holder_type === 'vehicle' ? 'teal' : 'red'}>{card.holder_type}</Badge> : <Badge tone="amber">new</Badge>}</Td>
                <Td num><Money v={r.fuel || null} /></Td><Td num><Money v={r.repairs_excl + r.tyres_excl + r.accident_excl + r.maint_excl + r.overhaul_excl + r.other_excl + r.oil_excl || null} /></Td>
                <Td num><Money v={r.toll_excl || null} /></Td><Td num><Money v={r.fees_excl + r.fees_vat || null} /></Td><Td num className="font-semibold"><Money v={r.grand_total} /></Td><Td num>{num(r.kms)}</Td>
              </tr>
            ))}
          </Table>
          <p className="mt-1 text-xs text-slate-400">* Maintenance = oil, repairs, tyres, accident, maintenance, overhaul, other (excl VAT). {matched.length > 400 && `Showing first 400 of ${matched.length}.`}</p>
        </Card>
      )}
    </div>
  )
}

// ---------------------------------------------------------------- First Auto managed maintenance (CI workbooks)
function MaintenanceImport({ m, period }: { m: Masters; period: string }) {
  const [parsed, setParsed] = useState<{ file: string; p: MaintParse }[]>([]); const st = useStatus()
  const owners = useMemo(() => new Map(m.employees.filter((e) => e.vehicle_reg).map((e) => [normReg(e.vehicle_reg), e])), [m.employees])
  const staffCards = useMemo(() => new Map(m.cards.filter((c) => c.holder_type === 'staff' && c.employee_id).map((c) => [normReg(c.fa_reg), c])), [m.cards])
  const vidx = useMemo(() => vehicleIndex(m.vehicles), [m.vehicles])
  // directors (all staff cards deduct = false): maintenance is company cost, not an accrual utilisation
  const companyCost = useMemo(() => new Set(m.employees.filter((e) => !maintenanceToAccrual(m.cards.filter((c) => c.holder_type === 'staff' && c.employee_id === e.id), period)).map((e) => e.id)), [m.employees, m.cards, period])
  const classify = (r: MaintRow) => {
    const { category, branchCode } = parseFaNameCode(r.cost_centre); const br = branchCode ? m.bm.find(branchCode) : null
    const card = staffCards.get(r.reg) ?? m.cards.find((c) => c.holder_type === 'vehicle' && normReg(c.fa_reg) === r.reg) ?? null
    const emp = owners.get(r.reg) ?? (staffCards.get(r.reg) ? m.employees.find((e) => e.id === staffCards.get(r.reg)!.employee_id) : undefined) ?? null
    const veh = !emp ? vidx.get(r.reg) ?? null : null
    return { employee_id: emp?.id ?? null, vehicle_id: veh?.id ?? null, card_id: card?.id ?? null, branch_id: br?.id ?? emp?.branch_id ?? veh?.branch_id ?? null, category: category ?? emp?.category ?? veh?.category ?? null, emp, veh }
  }
  const lines = useMemo(() => parsed.flatMap(({ p }) => p.rows.map((r) => ({ r, ...classify(r) }))), [parsed]) // eslint-disable-line react-hooks/exhaustive-deps
  const staffWork = lines.filter((l) => l.employee_id && !companyCost.has(l.employee_id) && isMaintenanceWork(l.r.billing_type))
  const unknown = [...new Set(lines.filter((l) => !l.employee_id && !l.vehicle_id).map((l) => l.r.reg))]
  const total = round2(lines.reduce((s, l) => s + l.r.total, 0))
  const filePeriod = parsed.find((x) => x.p.period)?.p.period ?? null
  // password-protected workbooks: the password is typed once, kept in memory for this visit only, and tried on every locked file
  const [pw, setPw] = useState(''); const [locked, setLocked] = useState<File[]>([]); const [pwBusy, setPwBusy] = useState(false)
  async function onFile(f: File, password = pw) {
    st.setMsg(null)
    try {
      const wb = await readWorkbook(f, password); const p = parseMaintenanceRows(sheetRows(wb, wb.SheetNames.includes('Data') ? 'Data' : undefined))
      setParsed((xs) => [...xs.filter((x) => x.file !== f.name), { file: f.name, p }]); setLocked((xs) => xs.filter((x) => x.name !== f.name)); return true
    } catch (e) {
      if (e instanceof PasswordError) { setLocked((xs) => [...xs.filter((x) => x.name !== f.name), f]); st.setMsg({ tone: e.wrong ? 'red' : 'amber', text: `${f.name}: ${e.message}${e.wrong ? '' : ' — type the password below'}.` }) }
      else st.setMsg({ tone: 'red', text: `${f.name}: ${(e as Error).message}` })
      return false
    }
  }
  async function unlock() { setPwBusy(true); try { let ok = 0; for (const f of locked) if (await onFile(f, pw)) ok++; if (ok === locked.length) st.setMsg(null) } finally { setPwBusy(false) } }
  async function commit() {
    await st.run(async () => {
      const invoices = [...new Set(lines.map((l) => l.r.invoice_no))]
      // replace earlier imports of the same invoice(s) (their accrual utilisations go with them)
      const { data: old } = await supabase.from('fleet_maint_lines').select('import_id').in('invoice_no', invoices); const oldImports = [...new Set((old ?? []).map((x) => x.import_id))]
      if (oldImports.length) { await supabase.from('fleet_accrual_txns').delete().in('import_id', oldImports); await supabase.from('fleet_imports').delete().in('id', oldImports) }
      const user = (await supabase.auth.getUser()).data.user
      const { data: imp, error } = await supabase.from('fleet_imports').insert({ source: 'fa_maintenance', period, provider: invoices.join(','), file_name: parsed.map((x) => x.file).join(', '), row_count: lines.length, total_amount: total, imported_by: user?.id, notes: 'First Auto managed-maintenance charge-back' }).select('id').single(); if (error) throw error
      await insertChunked('fleet_maint_lines', lines.map(({ r, employee_id, vehicle_id, card_id, branch_id, category }) => ({ import_id: imp.id, period, ...r, employee_id, vehicle_id, card_id, branch_id, category })))
      const { data: saved } = await supabase.from('fleet_maint_lines').select('id,employee_id,total,supplier,item_desc,invoice_no,order_id,line_id,completion_date,order_date,billing_type').eq('import_id', imp.id)
      const txns = (saved ?? []).filter((l) => l.employee_id && !companyCost.has(l.employee_id) && isMaintenanceWork(l.billing_type)).map((l) => ({ employee_id: l.employee_id, txn_date: l.completion_date ?? l.order_date ?? `${period}-01`, period, kind: 'payout', amount: -Number(l.total), description: `${l.supplier ?? 'Maintenance'} — ${l.item_desc ?? ''}`.slice(0, 200), reference: `${l.invoice_no}/${l.order_id ?? l.line_id}`, import_id: imp.id, maint_line_id: l.id, created_by: user?.id }))
      if (txns.length) await insertChunked('fleet_accrual_txns', txns)
      setTimeout(() => window.dispatchEvent(new Event('fleet-imported')), 300)
      setParsed([]); await m.reload()
      return `Imported ${lines.length} lines (R ${money(total)}) for ${periodLabel(period)}: ${txns.length} lines utilised against ${new Set(txns.map((t) => t.employee_id)).size} people's maintenance accruals (R ${money(-txns.reduce((s, t) => s + t.amount, 0))}).`
    })
  }
  const byEmp = new Map<number, number>(); staffWork.forEach((l) => byEmp.set(l.employee_id!, round2((byEmp.get(l.employee_id!) ?? 0) + l.r.total)))
  return (
    <div className="space-y-3">
      <SourceGuide
        file={<><F>5000006_ASI CONNECT ICS._33857DIV00001_CI000xxxxx.xlsx</F> and <F>…33857DIV00002_CI000xxxxx.xlsx</F> — one per division, drop both (the import combines them into one payment).</>}
        from="WesBank / First Auto Managed Maintenance — the month's consolidated tax invoices (CI numbers), sent with the Debtor Statement."
        needs="Order / line detail: Reg, Driver, Supplier, Billing Type (Charge On, Contract Billing, First Period, MM Interest), Item description, Excl, VAT, Total, order and completion dates."
        does="Total = the maintenance debit order (Recon). Charge On work on a staff member's own vehicle → set off against that person's accrual (incl VAT); company vehicles → maintenance expense + input VAT; contract billing and interest → fees (company cost)."
      />
      <FileDrop multiple onFile={(f) => void onFile(f)} accept=".xlsx,.xls" label="Drop both maintenance invoice workbooks here (together or one after the other)" />
      {locked.length > 0 && (
        <Card title={`Password needed — ${locked.map((f) => f.name).join(', ')}`}>
          <form className="flex flex-wrap items-end gap-2" onSubmit={(e) => { e.preventDefault(); void unlock() }}>
            <Field label="Workbook password" hint="Used in your browser to open the file. It is not saved or sent anywhere."><Input type="password" autoComplete="off" value={pw} onChange={(e) => setPw(e.target.value)} autoFocus /></Field>
            <Button type="submit" disabled={pwBusy || !pw}>{pwBusy ? 'Unlocking…' : 'Unlock'}</Button>
            <Button type="button" variant="ghost" onClick={() => setLocked([])}>Cancel</Button>
          </form>
        </Card>
      )}
      {st.msg && <Alert tone={st.msg.tone}>{st.msg.text}</Alert>}
      {parsed.length === 1 && <Alert tone="amber">Only one workbook is loaded ({parsed[0].file}). First Auto sends two each month, one per division (DIV00001 and DIV00002) — drop the other one too before importing, or import it afterwards on its own.</Alert>}
      {parsed.length > 0 && (
        <Card title={`${parsed.map((x) => x.file).join(' + ')} — ${lines.length} lines · R ${money(total)}`} actions={<><Button variant="ghost" size="sm" onClick={() => setParsed([])}>Clear</Button><Button disabled={st.busy} onClick={() => void commit()}>Import for {periodLabel(period)}</Button></>}>
          {filePeriod && filePeriod !== period && <div className="mb-2"><Alert tone="amber">The invoices are dated {periodLabel(filePeriod)} but {periodLabel(period)} is selected.</Alert></div>}
          {unknown.length > 0 && <div className="mb-2"><Alert tone="red"><b>Not linked to a person or fleet vehicle:</b> {unknown.join(', ')}. Set the person's "Own vehicle" under Fleet → Card holders before importing. Anything still unlinked after the import is flagged under Fleet → New registrations and holds the maintenance journal until it is added to the fleet master or marked not ours.</Alert></div>}
          <div className="mb-3 grid gap-3 sm:grid-cols-3">
            <Stat label="Staff vehicles → accruals" value={`R ${money(staffWork.reduce((s, l) => s + l.r.total, 0))}`} sub={`${byEmp.size} people · incl VAT`} tone="teal" />
            <Stat label="Company vehicles → expense" value={`R ${money(lines.filter((l) => l.vehicle_id && isMaintenanceWork(l.r.billing_type)).reduce((s, l) => s + l.r.excl, 0))}`} sub="excl VAT" tone="purple" />
            <Stat label="Fees & interest" value={`R ${money(lines.filter((l) => !isMaintenanceWork(l.r.billing_type)).reduce((s, l) => s + l.r.excl, 0))}`} sub="company cost, excl VAT" />
          </div>
          <Table head={['Utilised against accrual', 'Amount']}>
            {[...byEmp.entries()].sort((a, b) => b[1] - a[1]).map(([id, v]) => <tr key={id}><Td>{m.employees.find((e) => e.id === id)?.full_name}</Td><Td num><Money v={v} /></Td></tr>)}
          </Table>
          <details className="mt-3"><summary className="cursor-pointer text-sm text-brand-purple">Show all {lines.length} lines</summary>
            <Table head={['Invoice', 'Reg', 'Owner / vehicle', 'Type', 'Supplier', 'Item', 'Excl', 'VAT', 'Total']}>
              {lines.slice(0, 600).map((l, i) => (
                <tr key={i} className={l.employee_id && !companyCost.has(l.employee_id) && isMaintenanceWork(l.r.billing_type) ? 'bg-brand-teal/10' : !l.employee_id && !l.vehicle_id ? 'bg-amber-50' : ''}>
                  <Td className="text-xs">{l.r.invoice_no}</Td><Td>{l.r.reg}</Td><Td className="text-xs">{l.emp ? <Badge tone="teal">{l.emp.full_name}</Badge> : l.veh ? `${l.veh.make ?? ''} ${l.veh.model ?? ''}` : <Badge tone="amber">unknown</Badge>}</Td>
                  <Td className="text-xs">{l.r.billing_type}</Td><Td className="max-w-xs truncate text-xs" title={l.r.supplier ?? ''}>{l.r.supplier}</Td><Td className="max-w-xs truncate text-xs" title={l.r.item_desc ?? ''}>{l.r.item_desc}</Td>
                  <Td num><Money v={l.r.excl} /></Td><Td num><Money v={l.r.vat} /></Td><Td num className="font-semibold"><Money v={l.r.total} /></Td>
                </tr>
              ))}
            </Table>
          </details>
        </Card>
      )}
    </div>
  )
}

// ---------------------------------------------------------------- Avis
function AvisImport({ m, period }: { m: Masters; period: string }) {
  const [rows, setRows] = useState<AvisRow[] | null>(null); const [file, setFile] = useState('')
  const st = useStatus(); const vidx = useMemo(() => vehicleIndex(m.vehicles), [m.vehicles])
  const matched = (rows ?? []).map((r) => ({ r, v: vidx.get(r.reg) ?? null, b: m.bm.find(r.cost_centre_name) }))
  const total = matched.reduce((s, x) => s + x.r.amount_due, 0)
  const offPeriod = matched.filter((x) => x.r.transaction_date && !x.r.transaction_date.startsWith(period)).length
  async function onFile(f: File) { st.setMsg(null); try { const p = parseAvis(await readWorkbook(f)); setRows(p.rows); setFile(f.name) } catch (e) { st.setMsg({ tone: 'red', text: (e as Error).message }) } }
  // A registration that is not on the master is never added or allocated here (Herman, 13 Nov 2026): it is imported unallocated and
  // flagged under Fleet → New registrations, where someone decides its branch and category or marks it not ours.
  async function commit() {
    await st.run(async () => {
      const id = await replaceImport('avis', period, null, file, matched.length, total)
      await insertChunked('fleet_avis_lines', matched.map(({ r, v, b }) => ({ import_id: id, period, vehicle_id: v?.id ?? null, branch_id: v?.branch_id ?? b?.id ?? null, ...r })))
      setRows(null)
      return `Imported ${matched.length} Avis lines (R ${money(total)} due) for ${periodLabel(period)}.${missingRegs.length ? ` ${missingRegs.length} registration${missingRegs.length > 1 ? 's are' : ' is'} not on the fleet master and now ${missingRegs.length > 1 ? 'wait' : 'waits'} for a decision under Fleet → New registrations: ${missingRegs.join(', ')}.` : ''}`
    })
  }
  const missingRegs = [...new Set(matched.filter((x) => !x.v).map((x) => x.r.reg))]
  return (
    <div className="space-y-3">
      <SourceGuide
        file={<>The Avis billing workbook (.xls/.xlsx) — one line per vehicle and charge, e.g. the BILL sheet of <F>Avis &lt;Month&gt; &lt;Year&gt; Recon &amp; Jnl.xls</F>. The statement PDF <F>Avis Fleet Statement - &lt;yyyy-mm-dd&gt; - &lt;yyyymm&gt;_CI0009663.pdf</F> cannot be read here yet — ask for it to be imported, or request the Excel billing detail from Avis.</>}
        from="Avis Fleet (Zeda) — customer account CI0009663; the statement is e-mailed at the start of the following month."
        needs="One line per vehicle and charge: Reg, description (rental, repair, fine…), amount excl, VAT claimable, total, amount due."
        does="AMOUNT DUE = the Avis debit order (Recon). Rentals → lease expense 218100 Ops Cabling by branch (non-claimable VAT expensed with the rental); repairs → 216100; claimable VAT → input VAT; creditor 906000. A registration that is not on the fleet master is imported unallocated and flagged under Fleet → New registrations; the Avis journal cannot be saved until it has been added to the master or marked not ours."
      />
      <FileDrop onFile={(f) => void onFile(f)} label="Drop the Avis billing workbook here" />
      {st.msg && <Alert tone={st.msg.tone}>{st.msg.text}</Alert>}
      {rows && rows.length > 0 && (
        <Card title={`${file} — ${rows.length} lines · R ${money(total)} due`} actions={<Button disabled={st.busy} onClick={() => void commit()}>Import</Button>}>
          <NewRegsOnFile regs={missingRegs} />
          {offPeriod > 0 && <div className="mb-2"><Alert tone="amber">{offPeriod} line{offPeriod > 1 ? 's have' : ' has'} a transaction date outside {periodLabel(period)} — they are still imported under {periodLabel(period)}.</Alert></div>}
          <Table head={['Reg', 'Vehicle', 'Avis cost centre', 'Branch', 'Type', 'Date', 'Rental excl', 'VAT', 'VAT claimable', 'Expense', 'Amount due']}>
            {matched.slice(0, 400).map(({ r, v, b }, i) => (
              <tr key={i} className={!v ? 'bg-amber-50' : ''}>
                <Td>{r.reg}</Td><Td className="text-xs">{v ? `${v.make ?? ''} ${v.model ?? ''}` : <Badge tone="amber">not on master</Badge>}</Td><Td className="text-xs">{r.cost_centre_name}</Td>
                <Td>{v ? m.bm.code(v.branch_id) : b?.code ?? '?'}</Td><Td className="text-xs">{r.transaction_type}</Td><Td className="text-xs">{r.transaction_date}</Td>
                <Td num><Money v={r.rental_excl} /></Td><Td num><Money v={r.vat} /></Td><Td num><Money v={r.vat_claimable} /></Td><Td num><Money v={r.total} /></Td><Td num className="font-semibold"><Money v={r.amount_due} /></Td>
              </tr>
            ))}
          </Table>
        </Card>
      )}
    </div>
  )
}

// ---------------------------------------------------------------- Insurance
function InsuranceImport({ m, period }: { m: Masters; period: string }) {
  const [rows, setRows] = useState<InsuranceRow[] | null>(null); const [file, setFile] = useState('')
  const [inclVat, setInclVat] = useState(true)
  const st = useStatus(); const vidx = useMemo(() => vehicleIndex(m.vehicles), [m.vehicles])
  const matched = (rows ?? []).map((r) => ({ r, v: vidx.get(r.reg) ?? null, b: m.bm.find(r.branch_name) }))
  const split = (incl: number) => { const excl = inclVat ? round2(incl / (1 + m.vatRate / 100)) : incl; return { excl, vat: inclVat ? round2(incl - excl) : round2(incl * m.vatRate / 100) } }
  const total = matched.reduce((s, x) => s + x.r.premium_incl, 0)
  async function onFile(f: File) { st.setMsg(null); try { const p = parseInsurance(await readWorkbook(f)); setRows(p.rows); setFile(f.name) } catch (e) { st.setMsg({ tone: 'red', text: (e as Error).message }) } }
  async function commit() {
    await st.run(async () => {
      const id = await replaceImport('insurance', period, null, file, matched.length, total)
      await insertChunked('fleet_insurance_lines', matched.map(({ r, v, b }) => { const { excl, vat } = split(r.premium_incl); return { import_id: id, period, vehicle_id: v?.id ?? null, branch_id: v?.branch_id ?? b?.id ?? null, reg: r.reg, year: r.year, make: r.make, model: r.model, branch_name: r.branch_name, tracking_unit: r.tracking_unit, retail_value: r.retail_value, premium: excl, vat, rate: r.rate } }))
      // the schedule is the source of each vehicle's insured (retail) value and tracking unit — refresh the master from it
      for (const { r, v } of matched) if (v && (r.retail_value != null || r.tracking_unit)) await supabase.from('fleet_vehicles').update({ ...(r.retail_value != null ? { insured_value: r.retail_value } : {}), ...(r.tracking_unit ? { tracking_provider: r.tracking_unit } : {}) }).eq('id', v.id)
      // keep insured values / tracking units on the master fresh
      for (const { r, v } of matched) if (v && (r.retail_value || r.tracking_unit)) await supabase.from('fleet_vehicles').update({ insured_value: r.retail_value ?? v.insured_value, tracking_provider: r.tracking_unit || v.tracking_provider }).eq('id', v.id)
      setRows(null); await m.reload()
      return `Imported ${matched.length} insured vehicles (R ${money(total)} ${inclVat ? 'incl' : 'excl'} VAT) for ${periodLabel(period)}.`
    })
  }
  return (
    <div className="space-y-3">
      <SourceGuide
        file={<>The broker's monthly motor schedule (.xls/.xlsx) — one row per insured vehicle.</>}
        from="The insurance broker — the vehicle schedule that accompanies the monthly premium debit order."
        needs="Reg no, Make / Model, Year, Branch or cost centre, Sum insured / Latest retail value, Average deduction (the monthly premium). Tick whether the premiums include VAT before importing."
        does="Total premiums = the insurance debit order (Recon). Each premium is expensed to the vehicle's branch and category; VAT → input VAT."
      />
      <FileDrop onFile={(f) => void onFile(f)} label="Drop the insurance schedule here" />
      {st.msg && <Alert tone={st.msg.tone}>{st.msg.text}</Alert>}
      {rows && rows.length > 0 && (
        <Card title={`${file} — ${rows.length} vehicles · R ${money(total)}`} actions={<><label className="flex items-center gap-1 text-sm"><input type="checkbox" checked={inclVat} onChange={(e) => setInclVat(e.target.checked)} /> premiums include VAT ({m.vatRate}%)</label><Button disabled={st.busy} onClick={() => void commit()}>Import for {periodLabel(period)}</Button></>}>
          <NewRegsOnFile regs={matched.filter((x) => !x.v).map((x) => x.r.reg)} />
          <Table head={['Reg', 'Vehicle', 'Sheet branch', 'Branch used', 'Tracking', 'Insured value', 'Premium', 'Excl', 'VAT']}>
            {matched.map(({ r, v, b }, i) => { const s = split(r.premium_incl); return (
              <tr key={i} className={!v ? 'bg-amber-50' : ''}>
                <Td>{r.reg}</Td><Td className="text-xs">{v ? `${v.year ?? ''} ${v.make ?? ''} ${v.model ?? ''}` : <Badge tone="amber">not on master ({r.year} {r.make} {r.model})</Badge>}</Td>
                <Td className="text-xs">{r.branch_name}</Td><Td>{v ? m.bm.code(v.branch_id) : b?.code ?? '?'}</Td><Td className="text-xs">{r.tracking_unit}</Td>
                <Td num>{num(r.retail_value)}</Td><Td num><Money v={r.premium_incl} /></Td><Td num><Money v={s.excl} /></Td><Td num><Money v={s.vat} /></Td>
              </tr>) })}
          </Table>
        </Card>
      )}
    </div>
  )
}

// ---------------------------------------------------------------- Tracking
function TrackingImport({ m, period }: { m: Masters; period: string }) {
  const [provider, setProvider] = useState('Cartrack'); const [rows, setRows] = useState<TrackingRow[] | null>(null); const [file, setFile] = useState(''); const [assumed, setAssumed] = useState(false)
  const [pdfInfo, setPdfInfo] = useState<TrackingPdfParse['invoices'] | null>(null)
  const st = useStatus(); const vidx = useMemo(() => vehicleIndex(m.vehicles), [m.vehicles])
  const matched = (rows ?? []).map((r) => ({ r, v: vidx.get(r.reg) ?? null, b: m.bm.find(r.branch_name) }))
  const total = matched.reduce((s, x) => s + x.r.total, 0)
  async function onFile(f: File) {
    st.setMsg(null); setPdfInfo(null)
    try {
      if (/\.pdf$/i.test(f.name)) {
        // Cartrack / Tracker tax invoices: several PDFs of the same provider can be dropped one after another and accumulate
        const t = await pdfTextLines(f); const prov = detectProvider(t.text)
        if (!prov) throw new Error('This PDF is not a Cartrack or Tracker invoice')
        const p = prov === 'Cartrack' ? parseCartrackLines(t.raw) : parseTrackerLines(t.layout)
        if (!p.rows.length) throw new Error('No invoice lines found in the PDF')
        const same = rows && provider === prov && file
        setProvider(prov); setRows([...(same ? rows! : []), ...p.rows]); setFile(same ? `${file}, ${f.name}` : f.name); setAssumed(false); setPdfInfo([...(same && pdfInfo ? pdfInfo : []), ...p.invoices])
        const payMonth = p.period ? prevPeriod(p.period) : null // billed in advance: the September service month is paid with August's debit order
        if (payMonth && payMonth !== period) st.setMsg({ tone: 'amber', text: `This invoice is for service month ${periodLabel(p.period!)}, normally paid with the ${periodLabel(payMonth)} debit order — but ${periodLabel(period)} is selected.` })
        return
      }
      const p = parseTracking(await readWorkbook(f), m.vatRate); setRows(p.rows); setFile(f.name); setAssumed(p.assumedVat)
    } catch (e) { st.setMsg({ tone: 'red', text: (e as Error).message }) }
  }
  async function commit() {
    await st.run(async () => {
      const id = await replaceImport('tracking', period, provider, file, matched.length, total)
      await insertChunked('fleet_tracking_lines', matched.map(({ r, v, b }) => ({ import_id: id, period, provider, vehicle_id: v?.id ?? null, branch_id: v?.branch_id ?? b?.id ?? null, ...r })))
      // the invoice is the source of truth for which provider tracks each vehicle — keep the master tied to it
      for (const v of [...new Set(matched.map((x) => x.v).filter(Boolean))]) if (v!.tracking_provider !== provider) await supabase.from('fleet_vehicles').update({ tracking_provider: provider }).eq('id', v!.id)
      setRows(null)
      return `Imported ${matched.length} ${provider} lines (R ${money(total)} incl) for ${periodLabel(period)}.`
    })
  }
  return (
    <div className="space-y-3">
      <div className="flex items-end gap-3">
        <Field label="Tracking company"><Select value={provider} onChange={(e) => setProvider(e.target.value)}><option>Cartrack</option><option>Tracker</option><option>Netstar</option><option>Other</option></Select></Field>
        {provider === 'Other' && <Field label="Name"><Input onChange={(e) => setProvider(e.target.value || 'Other')} /></Field>}
      </div>
      <SourceGuide
        file={<><b>Cartrack:</b> the tax invoice PDF(s) (<F>Invoice.pdf</F>, invoice no. INTE000xx — drop each if there is more than one) or the breakdown workbook <F>CarTrack &lt;Month&gt; &lt;Year&gt; breakdown INTE000xx Excel invoice.xls</F>. <b>Tracker:</b> the invoice PDF <F>1626471_&lt;ddmmyy&gt;_&lt;invoice no&gt;.pdf</F>.</>}
        from="Cartrack and Tracker monthly invoices — one import per company, filed under the month the debit order is paid (the service month + 1)."
        needs="One line per vehicle: Reg, description, amount (excl or total — VAT is derived). Vehicles are matched to the master by registration."
        does="Total = that company's debit order (Recon). Each vehicle's fee → surveillance / tracking expense by branch and category; VAT → input VAT."
      />
      <FileDrop accept=".pdf,.xls,.xlsx,.xlsm,.csv" onFile={(f) => void onFile(f)} label={`Drop the ${provider} invoice PDF(s) or breakdown workbook here`} />
      {st.msg && <Alert tone={st.msg.tone}>{st.msg.text}</Alert>}
      {pdfInfo && pdfInfo.length > 0 && (
        <Alert tone="blue">Invoices read: {pdfInfo.map((i) => `${i.invoice} (${i.date ?? 'no date'}) R ${money(i.total)}`).join(' · ')} — lines reconcile to each invoice total. Drop the next PDF of the same provider to add it, or click Import.</Alert>
      )}
      {rows && rows.length > 0 && (
        <Card title={`${file} — ${rows.length} lines · R ${money(total)}`} actions={<><Button variant="ghost" size="sm" onClick={() => { setRows(null); setPdfInfo(null); setFile('') }}>Clear</Button><Button disabled={st.busy} onClick={() => void commit()}>Import {provider} for {periodLabel(period)}</Button></>}>
          {assumed && <div className="mb-2"><Alert tone="blue">No VAT column in this file — amounts are treated as excl VAT and {m.vatRate}% VAT is added.</Alert></div>}
          <NewRegsOnFile regs={matched.filter((x) => !x.v).map((x) => x.r.reg)} />
          <Table head={['Invoice', 'Date', 'Reg', 'Vehicle', 'Sheet branch', 'Branch used', 'Description', 'Excl', 'VAT', 'Total']}>
            {matched.slice(0, 400).map(({ r, v, b }, i) => (
              <tr key={i} className={!v ? 'bg-amber-50' : ''}>
                <Td className="text-xs">{r.invoice}</Td><Td className="text-xs">{r.invoice_date}</Td><Td>{r.reg}</Td><Td className="text-xs">{v ? `${v.make ?? ''} ${v.model ?? ''}` : <Badge tone="amber">not on master</Badge>}</Td>
                <Td className="text-xs">{r.branch_name}</Td><Td>{v ? m.bm.code(v.branch_id) : b?.code ?? '?'}</Td><Td className="max-w-md truncate text-xs" title={r.description}>{r.description}</Td>
                <Td num><Money v={r.amount_excl} /></Td><Td num><Money v={r.vat} /></Td><Td num className="font-semibold"><Money v={r.total} /></Td>
              </tr>
            ))}
          </Table>
        </Card>
      )}
    </div>
  )
}

// ---------------------------------------------------------------- Travel logs (bulk workbook import)
interface Parsed { file: string; p: TravelLogParse; emp: { id: number; full_name: string; category: Category; branch_id: number | null; manager_email: string | null } | null }
export function TravelLogImport({ m, period }: { m: Masters; period: string }) {
  const [items, setItems] = useState<Parsed[]>([]); const [approve, setApprove] = useState(true)
  const st = useStatus()
  const byNo = useMemo(() => employeeByEmpNo(m.employees), [m.employees]); const byName = useMemo(() => employeeByName(m.employees), [m.employees])
  async function onFile(f: File) {
    try {
      const p = parseTravelLogWorkbook(await readWorkbook(f))
      const emp = byNo.get(p.emp_no) ?? byName.get(normKey(p.employee_name)) ?? null
      setItems((xs) => [...xs.filter((x) => x.file !== f.name), { file: f.name, p, emp }])
    } catch (e) { st.setMsg({ tone: 'red', text: `${f.name}: ${(e as Error).message}` }) }
  }
  function setEmp(file: string, id: number) { setItems((xs) => xs.map((x) => (x.file === file ? { ...x, emp: m.employees.find((e) => e.id === id) ?? null } : x))) }
  async function commit() {
    await st.run(async () => {
      let n = 0; const user = (await supabase.auth.getUser()).data.user
      for (const it of items) {
        if (!it.emp) continue
        const per = it.p.period ?? period
        await supabase.from('fleet_travel_logs').delete().eq('period', per).eq('employee_id', it.emp.id).in('status', ['draft', 'submitted', 'rejected'])
        const { data: log, error } = await supabase.from('fleet_travel_logs').insert({
          period: per, employee_id: it.emp.id, vehicle_reg: it.p.vehicle_reg || null, branch_id: m.bm.find(it.p.branch)?.id ?? it.emp.branch_id, department: it.p.department || it.emp.category,
          opening_odo: it.p.opening_odo, opening_date: it.p.opening_date, closing_odo: it.p.closing_odo, closing_date: it.p.closing_date,
          business_km: it.p.business_km, private_km: it.p.private_km, status: 'submitted', submitted_at: new Date().toISOString(), manager_email: it.emp.manager_email, source: 'import', source_file: it.file, created_by: user?.id,
        }).select('id').single()
        if (error) throw new Error(`${it.file}: ${error.message}${error.message.includes('duplicate') ? ' (an approved log already exists for that month — re-open it first)' : ''}`)
        if (it.p.lines.length) await insertChunked('fleet_travel_log_lines', it.p.lines.map((l, i) => ({ log_id: log.id, line_no: i + 1, ...l })))
        if (approve) { const { error: dErr } = await supabase.rpc('fleet_decide_log', { p_log: log.id, p_approve: true, p_comment: 'Approved on import (signed paper log)' }); if (dErr) throw new Error(`${it.file}: ${dErr.message}`) }
        n++
      }
      setItems([])
      return `Imported ${n} travel log${n === 1 ? '' : 's'}${approve ? ' as approved — claims created' : ' as submitted'}. Notifications were not sent for imported logs.`
    })
  }
  const ready = items.filter((x) => x.emp).length
  return (
    <div className="space-y-3">
      <SourceGuide
        file={<>The standard travel-log workbook, one per person per month (.xls/.xlsm/.xlsx), e.g. <F>&lt;Reg&gt; - &lt;Name&gt; - &lt;Month&gt; &lt;Year&gt;.xls</F>.</>}
        from="Completed by the employee from the travel-log template (Fleet Card Names / Travel - Private model) and e-mailed to payroll."
        needs="Employee number or name, vehicle registration, month, and the daily lines (date, from, to, business km, private km); the month is read from the sheet."
        does="Creates the person's travel log for the month (as submitted, or as approved with the claim calculated at their fuel and maintenance rates). Scanned or PDF logs cannot be read here — capture them under My Travel Logs."
      />
      <FileDrop onFile={(f) => void onFile(f)} accept=".xls,.xlsx,.xlsm" label="Drop travel log workbooks here (one at a time or several)" />
      {st.msg && <Alert tone={st.msg.tone}>{st.msg.text}</Alert>}
      {items.length > 0 && (
        <Card title={`${items.length} file${items.length > 1 ? 's' : ''} parsed`} actions={<><label className="flex items-center gap-1 text-sm"><input type="checkbox" checked={approve} onChange={(e) => setApprove(e.target.checked)} /> import as approved (creates claims)</label><Button disabled={st.busy || !ready} onClick={() => void commit()}>Import {ready} log{ready === 1 ? '' : 's'}</Button></>}>
          <Table head={['File', 'Emp no / name on file', 'Matched employee', 'Month', 'Vehicle', 'Opening', 'Closing', 'Business km', 'Private km', 'Lines']}>
            {items.map((it) => (
              <tr key={it.file} className={!it.emp ? 'bg-amber-50' : ''}>
                <Td className="max-w-xs truncate text-xs" title={it.file}>{it.file}</Td><Td className="text-xs">{it.p.emp_no} {it.p.employee_name}</Td>
                <Td><Select value={it.emp?.id ?? ''} onChange={(e) => setEmp(it.file, Number(e.target.value))}><option value="">— choose —</option>{m.employees.map((e) => <option key={e.id} value={e.id}>{e.full_name} ({e.emp_no})</option>)}</Select></Td>
                <Td>{it.p.period ? periodLabel(it.p.period) : <Badge tone="amber">{periodLabel(period)}?</Badge>}</Td><Td>{it.p.vehicle_reg}</Td><Td num>{num(it.p.opening_odo)}</Td><Td num>{num(it.p.closing_odo)}</Td>
                <Td num className="font-semibold">{num(it.p.business_km)}</Td><Td num>{num(it.p.private_km)}</Td><Td num>{it.p.lines.length}</Td>
              </tr>
            ))}
          </Table>
        </Card>
      )}
    </div>
  )
}

// ---------------------------------------------------------------- Accrual opening balances
export function AccrualImport({ m, period }: { m: Masters; period: string }) {
  const [rows, setRows] = useState<OpeningRow[] | null>(null); const [file, setFile] = useState('')
  const st = useStatus(); const byNo = useMemo(() => employeeByEmpNo(m.employees), [m.employees]); const byName = useMemo(() => employeeByName(m.employees), [m.employees])
  const matched = (rows ?? []).map((r) => ({ r, emp: byNo.get(r.emp_no) ?? byName.get(normKey(r.name)) ?? null }))
  const total = matched.reduce((s, x) => s + x.r.balance, 0)
  async function onFile(f: File) { st.setMsg(null); try { setRows(parseOpeningBalances(await readWorkbook(f))); setFile(f.name) } catch (e) { st.setMsg({ tone: 'red', text: (e as Error).message }) } }
  async function commit() {
    await st.run(async () => {
      const ok = matched.filter((x) => x.emp)
      const id = await replaceImport('accrual_opening', period, null, file, ok.length, total)
      await supabase.from('fleet_accrual_txns').delete().eq('kind', 'opening').in('employee_id', ok.map((x) => x.emp!.id))
      const user = (await supabase.auth.getUser()).data.user
      await insertChunked('fleet_accrual_txns', ok.map(({ r, emp }) => ({ employee_id: emp!.id, txn_date: `${period}-01`, period, kind: 'opening', amount: r.balance, description: `Opening maintenance accrual balance (${file})`, import_id: id, created_by: user?.id })))
      setRows(null)
      return `Loaded ${ok.length} opening balances (R ${money(total)}). ${matched.length - ok.length} rows could not be matched to an employee.`
    })
  }
  return (
    <div className="space-y-3">
      <SourceGuide
        file={<><F>900500 Motor Vehicles Accrual.xlsx</F> — the accountant's provision recon, the sheet for the month (e.g. <F>JUL26</F>).</>}
        from="The management accountant's GL 900500 (maintenance provision) reconciliation."
        needs="Emp No, Name, Balance (the accrual owed to each person at the start of the selected month)."
        does="Sets each person's opening maintenance-accrual balance for the selected month (replaces earlier openings for that month). The total must equal the GL 900500 balance."
      />
      <FileDrop onFile={(f) => void onFile(f)} label="Drop the accrual recon workbook here" />
      {st.msg && <Alert tone={st.msg.tone}>{st.msg.text}</Alert>}
      {rows && rows.length > 0 && (
        <Card title={`${file} — ${rows.length} rows · R ${money(total)}`} actions={<Button disabled={st.busy} onClick={() => void commit()}>Load balances</Button>}>
          <Table head={['Emp no', 'Name on file', 'Matched employee', 'Balance']}>
            {matched.map(({ r, emp }, i) => <tr key={i} className={!emp ? 'bg-amber-50' : ''}><Td>{r.emp_no}</Td><Td>{r.name}</Td><Td>{emp ? `${emp.full_name} (${emp.emp_no})` : <Badge tone="amber">no match</Badge>}</Td><Td num><Money v={r.balance} /></Td></tr>)}
          </Table>
        </Card>
      )}
    </div>
  )
}

// ---------------------------------------------------------------- Vodacom (cellphone contracts)
type CellContractLite = { id: number; msisdn: string; cell_no: string | null; holder_id: number | null; branch_code: string | null; category: string | null; status: string; line_type: string; subscriber_name: string | null }
function VodacomImport({ period }: { m: Masters; period: string }) {
  const [rows, setRows] = useState<VodacomRow[] | null>(null); const [file, setFile] = useState(''); const [contracts, setContracts] = useState<CellContractLite[]>([]); const [names, setNames] = useState<Map<number, string>>(new Map())
  const st = useStatus()
  useEffect(() => { void supabase.from('fleet_cell_contracts').select('id,msisdn,cell_no,holder_id,branch_code,category,status,line_type,subscriber_name').then(({ data }) => setContracts((data ?? []) as CellContractLite[])); void supabase.from('fleet_staff').select('id,full_name').then(({ data }) => setNames(new Map(((data ?? []) as { id: number; full_name: string }[]).map((s) => [s.id, s.full_name])))) }, [])
  const key = msisdnKey
  const byMs = useMemo(() => new Map(contracts.map((c) => [key(c.msisdn), c])), [contracts])
  const matched = (rows ?? []).map((r) => ({ r, c: byMs.get(r.msisdn) ?? null }))
  const excl = matched.reduce((s, x) => s + x.r.amount_excl, 0); const vat = matched.reduce((s, x) => s + x.r.vat, 0); const grand = matched.reduce((s, x) => s + x.r.total, 0)
  const unknown = matched.filter((x) => !x.c).length; const parked = matched.filter((x) => x.c && (x.c.status === 'unassigned' || !x.c.branch_code)).length
  async function onFile(f: File) { st.setMsg(null); try { const p = parseVodacomBill(await readWorkbook(f)); setRows(p.rows); setFile(f.name) } catch (e) { st.setMsg({ tone: 'red', text: (e as Error).message }) } }
  async function commit() {
    await st.run(async () => {
      const id = await replaceImport('vodacom', period, null, file, matched.length, grand)
      await insertChunked('fleet_cell_bill_lines', matched.map(({ r, c }) => ({ import_id: id, period, msisdn: r.msisdn, cell_no: r.cell_no, contract_id: c?.id ?? null, user_name: r.user_name || null, tariff: r.tariff || null, invoice: r.invoice || null, status: r.status || null, term_date: r.term_date, subscription: r.subscription, calls: r.calls, other: r.other, amount_excl: r.amount_excl, vat: r.vat, total: r.total })))
      setRows(null)
      return `Imported ${matched.length} numbers (R ${money(excl)} excl VAT, R ${money(grand)} incl) for ${periodLabel(period)}${unknown ? `; ${unknown} not on the contracts list` : ''}${parked ? `; ${parked} unassigned (pool)` : ''}. Generate the Vodacom journal under Journals.`
    })
  }
  return (
    <div className="space-y-3">
      <SourceGuide
        file={<>Vodacom's monthly billing file (.xlsx or .csv) — one line per number with Subscription, Calls, Total, VAT and Grand Total, e.g. the <F>Monthly Billing</F> sheet.</>}
        from="Vodacom business account B0000558 — the detailed billing report that accompanies the monthly invoice."
        needs="MSISDN No, User Name, Tariff, Invoice No, Subscription and discounts, the call / data / bundle columns, Total, VAT, Grand Total. Pick the month the invoice is for in the period picker."
        does="Grand total = the Vodacom invoice. Each number is posted to the branch and category of the person holding it on the contracts list (IT equipment → Cellphone contracts); data SIMs to 404600; unassigned (pool) and unknown numbers to branch ZZZ; VAT → input VAT; creditor 906000."
      />
      <FileDrop onFile={(f) => void onFile(f)} label="Drop the Vodacom billing file here" accept=".xls,.xlsx,.xlsm,.csv" />
      {st.msg && <Alert tone={st.msg.tone}>{st.msg.text}</Alert>}
      {rows && rows.length > 0 && (
        <Card title={`${file} — ${rows.length} numbers · R ${money(excl)} excl VAT · VAT R ${money(vat)} · R ${money(grand)} incl`} actions={<Button disabled={st.busy} onClick={() => void commit()}>Import</Button>}>
          {(unknown > 0 || parked > 0) && <div className="mb-2"><Alert tone="amber">{unknown > 0 ? `${unknown} number${unknown > 1 ? 's are' : ' is'} not on the contracts list. ` : ''}{parked > 0 ? `${parked} billed number${parked > 1 ? 's are' : ' is'} unassigned (pool). ` : ''}They will post to branch ZZZ until the contracts list is corrected under IT equipment → Cellphone contracts.</Alert></div>}
          <Table head={['Number', 'Vodacom user', 'Holder (contracts list)', 'Branch', 'Category', 'Tariff', 'Subscription', 'Calls', 'Other', 'Excl VAT', 'VAT', 'Incl']}>
            {matched.slice(0, 400).map(({ r, c }, i) => { const known = c && c.status !== 'unassigned' && c.branch_code; return (
              <tr key={i} className={!known ? 'bg-amber-50' : ''}>
                <Td>{r.cell_no}</Td><Td className="text-xs">{r.user_name}</Td><Td className="text-xs">{c ? (c.holder_id ? names.get(c.holder_id) : c.subscriber_name) : <Badge tone="amber">not on contracts list</Badge>}{c && !known && <Badge tone="amber">{c.status.replace('_', ' ')}</Badge>}</Td>
                <Td>{known ? c.branch_code : 'ZZZ'}</Td><Td className="text-xs">{c?.line_type === 'data' ? 'data SIM' : c?.category ?? ''}</Td><Td className="text-xs">{r.tariff}</Td>
                <Td num><Money v={r.subscription} /></Td><Td num><Money v={r.calls} /></Td><Td num><Money v={r.other} /></Td><Td num><Money v={r.amount_excl} /></Td><Td num><Money v={r.vat} /></Td><Td num className="font-semibold"><Money v={r.total} /></Td>
              </tr>) })}
          </Table>
        </Card>
      )}
    </div>
  )
}
