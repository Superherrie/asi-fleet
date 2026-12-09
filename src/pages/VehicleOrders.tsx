import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react'
import { Navigate } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import { useAuth } from '../context/AuthContext'
import { NEW_VEHICLE_STATUSES, type Branch, type NewVehicle, type NewVehicleStatus } from '../lib/types'
import { fmtDate, money } from '../lib/format'
import { forecast, isOpen, lateLabel, PLAN, STATUS_LABEL, STATUS_TONE, todayIso, type DateKind, type Forecast } from '../lib/newVehiclePlan'
import { downloadWorkbook } from '../lib/xlsx'
import { Page, Card, Button, Table, Td, Badge, Select, Spinner, Empty, Stat, Input, Alert, Field } from '../components/ui'
import { Modal } from '../components/QueryThread'

type Tri = boolean | null
const triText = (v: Tri) => (v == null ? 'To confirm' : v ? 'Yes' : 'No')
const TriBadge = ({ v }: { v: Tri }) => <span className="whitespace-nowrap"><Badge tone={v == null ? 'amber' : v ? 'purple' : 'slate'}>{triText(v)}</Badge></span>
const KIND_NOTE: Record<DateKind, string> = { actual: 'done', given: '', estimate: 'estimate', if_ordered_today: 'if ordered today', not_needed: '' }
const SUPPLIERS = ['WesBank lease', 'Avis lease', 'Purchased']

function DateCell({ date, kind, note }: { date: string | null; kind: DateKind; note?: string }) {
  if (!date) return <span className="text-slate-400">{kind === 'not_needed' ? 'Not needed' : '—'}</span>
  const soft = kind === 'estimate' || kind === 'if_ordered_today'
  const label = note ?? KIND_NOTE[kind]
  return (
    <div className="whitespace-nowrap">
      <span className={soft ? 'italic text-slate-500' : kind === 'actual' ? 'font-medium text-emerald-700' : 'font-medium'}>{fmtDate(date)}</span>
      {label && <div className="text-[11px] text-slate-400">{label}</div>}
    </div>
  )
}

const fittings = (v: NewVehicle) => [v.roof_rack && 'roof rack', v.towbar && 'towbar', v.extras].filter(Boolean).join(', ')

