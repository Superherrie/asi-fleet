import { useEffect, useMemo, useState } from 'react'
import { supabase } from '../lib/supabase'
import { useAuth } from '../context/AuthContext'
import { useMasters, type Masters } from '../hooks/useMasters'
import type { InsuranceClaim, InsuranceClaimEvent, Vehicle } from '../lib/types'
import { money, fmtDate } from '../lib/format'
import { downloadWorkbook } from '../lib/xlsx'
import { TYPES, STATUSES, CLOSED, STAGES, INCIDENT_CENTRE, REPORT_DAYS, label, statusTone, today, daysBetween, stageOf, lodgeDeadline, excessGuide, ourCost, openItems, progress, brokerMailto } from '../lib/claims'
import { Page, Card, Button, Table, Td, Badge, Select, Spinner, Empty, Stat, Input, Field, Alert } from '../components/ui'
import { Modal } from '../components/QueryThread'
import ClaimFiles, { ClaimChecklist, useClaimFiles } from '../components/ClaimFiles'
import ClaimLibrary from '../components/ClaimLibrary'

const BLANK = { vehicle_id: '', asset_desc: '', branch_id: '', incident_date: today(), incident_time: '', incident_type: 'accident', location: '', driver_name: '', description: '', damage: '', inspect_at: '', third_party: '',
  police_station: '', police_case_no: '', police_officer: '', police_report_date: '', reported_internal: '', reported_insurer: '', insurer: '', policy_no: '', claim_no: '', handler: '', owner_name: '', status: 'reported', outstanding: '', next_action_due: '',
  quote_amount: '', authorised_amount: '', excess_amount: '', invoice_amount: '', settlement_amount: '', paid_date: '', paid_ref: '', recovery_from: '', recovery_amount: '', recovery_received: '', insurer_reason: '', closed_date: '' }
type Form = typeof BLANK
/** what the person reporting an incident fills in; everything else belongs to the claims administrator */
const REPORT_FIELDS: (keyof Form)[] = ['vehicle_id', 'asset_desc', 'branch_id', 'incident_date', 'incident_time', 'incident_type', 'location', 'driver_name', 'description', 'damage', 'inspect_at', 'third_party', 'police_station', 'police_case_no', 'police_officer', 'police_report_date']
const NUMBERS: (keyof Form)[] = ['vehicle_id', 'branch_id', 'quote_amount', 'authorised_amount', 'excess_amount', 'invoice_amount', 'settlement_amount', 'recovery_amount', 'recovery_received']
const box = 'w-full rounded-md border border-slate-300 px-3 py-2 text-sm focus:border-brand-lilac focus:outline-none'
const rand = (v: number | null | undefined) => (v == null ? '' : `R ${money(Number(v))}`)
const events = (c: InsuranceClaim): InsuranceClaimEvent[] => [...(c.fleet_insurance_claim_events ?? [])].sort((a, b) => a.event_date.localeCompare(b.event_date) || a.created_at.localeCompare(b.created_at))

/** Insurance claims as a workflow: the branch reports the incident, the claims owner lodges and drives it, and every claim carries a
 *  checklist of what the insurer needs, a 30-day clock to lodge, the next action with its due date, and the money from quote to payment. */
