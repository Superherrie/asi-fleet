import { useCallback, useEffect, useMemo, useState } from 'react'
import type { ReactNode } from 'react'
import { supabase } from '../../lib/supabase'
import { useAuth } from '../../context/AuthContext'
import type { Masters } from '../../hooks/useMasters'
import { readWorkbook } from '../../lib/parsers'
import { vehicleIndex } from '../../lib/match'
import { fmtDate, money, num, periodLabel } from '../../lib/format'
import { downloadWorkbook } from '../../lib/xlsx'
import { CARTRACK_FILE_LABEL, cartrackFindings, contactSummary, healthTone, isBackupTag, matchVehicle, mergeCartrack, parseCartrackWorkbook, type CartrackFile, type CartrackFileKind, type ContactRow, type UnitV } from '../../lib/cartrackHealth'
import type { CartrackReport, CartrackUnit, Staff, TrackingLine, Vehicle } from '../../lib/types'
import { Card, Button, FileDrop, Table, Td, Money, Alert, Badge, Input, Field, Select, Spinner, Stat, Empty } from '../../components/ui'

const KINDS: CartrackFileKind[] = ['health', 'contracts', 'active']
const today = () => new Date().toISOString().slice(0, 10)
const when = (v: string | null) => (v ? `${fmtDate(v)}${v.length > 10 ? ' ' + v.slice(11, 16) : ''}` : '')