/** New vehicles: every vehicle that is planned, on order or on its way to a branch, with what it must be fitted with and when it is expected, branded and handed over. */
export default function VehicleOrders() {
  const { isAdmin, canViewAll, hasBranches, loading: authLoading } = useAuth()
  const [rows, setRows] = useState<NewVehicle[] | null>(null); const [branches, setBranches] = useState<Branch[]>([])
  const [branch, setBranch] = useState<number | ''>(''); const [showClosed, setShowClosed] = useState(false)
  const [edit, setEdit] = useState<NewVehicle | 'new' | null>(null); const [msg, setMsg] = useState<string | null>(null)
  const load = useCallback(async () => {
    const [v, b] = await Promise.all([supabase.from('fleet_new_vehicles').select('*').order('id'), supabase.from('fleet_branches').select('*').order('code')])
    if (v.error) setMsg(v.error.message)
    setRows((v.data ?? []) as NewVehicle[]); setBranches((b.data ?? []) as Branch[])
  }, [])
  useEffect(() => { void load() }, [load])

  const today = todayIso()
  const code = useCallback((id: number | null) => branches.find((b) => b.id === id)?.code ?? '—', [branches])
  const all = useMemo(() => (rows ?? []).map((v) => ({ v, f: forecast(v, today) })), [rows, today])
  const open = all.filter((x) => isOpen(x.v.status))
  const shown = useMemo(() => all
    .filter((x) => (showClosed || isOpen(x.v.status)) && (branch === '' || x.v.branch_id === branch))
    .sort((a, b) => Number(!isOpen(a.v.status)) - Number(!isOpen(b.v.status)) || (a.v.needed_by ?? '9999').localeCompare(b.v.needed_by ?? '9999') || a.v.id - b.v.id), [all, showClosed, branch])
  const count = (...s: NewVehicleStatus[]) => open.filter((x) => s.includes(x.v.status)).length
  const late = open.filter((x) => (x.f.lateDays ?? 0) > 0).length
  const usedBranches = branches.filter((b) => (rows ?? []).some((v) => v.branch_id === b.id))

  function exportList() {
    const head = ['Branch', 'Vehicle', 'For', 'Replaces', 'Supplier', 'Reference', 'Rental excl VAT', 'Status', 'Needed by', 'Ordered on', 'Delivery in Johannesburg', '', 'Canopy', 'Roof rack', 'Towbar', 'Mine spec', 'Other fittings', 'Branding', '', 'At the branch', '', 'Days late', 'Insurance added', 'Tracking ordered', 'Fuel card ordered', 'Registration', 'Notes']
    const body = shown.map(({ v, f }) => [code(v.branch_id), v.description, v.for_whom, v.replaces, v.supplier, v.reference, v.monthly_rental, STATUS_LABEL[v.status], fmtDate(v.needed_by), fmtDate(v.ordered_on),
      fmtDate(f.delivery), KIND_NOTE[f.deliveryKind], triText(v.canopy), triText(v.roof_rack), triText(v.towbar), triText(v.mine_spec), v.extras, v.branding === false ? 'Not needed' : fmtDate(f.branding), f.brandingKind === 'given' ? (v.branding_booked ? 'booked' : 'planned') : KIND_NOTE[f.brandingKind],
      fmtDate(f.branch), KIND_NOTE[f.branchKind], f.lateDays != null && f.lateDays > 0 ? f.lateDays : null, v.insurance_added ? 'Yes' : 'No', v.tracking_ordered ? 'Yes' : 'No', v.fuel_card_ordered ? 'Yes' : 'No', v.registration, v.notes])
    downloadWorkbook([{ name: 'New vehicles', rows: [head, ...body], widths: [8, 38, 24, 26, 16, 22, 14, 16, 12, 12, 14, 14, 11, 11, 11, 11, 24, 12, 14, 12, 14, 9, 12, 12, 12, 13, 60] }], `New vehicles ${today}.xlsx`)
  }

  if (authLoading) return null
  if (!(isAdmin || canViewAll || hasBranches)) return <Navigate to="/" replace />
  return (
    <Page title="New vehicles" subtitle="Every vehicle that is planned, on order or on its way to a branch: what it must be fitted with, when it is expected in Johannesburg, when it is branded and when it gets to the branch."
      actions={<>
        <Select value={branch} onChange={(e) => setBranch(e.target.value ? Number(e.target.value) : '')}><option value="">All branches</option>{usedBranches.map((b) => <option key={b.id} value={b.id}>{b.code} — {b.name}</option>)}</Select>
        <label className="flex items-center gap-1 text-sm text-slate-600"><input type="checkbox" checked={showClosed} onChange={(e) => setShowClosed(e.target.checked)} /> Show delivered and cancelled</label>
        <Button variant="secondary" size="sm" onClick={exportList} disabled={!shown.length}>Export to Excel</Button>
        {isAdmin && <Button size="sm" onClick={() => setEdit('new')}>Add a vehicle</Button>}
      </>}>
      {msg && <div className="mb-3"><Alert tone="red">{msg}</Alert></div>}
      {rows == null ? <Spinner /> : (
        <>
          <div className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
            <Stat label="Still to order" value={count('planned', 'quoted')} sub="Planned or quoted" />
            <Stat label="On order" value={count('ordered', 'on_its_way')} sub="Ordered or on its way" tone="purple" />
            <Stat label="Here, being made ready" value={count('delivered', 'branding', 'ready')} sub="Delivered, at branding or ready" tone="teal" />
            <Stat label="Late for the branch" value={late} sub="Gets there after the day it is needed" tone="pink" />
          </div>
          <Card>
            {!shown.length ? <Empty>{rows.length ? 'Nothing to show with these filters.' : isAdmin ? 'No vehicles yet. Use "Add a vehicle" to start the list.' : 'No new vehicles are planned for your branches.'}</Empty> : (
              <Table head={['Branch', 'Vehicle', 'Supplier', 'Status', 'Needed by', 'Delivery in Johannesburg', 'Canopy', 'Mine spec', 'Branding', 'At the branch', 'Before delivery', ...(isAdmin ? [''] : [])]}>
                {shown.map(({ v, f }) => <Row key={v.id} v={v} f={f} code={code(v.branch_id)} onEdit={isAdmin ? () => setEdit(v) : undefined} />)}
              </Table>
            )}
            <p className="mt-3 text-xs text-slate-500">
              A date in italics is worked out, not confirmed: {PLAN.build / 7} weeks from the order to delivery in Johannesburg (or the delivery time the dealer quoted), {PLAN.brand / 7} week for branding,
              {' '}{PLAN.mineSpec / 7} week for mine spec fittings and {PLAN.move / 7} week to get the vehicle to its branch. "If ordered today" means the order has not been placed yet. A date that is typed in replaces the estimate.
            </p>
          </Card>
        </>
      )}
      {edit && <EditVehicle v={edit === 'new' ? null : edit} branches={branches} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); void load() }} />}
    </Page>
  )
}