export default function Claims() {
  const { canManageClaims: admin, hasBranches, isExternal, session } = useAuth(); const m = useMasters()
  const [rows, setRows] = useState<InsuranceClaim[] | null>(null); const [showClosed, setShowClosed] = useState(false); const [branch, setBranch] = useState<number | ''>('')
  const [openId, setOpenId] = useState<number | null>(null); const [edit, setEdit] = useState<{ id: number | null; f: Form } | null>(null)
  const [busy, setBusy] = useState(false); const [err, setErr] = useState<string | null>(null); const [myBranches, setMyBranches] = useState<number[]>([]); const [library, setLibrary] = useState(false)
  const load = () => supabase.from('fleet_insurance_claims').select('*, fleet_insurance_claim_events(*), fleet_insurance_claim_items(*)').order('incident_date', { ascending: false }).then(({ data, error }) => { if (error) setErr(error.message); setRows((data ?? []) as InsuranceClaim[]) })
  useEffect(() => { void load(); void supabase.rpc('fleet_my_branches').then(({ data }) => setMyBranches(Array.isArray(data) ? (data as number[]).map(Number) : [])) }, [])
  const veh = (id: number | null) => (id ? m.vehicles.find((v) => v.id === id) : undefined)
  const branchCode = (id: number | null) => (id ? m.branches.find((b) => b.id === id)?.code ?? '' : '')
  const what = (c: InsuranceClaim) => { const v = veh(c.vehicle_id); return v ? `${v.registration} ${v.make ?? ''} ${v.model ?? ''}`.trim() : c.asset_desc || 'Unspecified asset' }
  const canReport = admin || hasBranches || isExternal
  const canAdd = (c: InsuranceClaim) => admin || (c.branch_id != null && myBranches.includes(c.branch_id)) || (isExternal && !!veh(c.vehicle_id))
  /** vehicles the person may report on: all for the claims administrator, the branch's for a branch manager, their own for an outside party */
  const myVehicles = useMemo(() => (admin || isExternal ? m.vehicles : m.vehicles.filter((v) => v.branch_id != null && myBranches.includes(v.branch_id))), [admin, isExternal, m.vehicles, myBranches])
  const shown = useMemo(() => (rows ?? []).filter((c) => (showClosed || !CLOSED.includes(c.status)) && (branch === '' || c.branch_id === branch)), [rows, showClosed, branch])
  const open = rows?.find((c) => c.id === openId) ?? null
  const lastEvent = (c: InsuranceClaim) => events(c).at(-1)

  const startEdit = (c: InsuranceClaim | null) => { setErr(null); setEdit({ id: c?.id ?? null, f: c ? (Object.fromEntries(Object.keys(BLANK).map((k) => [k, (c as unknown as Record<string, unknown>)[k] == null ? '' : String((c as unknown as Record<string, unknown>)[k])])) as Form) : { ...BLANK, branch_id: !admin && myBranches.length === 1 ? String(myBranches[0]) : '' } }) }
  async function save() {
    if (!edit) return
    const f = edit.f; if (!f.incident_date || (!f.vehicle_id && !f.asset_desc.trim())) { setErr('Give the incident date and either a vehicle or a description of the item.'); return }
    if (!edit.id && !f.description.trim()) { setErr('Say what happened.'); return }
    if (!admin && !f.vehicle_id && !f.branch_id && !isExternal) { setErr('Choose the branch.'); return }
    setBusy(true); setErr(null)
    const keys = (admin ? Object.keys(BLANK) : REPORT_FIELDS) as (keyof Form)[]
    const row: Record<string, unknown> = { updated_at: new Date().toISOString() }
    for (const k of keys) row[k] = f[k].trim() === '' ? null : NUMBERS.includes(k) ? Number(f[k]) : f[k].trim()
    if (admin) { row.branch_id = row.branch_id ?? veh(f.vehicle_id ? Number(f.vehicle_id) : null)?.branch_id ?? null; if (CLOSED.includes(f.status as InsuranceClaim['status']) && !row.closed_date) row.closed_date = today() }
    else if (edit.id) { delete row.vehicle_id; delete row.branch_id }
    if (edit.id) {
      const { error } = await supabase.from('fleet_insurance_claims').update(row).eq('id', edit.id)
      setBusy(false); if (error) { setErr(error.message); return } setEdit(null); setOpenId(edit.id); await load(); return
    }
    const { data, error } = await supabase.from('fleet_insurance_claims').insert(row).select('id').single()
    if (error || !data) { setBusy(false); setErr(error?.message ?? 'The incident could not be saved.'); return }
    await supabase.from('fleet_insurance_claim_events').insert({ claim_id: data.id, event_date: today(), body: `Incident reported in the app${f.inspect_at.trim() ? `; the vehicle is at ${f.inspect_at.trim()}` : ''}.` })
    setBusy(false); setEdit(null); await load(); setOpenId(data.id)   // straight to the checklist: photos and documents next
  }
  function exportXlsx() {
    downloadWorkbook([{ name: 'Insurance claims', widths: [12, 16, 34, 8, 14, 24, 44, 12, 10, 12, 12, 9, 12, 12, 12, 12, 12, 12, 12, 60], rows: [['Incident', 'Type', 'Vehicle / asset', 'Branch', 'Claim no', 'Status', 'Next action', 'Due', 'Checklist', 'Our owner', 'To broker', 'Days to lodge', 'Closed', 'Days open', 'Quote', 'Excess', 'Final invoice', 'Paid by insurer', 'Our cost', 'Last update'],
      ...shown.map((c) => { const l = lastEvent(c); const p = progress(c); return [c.incident_date, label(TYPES, c.incident_type), what(c), branchCode(c.branch_id), c.claim_no ?? '', label(STATUSES, c.status), c.outstanding ?? '', c.next_action_due ?? '', `${p.done}/${p.total}`, c.owner_name ?? '', c.reported_insurer ?? '', lodgeDeadline(c).daysTaken, c.closed_date ?? '', daysBetween(c.incident_date, c.closed_date), c.quote_amount, c.excess_amount, c.invoice_amount, c.settlement_amount, ourCost(c), l ? `${l.event_date} ${l.body}` : ''] })] }], 'Insurance claims.xlsx')
  }
  const set = (k: keyof Form, v: string) => setEdit((e) => (e ? { ...e, f: { ...e.f, [k]: v } } : e))
  const fld = (k: keyof Form, lbl: string, type = 'text', hint?: string) => <Field label={lbl} hint={hint}><Input type={type} value={edit!.f[k]} onChange={(e) => set(k, e.target.value)} className="w-full" /></Field>
  const area = (k: keyof Form, lbl: string, rows_ = 2, hint?: string) => <Field label={lbl} hint={hint}><textarea className={box} rows={rows_} value={edit!.f[k]} onChange={(e) => set(k, e.target.value)} /></Field>
  if (!rows || m.loading) return <Page title="Insurance claims"><Spinner /></Page>
  const live = rows.filter((c) => !CLOSED.includes(c.status)); const notLodged = live.filter((c) => !c.reported_insurer)
  const overdue = live.filter((c) => c.next_action_due && c.next_action_due < today()); const paid = rows.filter((c) => c.settlement_amount != null)
  const editing = edit?.id ? rows.find((c) => c.id === edit.id) : null

  return (
    <Page title="Insurance claims" subtitle={`The branch reports the incident within 24 hours; the claim must be with the broker within ${REPORT_DAYS} days of the loss. Each claim has a checklist of what the insurer needs.`}
      actions={<>{canReport && <Button size="sm" onClick={() => startEdit(null)}>Report an incident</Button>}<Button variant="secondary" size="sm" onClick={() => setLibrary(true)}>Standard documents</Button><Button variant="secondary" size="sm" onClick={exportXlsx} disabled={!shown.length}>Export to Excel</Button></>}>
      <div className="mb-4 grid gap-3 sm:grid-cols-4">
        <Stat label="Open claims" value={live.length} sub={overdue.length ? `${overdue.length} with the next action overdue` : undefined} tone="purple" />
        <Stat label="Not yet with the broker" value={notLodged.length} sub={notLodged.some((c) => lodgeDeadline(c).late) ? `${notLodged.filter((c) => lodgeDeadline(c).late).length} past the ${REPORT_DAYS} days` : undefined} tone="pink" />
        <Stat label="Checklist lines still needed" value={live.reduce((a, c) => a + openItems(c).length, 0)} sub="on open claims" tone="navy" />
        <Stat label="Paid by the insurer" value={`R ${money(paid.reduce((a, c) => a + Number(c.settlement_amount || 0), 0))}`} sub={`${paid.length} claim(s)`} tone="teal" />
      </div>
      {isExternal && <Card title="Your vehicles" className="mb-4">{m.vehicles.length === 0 ? <Empty>No vehicles are linked to your login yet.</Empty> : <Table head={['Registration', 'Vehicle', 'Licence expires', 'Open claims']}>{m.vehicles.map((v: Vehicle) => <tr key={v.id}><Td className="font-medium text-brand-navy">{v.registration}</Td><Td>{v.year ?? ''} {v.make} {v.model}</Td><Td className={v.license_expiry && v.license_expiry < today() ? 'font-semibold text-red-700' : ''}>{fmtDate(v.license_expiry)}</Td><Td num>{live.filter((c) => c.vehicle_id === v.id).length}</Td></tr>)}</Table>}</Card>}
      <Card title="Claims" actions={<div className="flex items-center gap-3">{m.branches.length > 1 && <Select value={branch} onChange={(e) => setBranch(e.target.value ? Number(e.target.value) : '')}><option value="">All branches</option>{m.branches.map((b) => <option key={b.id} value={b.id}>{b.code}</option>)}</Select>}<label className="text-xs text-slate-500"><input type="checkbox" checked={showClosed} onChange={(e) => setShowClosed(e.target.checked)} /> show closed</label></div>}>
        {err && !edit && !open && <p className="mb-2 text-xs text-red-600">{err}</p>}
        {shown.length === 0 ? <Empty>No {showClosed ? '' : 'open '}claims.</Empty> : (
          <Table head={['Incident', 'Vehicle / asset', 'Branch', 'Type', 'Status', 'Next action', 'Checklist', 'Claim no', 'Days', 'Last update']}>
            {shown.map((c) => { const l = lastEvent(c); const closed = CLOSED.includes(c.status); const quiet = !closed && (daysBetween(l?.event_date ?? c.incident_date) ?? 0) > 14; const p = progress(c); const d = lodgeDeadline(c); const late = !closed && !!c.next_action_due && c.next_action_due < today(); return (
              <tr key={c.id} className="cursor-pointer align-top hover:bg-brand-card" onClick={() => { setOpenId(c.id); setErr(null) }}>
                <Td className="whitespace-nowrap">{fmtDate(c.incident_date)}</Td>
                <Td><span className="font-medium text-brand-navy">{what(c)}</span>{c.driver_name && <div className="text-xs text-slate-500">{c.driver_name}</div>}</Td>
                <Td>{branchCode(c.branch_id)}</Td>
                <Td>{label(TYPES, c.incident_type)}</Td>
                <Td><Badge tone={statusTone(c.status)}>{label(STATUSES, c.status)}</Badge>{!closed && !d.lodged && <div className={`mt-1 text-xs font-semibold ${d.late ? 'text-red-700' : 'text-amber-700'}`}>{d.late ? `not lodged, ${-d.daysLeft} days late` : `lodge in ${d.daysLeft} days`}</div>}</Td>
                <Td className="max-w-sm text-xs"><div className="line-clamp-3">{c.outstanding}</div>{c.next_action_due && !closed && <div className={`mt-0.5 font-semibold ${late ? 'text-red-700' : 'text-slate-600'}`}>due {fmtDate(c.next_action_due)}{late ? ' · overdue' : ''}</div>}{c.owner_name && !closed && <div className="text-slate-400">{c.owner_name}</div>}</Td>
                <Td className="whitespace-nowrap text-xs">{p.total ? <><span className={p.done === p.total ? 'font-semibold text-emerald-700' : 'font-semibold text-slate-700'}>{p.done}/{p.total}</span>{!closed && openItems(c).length > 0 && <div className="text-amber-700">{openItems(c).length} needed</div>}</> : '—'}</Td>
                <Td className="whitespace-nowrap">{c.claim_no ?? <span className="text-slate-400">none yet</span>}</Td>
                <Td num>{daysBetween(c.incident_date, c.closed_date)}</Td>
                <Td className={`whitespace-nowrap text-xs ${quiet ? 'font-semibold text-amber-700' : 'text-slate-500'}`}>{l ? fmtDate(l.event_date) : '—'}{quiet ? ' · quiet' : ''}</Td>
              </tr>) })}
          </Table>
        )}
      </Card>

      {open && <ClaimDetail key={open.id} c={open} m={m} title={what(open)} admin={admin} canAdd={canAdd(open)} userId={session?.user.id} reload={load} onClose={() => setOpenId(null)} onEdit={() => { startEdit(open); setOpenId(null) }} />}

      {edit && (
        <Modal title={edit.id ? `Edit – ${editing ? what(editing) : 'claim'}` : 'Report an incident'} onClose={() => setEdit(null)} wide>
          {!edit.id && <div className="mb-3"><Alert tone="blue">Report it here the same day, with whatever you have. Then add the photos and documents on the checklist that opens next. <b>Do not admit liability</b> and do not send the vehicle for repair before the insurer says so. Glass only: phone the {INCIDENT_CENTRE} first.</Alert></div>}
          <div className="grid gap-3 sm:grid-cols-3">
            {(!edit.id || admin) && <Field label="Vehicle"><Select value={edit.f.vehicle_id} onChange={(e) => set('vehicle_id', e.target.value)} className="w-full"><option value="">— not a vehicle —</option>{myVehicles.map((v) => <option key={v.id} value={v.id}>{v.registration} {v.make} {v.model}</option>)}</Select></Field>}
            {(!edit.id || admin) && !edit.f.vehicle_id && fld('asset_desc', 'Item (if not a vehicle)')}
            {(!edit.id || admin) && !isExternal && (admin || !edit.f.vehicle_id) && <Field label="Branch" hint={edit.f.vehicle_id ? "Blank = the vehicle's branch" : undefined}><Select value={edit.f.branch_id} onChange={(e) => set('branch_id', e.target.value)} className="w-full"><option value="">—</option>{m.branches.filter((b) => admin || myBranches.includes(b.id)).map((b) => <option key={b.id} value={b.id}>{b.code} {b.name}</option>)}</Select></Field>}
            <Field label="What kind of incident"><Select value={edit.f.incident_type} onChange={(e) => set('incident_type', e.target.value)} className="w-full">{TYPES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</Select></Field>
            {fld('incident_date', 'Date it happened', 'date')}{fld('incident_time', 'Time', 'time')}
            {fld('location', 'Where')}{fld('driver_name', 'Driver and passengers')}{fld('inspect_at', 'Where is the vehicle now')}
          </div>
          <div className="mt-3 grid gap-3 sm:grid-cols-2">
            {area('description', 'What happened', 3)}{area('damage', 'What is damaged', 3)}
            {area('third_party', 'Other party (name, phone, registration, insurer)', 2, 'Leave blank if nobody else was involved')}
            <div className="grid gap-3 sm:grid-cols-2">{fld('police_station', 'Police station')}{fld('police_case_no', 'Case / accident report no')}{fld('police_officer', 'Police officer')}{fld('police_report_date', 'Date reported to police', 'date')}</div>
          </div>
          {admin && <>
            <h4 className="mb-2 mt-4 font-display text-sm font-semibold text-brand-navy">Claim</h4>
            <div className="grid gap-3 sm:grid-cols-3">
              <Field label="Status"><Select value={edit.f.status} onChange={(e) => set('status', e.target.value)} className="w-full">{STATUSES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</Select></Field>
              {fld('owner_name', 'Our owner')}{fld('handler', 'Handler at broker / insurer')}
              {fld('reported_internal', 'Reported to head office', 'date')}{fld('reported_insurer', 'Lodged with the broker', 'date')}{fld('claim_no', 'Claim number')}
              {fld('insurer', 'Insurer / broker')}{fld('policy_no', 'Policy number')}{fld('closed_date', 'Closed', 'date')}
            </div>
            <div className="mt-3 grid gap-3 sm:grid-cols-[1fr_10rem]">{area('outstanding', 'Next action', 2)}{fld('next_action_due', 'Due', 'date')}</div>
            <h4 className="mb-2 mt-4 font-display text-sm font-semibold text-brand-navy">Money (incl. VAT)</h4>
            <div className="grid gap-3 sm:grid-cols-3">
              {fld('quote_amount', 'Repair quote', 'number')}{fld('authorised_amount', 'Authorised by insurer', 'number')}{fld('excess_amount', 'Excess', 'number')}
              {fld('invoice_amount', 'Final repair invoice', 'number')}{fld('settlement_amount', 'Paid by insurer', 'number')}{fld('paid_date', 'Date paid', 'date')}
              {fld('paid_ref', 'Bank reference')}{fld('recovery_from', 'Recover our share from')}{fld('recovery_amount', 'Amount to recover', 'number')}
              {fld('recovery_received', 'Recovered so far', 'number')}
            </div>
            <div className="mt-3">{area('insurer_reason', "Insurer's reason if not paid in full", 2)}</div>
          </>}
          <div className="mt-3 flex items-center gap-2"><Button disabled={busy} onClick={() => void save()}>{edit.id ? 'Save' : 'Report incident'}</Button><Button variant="secondary" onClick={() => setEdit(null)}>Cancel</Button>{err && <span className="text-xs text-red-600">{err}</span>}</div>
        </Modal>
      )}
      {library && <Modal title="Standard documents" onClose={() => setLibrary(false)} wide><ClaimLibrary admin={admin} /></Modal>}
    </Page>
  )
}

/** One claim: where it stands, the clock, the next action, the checklist with its files, the money and the progress log. */
function ClaimDetail({ c, m, title, admin, canAdd, userId, reload, onClose, onEdit }: { c: InsuranceClaim; m: Masters; title: string; admin: boolean; canAdd: boolean; userId: string | undefined; reload: () => PromiseLike<unknown>; onClose: () => void; onEdit: () => void }) {
  const fx = useClaimFiles(c.id, () => void reload())
  const [note, setNote] = useState(''); const [noteDate, setNoteDate] = useState(today()); const [internal, setInternal] = useState(false); const [busy, setBusy] = useState(false); const [err, setErr] = useState<string | null>(null)
  const [next, setNext] = useState(c.outstanding ?? ''); const [due, setDue] = useState(c.next_action_due ?? '')
  const v = c.vehicle_id ? m.vehicles.find((x) => x.id === c.vehicle_id) : undefined
  const closed = CLOSED.includes(c.status); const d = lodgeDeadline(c); const ex = excessGuide(c, v?.registration); const stage = stageOf(c); const cost = ourCost(c); const p = progress(c)
  const run = async (fn: () => PromiseLike<{ error: { message: string } | null }>) => { setBusy(true); setErr(null); const { error } = await fn(); setBusy(false); if (error) { setErr(error.message); return false } await reload(); return true }
  const addNote = async () => { if (note.trim() && await run(() => supabase.from('fleet_insurance_claim_events').insert({ claim_id: c.id, event_date: noteDate || today(), body: note.trim(), internal: admin && internal }))) { setNote(''); setNoteDate(today()); setInternal(false) } }
  async function setStatus(status: InsuranceClaim['status']) {
    if (await run(() => supabase.from('fleet_insurance_claims').update({ status, closed_date: CLOSED.includes(status) ? c.closed_date ?? today() : null, updated_at: new Date().toISOString() }).eq('id', c.id)))
      await run(() => supabase.from('fleet_insurance_claim_events').insert({ claim_id: c.id, event_date: today(), body: `Status changed to "${label(STATUSES, status)}".` }))
  }
  const saveNext = () => run(() => supabase.from('fleet_insurance_claims').update({ outstanding: next.trim() || null, next_action_due: due || null, updated_at: new Date().toISOString() }).eq('id', c.id))
  const facts = ([['When', `${fmtDate(c.incident_date)}${c.incident_time ? ` at ${c.incident_time}` : ''}`], ['Where', c.location], ['Driver / occupants', c.driver_name], ['Vehicle is at', c.inspect_at], ['Other party', c.third_party],
    ['Police', [c.police_station, c.police_case_no, c.police_officer, c.police_report_date ? `reported ${fmtDate(c.police_report_date)}` : ''].filter(Boolean).join(' · ')], ['Reported by', [c.reported_by_name, fmtDate(c.reported_internal)].filter(Boolean).join(' · ')],
    ['Lodged with broker', c.reported_insurer ? `${fmtDate(c.reported_insurer)} (day ${d.daysTaken})` : ''], ['Insurer / policy', [c.insurer, c.policy_no].filter(Boolean).join(' · ')], ['Claim number', c.claim_no], ['Handler', c.handler], ['Our owner', c.owner_name]] as [string, string | null][]).filter(([, x]) => x)
  const moneyRows = ([['Repair quote', rand(c.quote_amount)], ['Authorised by insurer', rand(c.authorised_amount)], ['Excess', rand(c.excess_amount)], ['Final repair invoice', rand(c.invoice_amount)], ['Paid by insurer', c.settlement_amount != null ? `${rand(c.settlement_amount)}${c.paid_date ? ` on ${fmtDate(c.paid_date)}` : ''}${c.paid_ref ? ` · ref ${c.paid_ref}` : ''}` : ''],
    ['Our cost', cost != null ? rand(cost) : ''], ['To recover', c.recovery_from || c.recovery_amount != null ? `${c.recovery_amount != null ? rand(c.recovery_amount) : ''} ${c.recovery_from ?? ''}${c.recovery_received != null ? ` · received ${rand(c.recovery_received)}` : ''}`.trim() : '']] as [string, string][]).filter(([, x]) => x)
  return (
    <Modal title={`${label(TYPES, c.incident_type)} – ${title}`} onClose={onClose} wide>
      <div className="space-y-3 text-sm">
        <div className="flex flex-wrap items-center gap-2"><Badge tone={statusTone(c.status)}>{label(STATUSES, c.status)}</Badge><span className="text-xs text-slate-500">{daysBetween(c.incident_date, c.closed_date)} days {closed ? 'to close' : 'open'} · checklist {p.done}/{p.total}</span>
          {admin && <span className="ml-auto flex flex-wrap items-center gap-2"><Select value={c.status} disabled={busy} onChange={(e) => void setStatus(e.target.value as InsuranceClaim['status'])}>{STATUSES.map(([s, l]) => <option key={s} value={s}>{l}</option>)}</Select>
            <a className="rounded-md border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50" href={brokerMailto(c, title, m.setting('claims_broker_email') || undefined)} title="Opens a mail to the broker's claims mailbox in your mail program; attach the files yourself">Mail to broker</a>
            <Button size="sm" variant="secondary" onClick={onEdit}>Edit details</Button></span>}
          {!admin && canAdd && <span className="ml-auto"><Button size="sm" variant="secondary" onClick={onEdit}>Edit incident details</Button></span>}</div>
        {!closed && <ol className="flex flex-wrap gap-1 text-[11px]">{STAGES.map((s, i) => <li key={s} className={`rounded-full px-2 py-0.5 ${i < stage ? 'bg-emerald-100 text-emerald-800' : i === stage ? 'bg-brand-purple text-white' : 'bg-slate-100 text-slate-400'}`}>{i < stage ? '✓ ' : ''}{s}</li>)}</ol>}
        {!closed && !d.lodged && <Alert tone={d.late ? 'red' : d.daysLeft <= 7 ? 'amber' : 'blue'}>{d.late ? <><b>The {REPORT_DAYS}-day window closed on {fmtDate(d.due)}</b> ({-d.daysLeft} days ago). Lodge with the broker today and explain the delay.</> : <><b>Lodge with the broker by {fmtDate(d.due)}</b> – {d.daysLeft} day{d.daysLeft === 1 ? '' : 's'} left. Send what you have; the rest can follow.</>}</Alert>}
        {d.lodged && d.late && !closed && <Alert tone="amber">Lodged on day {d.daysTaken}, after the {REPORT_DAYS}-day limit: the insurer may raise late reporting.</Alert>}
        {ex.belowExcess && !closed && <Alert tone="amber"><b>The amount ({rand(ex.basis)}) is at or below the minimum excess (R {money(ex.min)}).</b> The insurer will pay nothing for our own damage: repair at our cost and close as "Below excess". Still report it if another party was involved.</Alert>}
        {c.insurer_reason && <Alert tone={c.status === 'rejected' ? 'red' : 'blue'}><b>Insurer:</b> {c.insurer_reason}</Alert>}
        {admin && !closed ? (
          <div className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2"><div className="mb-1 text-xs font-semibold text-amber-900">Next action{c.owner_name ? ` – ${c.owner_name}` : ''}</div>
            <textarea className={box} rows={3} value={next} onChange={(e) => setNext(e.target.value)} placeholder="What must happen next, and who does it" />
            <div className="mt-1 flex flex-wrap items-center gap-2 text-xs"><span className="text-amber-900">Due</span><Input type="date" value={due} onChange={(e) => setDue(e.target.value)} className="w-40" /><Button size="sm" disabled={busy || (next === (c.outstanding ?? '') && due === (c.next_action_due ?? ''))} onClick={() => void saveNext()}>Save</Button>{c.next_action_due && c.next_action_due < today() && <b className="text-red-700">overdue</b>}</div></div>
        ) : c.outstanding ? <div className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2"><b>{closed ? 'Note' : 'Next action'}{c.owner_name && !closed ? ` – ${c.owner_name}` : ''}{c.next_action_due && !closed ? ` – due ${fmtDate(c.next_action_due)}` : ''}:</b> {c.outstanding}</div> : null}
        <dl className="grid gap-x-6 gap-y-1 sm:grid-cols-2">{facts.map(([k, x]) => <div key={k} className="flex gap-2"><dt className="w-36 shrink-0 text-slate-500">{k}</dt><dd className="min-w-0">{x}</dd></div>)}</dl>
        {c.description && <p className="whitespace-pre-wrap rounded-md bg-slate-50 px-3 py-2">{c.description}</p>}
        {c.damage && <p className="whitespace-pre-wrap rounded-md bg-slate-50 px-3 py-2"><b>Damage:</b> {c.damage}</p>}
        <div className="rounded-md border border-slate-200 px-3 py-2"><h4 className="mb-1 font-display font-semibold text-brand-navy">Money</h4>
          {moneyRows.length > 0 && <dl className="mb-1 grid gap-x-6 gap-y-1 sm:grid-cols-2">{moneyRows.map(([k, x]) => <div key={k} className="flex gap-2"><dt className="w-36 shrink-0 text-slate-500">{k}</dt><dd className={k === 'Our cost' ? 'font-semibold' : ''}>{x}</dd></div>)}</dl>}
          <p className="text-xs text-slate-500"><b>Excess on this kind of claim:</b> {ex.rule}{ex.estimate && c.excess_amount == null && ex.basis ? ` – about R ${money(ex.estimate)} on ${rand(ex.basis)}` : ''}.{ex.extra.length ? ` ${ex.extra.join('; ')}.` : ''} No car hire and no credit shortfall cover on the policy.</p></div>
        <h4 className="font-display font-semibold text-brand-navy">Checklist</h4>
        <ClaimChecklist claim={c} registration={v?.registration} fx={fx} canAdd={canAdd} canDeleteAll={admin} userId={userId} onChange={() => void reload()} />
        <ClaimFiles fx={fx} canAdd={canAdd} canDeleteAll={admin} userId={userId} />
        <h4 className="font-display font-semibold text-brand-navy">Progress</h4>
        <ul className="space-y-2">{events(c).map((e) => <li key={e.id} className="rounded-md border border-slate-200 px-3 py-2"><div className="mb-0.5 text-xs text-slate-500"><b className="text-slate-700">{fmtDate(e.event_date)}</b>{e.author_name ? ` · ${e.author_name}` : ''}{e.internal && <span className="ml-2 rounded bg-slate-200 px-1.5 text-[10px] font-semibold uppercase text-slate-600" title="Not shown to outside logins">internal</span>}</div><div className="whitespace-pre-wrap">{e.body}</div></li>)}{events(c).length === 0 && <li className="text-slate-500">No updates yet.</li>}</ul>
        {canAdd && <div className="space-y-2"><textarea className={box} rows={2} placeholder="Add a progress update…" value={note} onChange={(e) => setNote(e.target.value)} />
          <div className="flex flex-wrap items-center gap-2"><Input type="date" value={noteDate} onChange={(e) => setNoteDate(e.target.value)} className="w-40" />{admin && <label className="text-xs text-slate-500" title="An internal note is not shown to outside logins such as a subcontractor"><input type="checkbox" checked={internal} onChange={(e) => setInternal(e.target.checked)} /> internal note</label>}<Button size="sm" disabled={busy || !note.trim()} onClick={() => void addNote()}>Add update</Button>{err && <span className="text-xs text-red-600">{err}</span>}</div></div>}
        {!canAdd && err && <p className="text-xs text-red-600">{err}</p>}
      </div>
    </Modal>
  )
}