/** Fleet → Tracker health: load Cartrack's monthly health-report workbooks and see what they say against the fleet master. */
export default function TrackerHealth({ m }: { m: Masters }) {
  const { isAdmin, profile } = useAuth()
  const [reports, setReports] = useState<CartrackReport[] | null>(null); const [reportId, setReportId] = useState<number | null>(null)
  const [units, setUnits] = useState<CartrackUnit[] | null>(null); const [contacts, setContacts] = useState<ContactRow[]>([])
  const [billed, setBilled] = useState<TrackingLine[]>([]); const [staff, setStaff] = useState<Staff[]>([])
  const [files, setFiles] = useState<CartrackFile[]>([]); const [date, setDate] = useState(today()); const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<{ tone: 'red' | 'green' | 'amber'; text: string } | null>(null)
  const [q, setQ] = useState(''); const [state, setState] = useState('Active'); const [showUnbilled, setShowUnbilled] = useState(false)

  const loadReports = useCallback(async (pick?: number) => {
    const { data } = await supabase.from('fleet_cartrack_reports').select('*').order('report_date', { ascending: false })
    const list = (data ?? []) as CartrackReport[]; setReports(list); setReportId((cur) => pick ?? (cur && list.some((r) => r.id === cur) ? cur : list[0]?.id ?? null))
  }, [])
  useEffect(() => { void loadReports() }, [loadReports])
  // the last Cartrack invoice loaded under Imports → Tracking, and the staff list (for the emergency contacts)
  useEffect(() => {
    void supabase.from('fleet_tracking_lines').select('period').ilike('provider', 'cartrack%').order('period', { ascending: false }).limit(1).then(async ({ data }) => {
      const p = data?.[0]?.period; if (!p) return
      const { data: lines } = await supabase.from('fleet_tracking_lines').select('*').ilike('provider', 'cartrack%').eq('period', p)
      setBilled((lines ?? []) as TrackingLine[])
    })
    if (isAdmin) void supabase.from('fleet_staff').select('*').eq('kind', 'person').then(({ data }) => setStaff((data ?? []) as Staff[]))
  }, [isAdmin])
  useEffect(() => {
    if (reportId == null) { setUnits(reports ? [] : null); setContacts([]); return }
    setUnits(null)
    void supabase.from('fleet_cartrack_units').select('*').eq('report_id', reportId).order('id').then(({ data }) => setUnits((data ?? []) as CartrackUnit[]))
    if (isAdmin) void supabase.from('fleet_cartrack_contacts').select('reg,position,name').eq('report_id', reportId).then(({ data }) => setContacts((data ?? []) as ContactRow[]))
  }, [reportId, reports, isAdmin])

  const index = useMemo(() => vehicleIndex(m.vehicles), [m.vehicles])
  const f = useMemo(() => cartrackFindings(units ?? [], m.vehicles, index, billed), [units, m.vehicles, index, billed])
  const people = useMemo(() => contactSummary(contacts, staff), [contacts, staff])
  const report = reports?.find((r) => r.id === reportId) ?? null
  const healthCount = (st: string) => f.active.filter((u) => u.health_status === st).length
  const veh = (v?: Vehicle) => (v ? `${v.year ?? ''} ${v.make ?? ''} ${v.model ?? ''}`.trim() : '')
  const left = (v?: Vehicle) => (v && !v.active ? `${v.disposal_type ?? 'inactive'}${v.disposal_date ? ' ' + fmtDate(v.disposal_date) : ''}` : '')

  // ---------------------------------------------------------------- load a new report
  const snap = useMemo(() => mergeCartrack(files), [files])
  const reportDate = snap.reportDate ?? date
  async function onFile(file: File) {
    setMsg(null)
    try {
      const p = parseCartrackWorkbook(await readWorkbook(file), file.name)
      if (!p) { setMsg({ tone: 'red', text: `${file.name} is not one of Cartrack's three reports (Health Report, All Contract Analysis Report, Active Vehicle List Report).` }); return }
      setFiles((cur) => [...cur.filter((x) => x.kind !== p.kind), p])
    } catch (e) { setMsg({ tone: 'red', text: `${file.name}: ${(e as Error).message}` }) }
  }
  async function commit() {
    setBusy(true); setMsg(null)
    try {
      const del = await supabase.from('fleet_cartrack_reports').delete().eq('report_date', reportDate); if (del.error) throw del.error
      const user = (await supabase.auth.getUser()).data.user
      const ins = await supabase.from('fleet_cartrack_reports').insert({ report_date: reportDate, account: snap.account, file_names: files.map((x) => x.name).join(', '), unit_count: snap.units.filter((u) => u.contract_state === 'Active').length, loaded_by: user?.id, loaded_by_name: profile?.full_name || profile?.email || null }).select('id').single()
      if (ins.error) throw ins.error
      const id = ins.data.id as number
      const rows = snap.units.map((u) => ({ ...u, report_id: id, vehicle_id: matchVehicle(index, u.reg)?.id ?? null }))
      for (let i = 0; i < rows.length; i += 500) { const { error } = await supabase.from('fleet_cartrack_units').insert(rows.slice(i, i + 500)); if (error) throw error }
      const who = snap.contacts.map((c) => ({ ...c, report_id: id }))
      for (let i = 0; i < who.length; i += 500) { const { error } = await supabase.from('fleet_cartrack_contacts').insert(who.slice(i, i + 500)); if (error) throw error }
      setFiles([]); await loadReports(id)
      setMsg({ tone: 'green', text: `Loaded the Cartrack report of ${fmtDate(reportDate)}: ${rows.length} contracts, ${rows.filter((u) => u.contract_state === 'Active').length} active units.` })
    } catch (e) { setMsg({ tone: 'red', text: (e as Error).message }) } finally { setBusy(false) }
  }

  // ---------------------------------------------------------------- all units table + export
  const all: UnitV[] = useMemo(() => (units ?? []).map((u) => ({ ...u, vehicle: matchVehicle(index, u.reg) })), [units, index])
  const states = useMemo(() => [...new Set(all.map((u) => u.contract_state))].sort(), [all])
  const shown = all.filter((u) => (!state || u.contract_state === state) && (!q || `${u.reg} ${u.vehicle?.registration ?? ''} ${veh(u.vehicle)} ${u.package ?? ''} ${u.health_status ?? ''} ${m.bm.code(u.vehicle?.branch_id ?? null)}`.toLowerCase().includes(q.toLowerCase())))
  function exportXlsx() {
    const row = (u: UnitV): (string | number | null)[] => [u.reg, u.vehicle?.registration ?? null, veh(u.vehicle), u.vehicle ? m.bm.code(u.vehicle.branch_id) : null, u.vehicle?.driver_name ?? null, u.vehicle ? (u.vehicle.active ? 'in the fleet' : left(u.vehicle)) : 'not on the fleet master', u.contract_state, u.package, u.subscription, u.health_status, u.battery_v, when(u.last_ignition), u.odometer, u.contract_start, u.fitment_date]
    const head = ['Cartrack reg', 'Fleet reg', 'Vehicle', 'Branch', 'Driver', 'Fleet master', 'Contract', 'Package', 'Fee incl VAT', 'Status', 'Battery V', 'Last ignition', 'Odometer', 'Contract start', 'Fitted']
    const w = [16, 12, 26, 8, 22, 22, 18, 26, 11, 20, 9, 16, 10, 13, 12]
    downloadWorkbook([
      { name: 'Cancel', rows: [head, ...f.gone.map(row)], widths: w },
      { name: 'Needs attention', rows: [head, ...f.attention.map(row)], widths: w },
      { name: 'No Cartrack unit', rows: [['Reg', 'Vehicle', 'Branch', 'Driver', 'Tracker on the fleet master', 'Fitment waiting'], ...f.noUnit.map(({ vehicle: v, pending }): (string | number | null)[] => [v.registration, veh(v), m.bm.code(v.branch_id), v.driver_name, v.tracking_provider, pending ? 'yes' : ''])], widths: [12, 26, 8, 22, 24, 14] },
      { name: 'Not on last invoice', rows: [head, ...f.unbilled.map(row)], widths: w },
      { name: 'All contracts', rows: [head, ...all.map(row)], widths: w },
    ], `Cartrack health ${report?.report_date ?? ''}.xlsx`)
  }

  if (reports === null) return <Spinner />
  const unitTable = (list: UnitV[], extra?: (u: UnitV) => ReactNode, extraHead?: string) => (
    <Table head={['Reg', 'Vehicle', 'Branch', 'Driver', 'Package', 'Fee', 'Status', 'Battery', 'Last ignition', ...(extraHead ? [extraHead] : [])]}>
      {list.map((u, i) => (
        <tr key={i}>
          <Td><div className="font-medium">{u.vehicle?.registration ?? u.reg}</div>{u.vehicle && u.vehicle.registration !== u.reg && <div className="text-xs text-slate-500">Cartrack: {u.reg}</div>}</Td>
          <Td className="text-xs">{veh(u.vehicle) || <Badge tone="amber">not on master</Badge>}{left(u.vehicle) && <div className="text-amber-700">{left(u.vehicle)}</div>}</Td>
          <Td>{u.vehicle ? m.bm.code(u.vehicle.branch_id) : ''}</Td><Td className="text-xs">{u.vehicle?.active ? u.vehicle.driver_name ?? <span className="text-slate-400">pool</span> : ''}</Td>
          <Td className="text-xs">{u.package}</Td><Td num><Money v={u.subscription} /></Td>
          <Td>{u.health_status ? <Badge tone={healthTone(u.health_status)}>{u.health_status}</Badge> : <span className="text-xs text-slate-400">not on the health report</span>}</Td>
          <Td num className={u.battery_v != null && u.battery_v < 11.8 && !isBackupTag(u) ? 'font-semibold text-red-700' : ''}>{u.battery_v != null ? `${num(u.battery_v, 2)} V` : ''}</Td>
          <Td className="whitespace-nowrap text-xs">{when(u.last_ignition) || <span className="text-slate-400">none reported</span>}</Td>
          {extra && <Td className="text-xs">{extra(u)}</Td>}
        </tr>
      ))}
    </Table>
  )
  return (
    <div className="space-y-4">
      {isAdmin && (
        <Card title="Load Cartrack's health report">
          <p className="mb-3 text-sm text-slate-600">Cartrack's account manager mails three workbooks each month (subject "Health Report" with our account number). Drop all three here: the <b>Health Report</b>, the <b>All Contract Analysis Report</b> and the <b>Active Vehicle List Report</b>. They are saved as one dated snapshot; loading the same report date again replaces it. Nothing on the fleet master changes.</p>
          <FileDrop multiple accept=".xls,.xlsx" onFile={(file) => void onFile(file)} label="Drop the three Cartrack .xls files here or click to choose" />
          {msg && <div className="mt-3"><Alert tone={msg.tone}>{msg.text}</Alert></div>}
          {files.length > 0 && (
            <div className="mt-3 space-y-3">
              <div className="flex flex-wrap gap-2 text-sm">{KINDS.map((k) => { const x = files.find((y) => y.kind === k); return <span key={k} className={`rounded-md border px-2 py-1 ${x ? 'border-emerald-300 bg-emerald-50 text-emerald-800' : 'border-amber-300 bg-amber-50 text-amber-800'}`}>{x ? '✓' : '–'} {CARTRACK_FILE_LABEL[k]}{x ? `: ${(x.health ?? x.contracts ?? x.active ?? []).length} rows` : ' not dropped yet'}</span> })}</div>
              {files.length < 3 && <Alert tone="amber">Only {files.length} of the 3 reports {files.length === 1 ? 'is' : 'are'} here. You can load what you have, but the comparison is complete only with all three.</Alert>}
              {snap.warnings.length > 0 && <Alert tone="amber">{snap.warnings.slice(0, 6).join(' ')}{snap.warnings.length > 6 ? ` … and ${snap.warnings.length - 6} more.` : ''}</Alert>}
              <div className="flex flex-wrap items-end gap-3">
                {snap.reportDate ? <span className="text-sm text-slate-600">Report date <b>{fmtDate(snap.reportDate)}</b> (from the Health Report) · account {snap.account ?? '?'}</span> : <Field label="Report date (no Health Report dropped)"><Input type="date" value={date} onChange={(e) => setDate(e.target.value)} /></Field>}
                <Button disabled={busy || !snap.units.length} onClick={() => void commit()}>{reports.some((r) => r.report_date === reportDate) ? 'Replace' : 'Load'} the report of {fmtDate(reportDate)}</Button>
                <Button variant="ghost" onClick={() => { setFiles([]); setMsg(null) }}>Clear</Button>
              </div>
            </div>
          )}
        </Card>
      )}
      {!report ? <Empty>No Cartrack health report has been loaded yet.</Empty> : units === null ? <Spinner /> : (
        <>
          <div className="flex flex-wrap items-center gap-3">
            <Select value={reportId ?? ''} onChange={(e) => setReportId(Number(e.target.value))}>{reports.map((r) => <option key={r.id} value={r.id}>Report of {fmtDate(r.report_date)}</option>)}</Select>
            <span className="text-xs text-slate-500">{report.file_names ? `${report.file_names.split(', ').length} file${report.file_names.includes(', ') ? 's' : ''}` : ''} loaded {fmtDate(report.loaded_at)}{report.loaded_by_name ? ` by ${report.loaded_by_name}` : ''}. Compared with the fleet master as it is today.</span>
            <Button variant="secondary" size="sm" className="ml-auto" onClick={exportXlsx}>Export to Excel</Button>
          </div>
          <div className="grid gap-3 sm:grid-cols-4">
            <Stat label="Active units" value={f.active.length} sub={`${healthCount('Healthy')} healthy · R ${money(f.monthly)} a month incl VAT`} />
            <Stat label="To cancel" value={f.gone.length} sub={`on vehicles that left the fleet · R ${money(f.gone.reduce((t, u) => t + (u.subscription ?? 0), 0))} a month`} tone={f.gone.length ? 'pink' : undefined} />
            <Stat label="Need attention" value={f.attention.length} sub="battery, no data or little use, on vehicles we have" tone="purple" />
            <Stat label="No Cartrack unit" value={f.noUnit.length} sub="active vehicles without an active unit" tone="teal" />
          </div>

          <Card title={`Units on vehicles that left the fleet (${f.gone.length})`}>
            <p className="mb-2 text-sm text-slate-600">Cartrack still has an active contract on these, but the fleet master shows the vehicle as sold or returned. Send Cartrack a cancellation for each (returned Avis vehicles: ask Cartrack to take them off the account).</p>
            {f.gone.length ? unitTable(f.gone, (u) => (billed.length ? (f.unbilled.includes(u) ? 'no' : 'yes') : ''), billed.length ? `On ${f.billedPeriod ? periodLabel(f.billedPeriod) : 'last'} invoice` : undefined) : <Empty>None.</Empty>}
          </Card>

          <Card title={`Units that need attention (${f.attention.length})`}>
            <p className="mb-2 text-sm text-slate-600">Vehicles we still have whose unit is not healthy. "Check vehicle battery" and "No data" need the branch to look at the vehicle; "Limited usage" is normal for a vehicle that stood. Backup tags are left out.</p>
            {f.attention.length ? unitTable([...f.attention].sort((a, b) => (healthTone(a.health_status) === 'red' ? 0 : 1) - (healthTone(b.health_status) === 'red' ? 0 : 1) || (a.vehicle ? m.bm.code(a.vehicle.branch_id) : '').localeCompare(b.vehicle ? m.bm.code(b.vehicle.branch_id) : ''))) : <Empty>Every unit on a vehicle we have is healthy.</Empty>}
          </Card>

          <Card title={`Active vehicles without a Cartrack unit (${f.noUnit.length})`}>
            {f.noUnit.length ? (
              <Table head={['Reg', 'Vehicle', 'Branch', 'Driver', 'Owned', 'Tracker on the fleet master', 'Cartrack']}>
                {f.noUnit.map(({ vehicle: v, pending }) => (
                  <tr key={v.id}><Td className="font-medium">{v.registration}</Td><Td className="text-xs">{veh(v)}</Td><Td>{m.bm.code(v.branch_id)}</Td><Td className="text-xs">{v.driver_name ?? <span className="text-slate-400">pool</span>}</Td>
                    <Td><Badge tone={v.ownership === 'avis' ? 'pink' : 'teal'}>{v.ownership === 'avis' ? 'Avis' : 'owned'}</Badge></Td>
                    <Td className="text-xs">{v.tracking_provider ?? <span className="text-amber-700">none recorded</span>}</Td><Td>{pending ? <Badge tone="amber">fitment pending</Badge> : <span className="text-xs text-slate-400">no contract</span>}</Td></tr>
                ))}
              </Table>
            ) : <Empty>Every active vehicle has an active Cartrack unit.</Empty>}
          </Card>

          {f.unknown.length > 0 && (
            <Card title={`Paid units on a registration that is not on the fleet master (${f.unknown.length})`}>{unitTable(f.unknown)}</Card>
          )}

          {billed.length > 0 && (
            <Card title={`Against the ${f.billedPeriod ? periodLabel(f.billedPeriod) : 'last'} Cartrack invoice`}>
              <p className="mb-2 text-sm text-slate-600">The contract list shows each unit's monthly fee incl VAT; the invoice is the last one loaded under Imports → Tracking (subscription lines only).</p>
              {f.feeDiffers.length > 0 ? (
                <Table head={['Reg', 'Package', 'Fee on the contract list', 'Billed', 'Difference']}>
                  {f.feeDiffers.map(({ u, billed: b, fee }, i) => <tr key={i}><Td className="font-medium">{u.vehicle?.registration ?? u.reg}</Td><Td className="text-xs">{u.package}</Td><Td num><Money v={fee} /></Td><Td num><Money v={b} /></Td><Td num className="font-semibold"><Money v={b - fee} /></Td></tr>)}
                </Table>
              ) : <p className="text-sm text-slate-500">Every unit on the invoice is billed at its contract fee.</p>}
              <p className="mt-3 text-sm"><b>{f.unbilled.length}</b> active unit{f.unbilled.length === 1 ? '' : 's'} with a fee (R {money(f.unbilled.reduce((t, u) => t + (u.subscription ?? 0), 0))} a month) {f.unbilled.length === 1 ? 'is' : 'are'} not on that invoice{f.unbilled.length > 0 && <>: {f.unbilled.filter((u) => u.vehicle?.ownership === 'avis').length} on Avis vehicles. Find out who is billed for them. <button type="button" className="text-brand-purple hover:underline" onClick={() => setShowUnbilled(!showUnbilled)}>{showUnbilled ? 'hide' : 'show'} the list</button></>}.</p>
              {showUnbilled && <div className="mt-2">{unitTable(f.unbilled)}</div>}
            </Card>
          )}

          {isAdmin && people.length > 0 && (
            <Card title="Emergency contacts on Cartrack's list">
              <p className="mb-2 text-sm text-slate-600">Who Cartrack phones when a unit raises an alarm, with the number of units each one is a contact on. Anyone who has left, or is not on the staff list, should be replaced: send Cartrack the new contacts.</p>
              <Table head={['Contact', 'Units', 'First contact on', 'Staff list']}>
                {people.map((p) => <tr key={p.name}><Td className="font-medium">{p.name}</Td><Td num>{p.units}</Td><Td num>{p.first || ''}</Td><Td><Badge tone={p.staff === 'active' ? 'green' : p.staff === 'left' ? 'red' : 'amber'}>{p.staff === 'active' ? 'on the staff list' : p.staff === 'left' ? 'left the company' : 'not on the staff list'}</Badge></Td></tr>)}
              </Table>
            </Card>
          )}

          <Card title="All contracts on Cartrack's list" actions={<div className="flex items-center gap-2"><Input placeholder="reg, vehicle, package, status…" value={q} onChange={(e) => setQ(e.target.value)} /><Select value={state} onChange={(e) => setState(e.target.value)}><option value="">all states</option>{states.map((x) => <option key={x}>{x}</option>)}</Select></div>}>
            <p className="mb-2 text-xs text-slate-500">{shown.length} of {all.length} contracts. Odometers are Cartrack's own readings and are not used anywhere else in the app.</p>
            {unitTable(shown.slice(0, 400), (u) => <>{u.contract_state}{u.odometer != null && <div className="text-slate-500">{num(u.odometer)} km</div>}</>, 'Contract')}
          </Card>
        </>
      )}
    </div>
  )
}