function Row({ v, f, code, onEdit }: { v: NewVehicle; f: Forecast; code: string; onEdit?: () => void }) {
  const closed = !isOpen(v.status); const fit = fittings(v)
  const check = (ok: boolean, label: string) => <span className={`mr-1 inline-block rounded px-1.5 py-0.5 text-[11px] font-medium ${ok ? 'bg-emerald-100 text-emerald-800' : 'bg-slate-100 text-slate-500'}`}>{ok ? '✓ ' : ''}{label}</span>
  return (
    <tr className={closed ? 'text-slate-400' : ''}>
      <Td className="whitespace-nowrap font-medium">{code}</Td>
      <Td className="min-w-[16rem]">
        <div className="font-medium text-brand-navy">{v.description}{v.registration && <span className="ml-2 font-normal text-slate-500">{v.registration}</span>}</div>
        {(v.for_whom || v.replaces) && <div className="text-xs text-slate-500">{[v.for_whom && `For ${v.for_whom}`, v.replaces && `Replaces ${v.replaces}`].filter(Boolean).join(' · ')}</div>}
        {fit && <div className="text-xs text-slate-500">Also: {fit}</div>}
        {v.notes && <div className="mt-0.5 text-xs text-slate-500">{v.notes}</div>}
      </Td>
      <Td className="min-w-[9rem]">
        <div>{v.supplier ?? '—'}</div>
        {v.reference && <div className="text-xs text-slate-500">{v.reference}</div>}
        {v.monthly_rental != null && <div className="text-xs text-slate-500">R {money(v.monthly_rental)} a month excl VAT</div>}
      </Td>
      <Td><Badge tone={STATUS_TONE[v.status]}>{STATUS_LABEL[v.status]}</Badge>{v.ordered_on && <div className="mt-0.5 whitespace-nowrap text-[11px] text-slate-400">ordered {fmtDate(v.ordered_on)}</div>}</Td>
      <Td className="whitespace-nowrap">{v.needed_by ? fmtDate(v.needed_by) : <span className="text-slate-400">—</span>}</Td>
      <Td><DateCell date={f.delivery} kind={f.deliveryKind} note={f.deliveryKind === 'given' ? 'expected' : f.deliveryKind === 'actual' ? 'delivered' : undefined} /></Td>
      <Td><TriBadge v={v.canopy} /></Td>
      <Td><TriBadge v={v.mine_spec} /></Td>
      <Td className="whitespace-nowrap">{v.branding == null && v.status !== 'cancelled' ? <Badge tone="amber">To confirm</Badge> : <DateCell date={f.branding} kind={f.brandingKind} note={f.brandingKind === 'given' ? (v.branding_booked ? 'booked' : 'planned') : f.brandingKind === 'actual' ? 'branded' : undefined} />}</Td>
      <Td>
        <DateCell date={f.branch} kind={f.branchKind} note={f.branchKind === 'given' ? 'planned' : f.branchKind === 'actual' ? 'handed over' : undefined} />
        {!closed && f.lateDays != null && (f.lateDays > 0 ? <Badge tone="red">{lateLabel(f.lateDays)}</Badge> : <Badge tone="green">In time</Badge>)}
      </Td>
      <Td className="min-w-[10rem]">{v.status === 'cancelled' ? null : <>{check(v.insurance_added, 'Insurance')}{check(v.tracking_ordered, 'Tracking')}{check(v.fuel_card_ordered, 'Fuel card')}</>}</Td>
      {onEdit && <Td><Button variant="ghost" size="sm" onClick={onEdit}>Edit</Button></Td>}
    </tr>
  )
}

// ---------------------------------------------------------------- add / edit
type Form = Omit<NewVehicle, 'id' | 'updated_by_name' | 'created_at' | 'updated_at'>
const BLANK: Form = {
  branch_id: null, description: '', for_whom: null, replaces: null, supplier: 'WesBank lease', reference: null, monthly_rental: null, status: 'planned',
  needed_by: null, ordered_on: null, lead_weeks: null, expected_date: null, delivered_on: null, canopy: null, roof_rack: null, towbar: null, mine_spec: null, branding: true, extras: null,
  branding_date: null, branding_booked: false, branded_on: null, branch_date: null, at_branch_on: null, insurance_added: false, tracking_ordered: false, fuel_card_ordered: false, registration: null, notes: null,
}

function EditVehicle({ v, branches, onClose, onSaved }: { v: NewVehicle | null; branches: Branch[]; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState<Form>(() => (v ? (Object.fromEntries((Object.keys(BLANK) as (keyof Form)[]).map((k) => [k, v[k]])) as Form) : BLANK))
  const [busy, setBusy] = useState(false); const [err, setErr] = useState<string | null>(null)
  const set = <K extends keyof Form>(k: K, val: Form[K]) => setF((p) => ({ ...p, [k]: val }))
  const text = (k: 'description' | 'for_whom' | 'replaces' | 'supplier' | 'reference' | 'extras' | 'registration' | 'notes', list?: string) =>
    <Input className="w-full" list={list} value={f[k] ?? ''} onChange={(e) => set(k, k === 'description' ? e.target.value : (e.target.value || null))} />
  const day = (k: 'needed_by' | 'ordered_on' | 'expected_date' | 'delivered_on' | 'branding_date' | 'branded_on' | 'branch_date' | 'at_branch_on') =>
    <Input type="date" className="w-full" value={f[k] ?? ''} onChange={(e) => set(k, e.target.value || null)} />
  const tri = (k: 'canopy' | 'roof_rack' | 'towbar' | 'mine_spec' | 'branding') =>
    <Select className="w-full" value={f[k] == null ? '' : f[k] ? 'y' : 'n'} onChange={(e) => set(k, e.target.value === '' ? null : e.target.value === 'y')}><option value="">To confirm</option><option value="y">Yes</option><option value="n">No</option></Select>
  const tick = (k: 'branding_booked' | 'insurance_added' | 'tracking_ordered' | 'fuel_card_ordered', label: string) =>
    <label className="flex items-center gap-2 text-sm text-slate-700"><input type="checkbox" checked={f[k]} onChange={(e) => set(k, e.target.checked)} /> {label}</label>
  // moving a vehicle to a new step fills in today's date for that step when the date is still empty
  function setStatus(s: NewVehicleStatus) {
    const t = todayIso()
    setF((p) => ({
      ...p, status: s,
      ordered_on: p.ordered_on ?? (s === 'ordered' || s === 'on_its_way' ? t : null),
      delivered_on: p.delivered_on ?? (['delivered', 'branding', 'ready', 'at_branch'].includes(s) ? t : null),
      branded_on: p.branded_on ?? (p.branding !== false && (s === 'ready' || s === 'at_branch') ? t : null),
      at_branch_on: p.at_branch_on ?? (s === 'at_branch' ? t : null),
    }))
  }
  async function save() {
    if (!f.description.trim()) { setErr('Give the vehicle a description, for example "Mahindra Pik Up S6 double cab 4x2".'); return }
    setBusy(true); setErr(null)
    const row = { ...f, description: f.description.trim(), registration: f.registration ? f.registration.replace(/\s+/g, '').toUpperCase() : null }
    const { error } = v ? await supabase.from('fleet_new_vehicles').update(row).eq('id', v.id) : await supabase.from('fleet_new_vehicles').insert(row)
    setBusy(false)
    if (error) setErr(error.message); else onSaved()
  }
  async function remove() {
    if (!v || !window.confirm(`Remove "${v.description}" from the list? Use the status "Cancelled" instead if you want to keep the history.`)) return
    setBusy(true); const { error } = await supabase.from('fleet_new_vehicles').delete().eq('id', v.id); setBusy(false)
    if (error) setErr(error.message); else onSaved()
  }
  const group = (title: string, children: ReactNode) => <div className="mb-4"><h4 className="mb-2 border-b border-brand-hairline pb-1 text-xs font-semibold uppercase tracking-wide text-brand-purple">{title}</h4><div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">{children}</div></div>
  return (
    <Modal title={v ? 'Edit new vehicle' : 'Add a new vehicle'} onClose={onClose} wide>
      <datalist id="nv-suppliers">{SUPPLIERS.map((s) => <option key={s} value={s} />)}</datalist>
      {group('Vehicle', <>
        <Field label="Vehicle"><Input className="w-full" value={f.description} placeholder="Mahindra Pik Up S6 double cab 4x2" onChange={(e) => set('description', e.target.value)} /></Field>
        <Field label="Branch"><Select className="w-full" value={f.branch_id ?? ''} onChange={(e) => set('branch_id', e.target.value ? Number(e.target.value) : null)}><option value="">Not decided</option>{branches.filter((b) => b.active).map((b) => <option key={b.id} value={b.id}>{b.code} — {b.name}</option>)}</Select></Field>
        <Field label="Status"><Select className="w-full" value={f.status} onChange={(e) => setStatus(e.target.value as NewVehicleStatus)}>{NEW_VEHICLE_STATUSES.map((s) => <option key={s} value={s}>{STATUS_LABEL[s]}</option>)}</Select></Field>
        <Field label="For (driver or team)">{text('for_whom')}</Field>
        <Field label="Replaces" hint="Registration of the vehicle it replaces">{text('replaces')}</Field>
        <Field label="Registration" hint="Once it is known">{text('registration')}</Field>
      </>)}
      {group('Order', <>
        <Field label="Supplier">{text('supplier', 'nv-suppliers')}</Field>
        <Field label="Quote or order number">{text('reference')}</Field>
        <Field label="Rental a month, excl VAT"><Input type="number" step="0.01" min="0" className="w-full" value={f.monthly_rental ?? ''} onChange={(e) => set('monthly_rental', e.target.value === '' ? null : Number(e.target.value))} /></Field>
        <Field label="Needed at the branch by">{day('needed_by')}</Field>
        <Field label="Ordered on">{day('ordered_on')}</Field>
        <Field label="Delivery time quoted, in weeks" hint={`Empty = ${PLAN.build / 7} weeks`}><Input type="number" min="0" max="104" className="w-full" value={f.lead_weeks ?? ''} onChange={(e) => set('lead_weeks', e.target.value === '' ? null : Math.round(Number(e.target.value)))} /></Field>
        <Field label="Expected in Johannesburg" hint="The date the dealer confirmed">{day('expected_date')}</Field>
        <Field label="Delivered on">{day('delivered_on')}</Field>
      </>)}
      {group('Fittings', <>
        <Field label="Canopy required">{tri('canopy')}</Field>
        <Field label="Mine spec required">{tri('mine_spec')}</Field>
        <Field label="Roof rack">{tri('roof_rack')}</Field>
        <Field label="Towbar">{tri('towbar')}</Field>
        <Field label="Other fittings" hint="Radio, rubberising, smash and grab ...">{text('extras')}</Field>
      </>)}
      {group('Branding and handover', <>
        <Field label="Branding required">{tri('branding')}</Field>
        <Field label="Branding date" hint="Empty = a week after delivery">{day('branding_date')}</Field>
        <div className="flex items-end pb-2">{tick('branding_booked', 'Branding slot is booked')}</div>
        <Field label="Branded on">{day('branded_on')}</Field>
        <Field label="Planned date at the branch" hint="Empty = worked out">{day('branch_date')}</Field>
        <Field label="Handed over at the branch on">{day('at_branch_on')}</Field>
      </>)}
      {group('Before delivery', <>
        {tick('insurance_added', 'Added to the insurance')}
        {tick('tracking_ordered', 'Tracking unit ordered')}
        {tick('fuel_card_ordered', 'Fuel card ordered')}
      </>)}
      <Field label="Notes"><textarea className="w-full rounded-md border border-slate-300 px-2 py-1.5 text-sm focus:border-brand-lilac focus:outline-none" rows={3} value={f.notes ?? ''} onChange={(e) => set('notes', e.target.value || null)} /></Field>
      {err && <div className="mt-3"><Alert tone="red">{err}</Alert></div>}
      <div className="mt-4 flex items-center gap-2">
        <Button onClick={() => void save()} disabled={busy}>{busy ? 'Saving…' : 'Save'}</Button>
        <Button variant="secondary" onClick={onClose} disabled={busy}>Cancel</Button>
        {v && <Button variant="ghost" className="ml-auto text-red-600" onClick={() => void remove()} disabled={busy}>Remove from the list</Button>}
        {v && <span className="text-xs text-slate-400">Last changed {fmtDate(v.updated_at)}{v.updated_by_name ? ` by ${v.updated_by_name}` : ''}</span>}
      </div>
    </Modal>
  )
}
