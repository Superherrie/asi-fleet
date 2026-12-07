import { useEffect, useMemo, useState } from 'react'
import { supabase, fetchAll } from '../lib/supabase'
import { place } from '../lib/alloc'
import { useMasters } from '../hooks/useMasters'
import type { AvisLine, FaLine, InsuranceLine, MaintLine, TrackingLine, Claim, Vehicle } from '../lib/types'
import { currentPeriod, fmtDate, money, num, periodLabel, periodRange, prevPeriod } from '../lib/format'
import { Page, Card, Stat, Table, Td, Money, Select, Spinner, Empty, Badge } from '../components/ui'
import VehicleQueries from '../components/VehicleQueries'
import FuelExceptions from '../components/FuelExceptions'
import { NewVehiclesBanner } from '../components/NewVehicles'
import { useAuth } from '../context/AuthContext'

const TYPES = ['Fuel/Oil', 'Maintenance', 'Toll', 'Lease', 'Fines', 'Tracking', 'Insurance'] as const
type CostType = (typeof TYPES)[number]
const COLORS: Record<CostType, string> = { 'Fuel/Oil': '#7b2fbe', Maintenance: '#0d9488', Toll: '#b45309', Lease: '#e91e63', Fines: '#dc2626', Tracking: '#2563eb', Insurance: '#64748b' }
// Avis bills traffic-fine administration on the same statement as the rental; keep it apart, as the managers' Branch vehicles page does
const isFine = (l: AvisLine) => /FINE/i.test(l.transaction_type ?? '')

interface VehicleCost { vehicle: Vehicle; cost: Record<CostType, number>; km: number; total: number }
/** Latest odometer reading known for a vehicle: the closing reading on its fleet card, or the reading on an Avis invoice when that is newer */
interface Odo { km: number; period: string; src: 'First Auto' | 'Avis' }

// ---- status of the vehicle on the fleet master, and where an Avis lease stands against its term end
type VehStatus = 'in use' | 'sold' | 'returned' | 'written off' | 'inactive'
const statusOf = (v: Vehicle): VehStatus => (v.disposal_type ? (v.disposal_type === 'written_off' ? 'written off' : v.disposal_type) : v.active ? 'in use' : 'inactive')
const STATUS_TONE: Record<VehStatus, 'green' | 'slate' | 'amber' | 'red'> = { 'in use': 'green', sold: 'slate', returned: 'slate', 'written off': 'red', inactive: 'amber' }
const isoIn = (days: number) => new Date(Date.now() + days * 864e5).toISOString().slice(0, 10)
const TERM_BUCKETS = ['over term', 'within 3 months', '3 to 6 months', 'later', 'no date'] as const
/** Avis vehicles only: '' for owned vehicles and for leases that are no longer running (returned). */
const termBucket = (v: Vehicle): (typeof TERM_BUCKETS)[number] | '' => {
  if (v.ownership !== 'avis' || statusOf(v) !== 'in use') return ''
  if (!v.lease_end) return 'no date'
  if (v.lease_end < isoIn(0)) return 'over term'
  if (v.lease_end <= isoIn(91)) return 'within 3 months'
  if (v.lease_end <= isoIn(182)) return '3 to 6 months'
  return 'later'
}

export default function Dashboard() {
  const m = useMasters()
  const { isAdmin } = useAuth()
  const [to, setTo] = useState(prevPeriod(currentPeriod()))
  const [months, setMonths] = useState(12)
  const [branch, setBranch] = useState<number | ''>('')
  const [filt, setFilt] = useState<Record<string, string>>({})
  const [sort, setSort] = useState<{ key: string; dir: 1 | -1 }>({ key: 'total', dir: -1 })
  const [fa, setFa] = useState<FaLine[]>([]); const [avis, setAvis] = useState<AvisLine[]>([]); const [ins, setIns] = useState<InsuranceLine[]>([]); const [trk, setTrk] = useState<TrackingLine[]>([]); const [claims, setClaims] = useState<Claim[]>([]); const [maint, setMaint] = useState<MaintLine[]>([])
  const [loading, setLoading] = useState(true)
  const [odoFa, setOdoFa] = useState<Pick<FaLine, 'card_id' | 'period' | 'odo_close'>[]>([]); const [odoAvis, setOdoAvis] = useState<Pick<AvisLine, 'vehicle_id' | 'period' | 'kilometers'>[]>([])
  const from = prevPeriod(to, months - 1)
  const periods = useMemo(() => periodRange(from, to), [from, to])

  useEffect(() => {
    (async () => {
      setLoading(true)
      // paged: a 12-month window easily exceeds the 1,000 rows one request returns (Avis fines, maintenance lines)
      const all = <T,>(table: string) => fetchAll<T>(() => supabase.from(table).select('*').gte('period', from).lte('period', to).order('id'))
      const [a, b, c, d, e, f] = await Promise.all([all<FaLine>('fleet_fa_lines'), all<AvisLine>('fleet_avis_lines'), all<InsuranceLine>('fleet_insurance_lines'), all<TrackingLine>('fleet_tracking_lines'), all<Claim>('fleet_claims'), all<MaintLine>('fleet_maint_lines')]).catch((err: Error) => { console.error(err); return [[], [], [], [], [], []] as [FaLine[], AvisLine[], InsuranceLine[], TrackingLine[], Claim[], MaintLine[]] })
      setFa(a); setAvis(b); setIns(c); setTrk(d); setClaims(e); setMaint(f)
      setLoading(false)
    })()
  }, [from, to])

  // ---- latest odometer per vehicle: every reading on file, not only the months shown, so a vehicle that did not fill up this month still shows its last reading
  useEffect(() => {
    (async () => {
      const [a, b] = await Promise.all([
        fetchAll<Pick<FaLine, 'card_id' | 'period' | 'odo_close'>>(() => supabase.from('fleet_fa_lines').select('card_id,period,odo_close').gt('odo_close', 0).order('id')),
        fetchAll<Pick<AvisLine, 'vehicle_id' | 'period' | 'kilometers'>>(() => supabase.from('fleet_avis_lines').select('vehicle_id,period,kilometers').gt('kilometers', 0).order('id')),
      ]).catch((err: Error) => { console.error(err); return [[], []] as [Pick<FaLine, 'card_id' | 'period' | 'odo_close'>[], Pick<AvisLine, 'vehicle_id' | 'period' | 'kilometers'>[]] })
      setOdoFa(a); setOdoAvis(b)
    })()
  }, [])
  const odo = useMemo(() => {
    const out = new Map<number, Odo>()
    // newest month wins; within one month the higher reading (two cards on one vehicle, or a card and an Avis invoice)
    const put = (vehicleId: number | null, km: number | null, period: string, src: Odo['src']) => {
      if (!vehicleId || !km || km <= 0) return
      const cur = out.get(vehicleId)
      if (!cur || period > cur.period || (period === cur.period && km > cur.km)) out.set(vehicleId, { km, period, src })
    }
    for (const l of odoFa) { const card = m.cards.find((c) => c.id === l.card_id); if (card?.holder_type === 'vehicle') put(card.vehicle_id, l.odo_close, l.period, 'First Auto') }
    for (const l of odoAvis) put(l.vehicle_id, l.kilometers, l.period, 'Avis')
    return out
  }, [odoFa, odoAvis, m.cards])

  // ---- aggregate per vehicle (company cards only) and per branch / month
  const data = useMemo(() => {
    const byVeh = new Map<number, VehicleCost>()
    const byMonth = new Map<string, Record<CostType, number>>(); periods.forEach((p) => byMonth.set(p, zero()))
    const byBranch = new Map<number, number>()
    let staffSpend = 0; let staffMaint = 0
    const vehOf = (id: number | null) => (id ? m.vehicles.find((v) => v.id === id) : undefined)
    const bump = (v: Vehicle | undefined, period: string, type: CostType, amt: number, km = 0, branchId: number | null = null) => {
      const bid = place(m, { vehicle_id: v?.id, branch_id: branchId }, period).branch_id
      if (branch !== '' && bid !== branch) return
      if (v) {
        const e = byVeh.get(v.id) ?? { vehicle: v, cost: zero(), km: 0, total: 0 }
        e.cost[type] += amt; e.total += amt; e.km += km; byVeh.set(v.id, e)
      }
      const mm = byMonth.get(period); if (mm) mm[type] += amt
      if (bid != null) byBranch.set(bid, (byBranch.get(bid) ?? 0) + amt)
    }
    for (const l of fa) {
      const card = m.cards.find((c) => c.id === l.card_id)
      if (!card || card.holder_type !== 'vehicle') { if (card?.holder_type === 'staff' && (branch === '' || place(m, card, l.period).branch_id === branch)) staffSpend += l.grand_total; continue }
      const v = vehOf(card.vehicle_id)
      bump(v, l.period, 'Fuel/Oil', l.fuel + l.oil_excl, l.kms ?? 0, card.branch_id)
      bump(v, l.period, 'Maintenance', l.repairs_excl + l.tyres_excl + l.accident_excl + l.maint_excl + l.overhaul_excl + l.other_excl + l.fees_excl, 0, card.branch_id)
      bump(v, l.period, 'Toll', l.toll_excl, 0, card.branch_id)
    }
    for (const l of maint) { if (l.employee_id) { if (branch === '' || place(m, { employee_id: l.employee_id, branch_id: l.branch_id }, l.period).branch_id === branch) staffMaint += l.total; continue } bump(vehOf(l.vehicle_id), l.period, 'Maintenance', l.excl, 0, l.branch_id) }
    for (const l of avis) bump(vehOf(l.vehicle_id), l.period, isFine(l) ? 'Fines' : 'Lease', l.total, 0, l.branch_id)
    for (const l of trk) bump(vehOf(l.vehicle_id), l.period, 'Tracking', l.amount_excl, 0, l.branch_id)
    for (const l of ins) bump(vehOf(l.vehicle_id), l.period, 'Insurance', l.premium, 0, l.branch_id)
    const claimsTotal = claims.filter((c) => branch === '' || place(m, { employee_id: c.employee_id }, c.period).branch_id === branch).reduce((s, c) => s + c.total_amount, 0)
    const vehicles = [...byVeh.values()].sort((a, b) => b.total - a.total)
    const total = vehicles.reduce((s, v) => s + v.total, 0)
    const km = vehicles.reduce((s, v) => s + v.km, 0)
    return { vehicles, byMonth, byBranch, total, km, staffSpend, staffMaint, claimsTotal }
  }, [fa, avis, trk, ins, claims, maint, m, periods, branch])

  const typeTotals = TYPES.map((t) => [t, data.vehicles.reduce((s, v) => s + v.cost[t], 0)] as const)
  // ---- per-vehicle table: column filters (text contains / select equals / number ≥) and click-to-sort
  const colVal = (r: VehicleCost, key: string): string | number => {
    if (key === 'vehicle') return `${r.vehicle.registration} ${r.vehicle.year ?? ''} ${r.vehicle.make ?? ''} ${r.vehicle.model ?? ''}`
    if (key === 'driver') return r.vehicle.driver_name ?? ''
    if (key === 'branch') return m.bm.code(r.vehicle.branch_id); if (key === 'category') return r.vehicle.category; if (key === 'owned') return r.vehicle.ownership
    if (key === 'status') return statusOf(r.vehicle); if (key === 'term') return r.vehicle.ownership === 'avis' ? r.vehicle.lease_end ?? '' : ''
    if (key === 'total') return r.total; if (key === 'km') return r.km; if (key === 'rpk') return r.km ? r.total / r.km : 0
    if (key === 'odo') return odo.get(r.vehicle.id)?.km ?? 0
    return r.cost[key as CostType] ?? 0
  }
  const tableRows = useMemo(() => {
    const out = data.vehicles.filter((r) => Object.entries(filt).every(([k, v]) => {
      if (!v) return true
      if (k === 'term') return termBucket(r.vehicle) === v
      const x = colVal(r, k)
      if (typeof x === 'number') { const n = Number(v.replace(/[^0-9.-]/g, '')); return isNaN(n) ? true : x >= n }
      return k === 'vehicle' || k === 'driver' ? String(x).toLowerCase().includes(v.toLowerCase()) : String(x) === v
    }))
    out.sort((a, b) => { const x = colVal(a, sort.key), y = colVal(b, sort.key); return (typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y))) * sort.dir })
    return out
  }, [data.vehicles, filt, sort, odo]) // eslint-disable-line react-hooks/exhaustive-deps
  const tableTotal = { cost: TYPES.reduce((acc, t) => ({ ...acc, [t]: tableRows.reduce((s, r) => s + r.cost[t], 0) }), {} as Record<CostType, number>), total: tableRows.reduce((s, r) => s + r.total, 0), km: tableRows.reduce((s, r) => s + r.km, 0) }
  const th = (key: string, label: string) => <button type="button" className="inline-flex items-center gap-1 uppercase" onClick={() => setSort((sv) => ({ key, dir: sv.key === key ? (sv.dir === 1 ? -1 : 1) : key === 'vehicle' || key === 'driver' || key === 'branch' || key === 'category' || key === 'owned' || key === 'status' || key === 'term' ? 1 : -1 }))}>{label}{sort.key === key && <span className="text-brand-lilac">{sort.dir === 1 ? '▲' : '▼'}</span>}</button>
  const fi = 'w-full rounded border border-slate-200 bg-white px-1 py-0.5 text-xs font-normal normal-case text-slate-700 focus:border-brand-lilac focus:outline-none'
  const fText = (key: string, ph = 'contains…') => <input className={fi} placeholder={ph} value={filt[key] ?? ''} onChange={(e) => setFilt({ ...filt, [key]: e.target.value })} />
  const fNum = (key: string) => <input className={`${fi} text-right`} placeholder="≥" value={filt[key] ?? ''} onChange={(e) => setFilt({ ...filt, [key]: e.target.value })} />
  const fSel = (key: string, opts: string[]) => <select className={fi} value={filt[key] ?? ''} onChange={(e) => setFilt({ ...filt, [key]: e.target.value })}><option value="">all</option>{opts.map((o) => <option key={o} value={o}>{o}</option>)}</select>
  const opt = (key: string) => [...new Set(data.vehicles.map((r) => String(colVal(r, key))))].filter(Boolean).sort()
  const monthMax = Math.max(1, ...[...data.byMonth.values()].map((r) => TYPES.reduce((s, t) => s + r[t], 0)))
  const branchRows = [...data.byBranch.entries()].map(([id, v]) => ({ code: m.bm.code(id), v })).sort((a, b) => b.v - a.v)
  const branchMax = Math.max(1, ...branchRows.map((b) => b.v))
  const hasData = fa.length + avis.length + trk.length + ins.length + maint.length > 0

  return (
    <Page title="Fleet dashboard" subtitle="Cost of ownership per vehicle, branch and month from the imported statements."
      actions={
        <>
          <Select value={branch} onChange={(e) => setBranch(e.target.value === '' ? '' : Number(e.target.value))}><option value="">All branches</option>{m.branches.filter((b) => b.active).map((b) => <option key={b.id} value={b.id}>{b.code} – {b.name}</option>)}</Select>
          <Select value={months} onChange={(e) => setMonths(Number(e.target.value))}><option value={1}>1 month</option><option value={2}>2 months</option><option value={3}>3 months</option><option value={6}>6 months</option><option value={12}>12 months</option><option value={24}>24 months</option></Select>
          <Select value={to} onChange={(e) => setTo(e.target.value)}>{periodRange(prevPeriod(currentPeriod(), 24), currentPeriod()).reverse().map((p) => <option key={p} value={p}>to {periodLabel(p)}</option>)}</Select>
        </>
      }>
      <NewVehiclesBanner enabled={isAdmin} />
      {!m.loading && isAdmin && <VehicleQueries m={m} />}
      {!m.loading && <FuelExceptions m={m} period={to} />}
      {loading || m.loading ? <Spinner /> : !hasData ? <Empty>No statements imported for {periodLabel(from)} – {periodLabel(to)} yet. Use Imports to load First Auto, Avis, insurance and tracking data.</Empty> : (
        <>
          <div className="mb-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
            <Stat label="Company fleet cost" value={`R ${money(data.total)}`} sub={`${periodLabel(from)} – ${periodLabel(to)} · excl VAT`} />
            <Stat label="Cost per km" value={data.km ? `R ${money(data.total / data.km)}` : '–'} sub={`${num(data.km)} km on statements`} tone="purple" />
            <Stat label="Vehicles with cost" value={data.vehicles.length} sub={`of ${m.vehicles.filter((v) => v.active).length} on the master`} tone="teal" />
            <Stat label="Staff card spend" value={`R ${money(data.staffSpend)}`} sub={`recovered via salary · maintenance on own vehicles R ${money(data.staffMaint)} from accruals`} tone="pink" />
            <Stat label="Travel claims" value={`R ${money(data.claimsTotal)}`} sub="fuel paid + maintenance accrued" />
          </div>

          <div className="mb-4 grid gap-4 lg:grid-cols-3">
            <Card title="Cost by month" className="lg:col-span-2">
              <BarChart rows={periods.map((p) => ({ label: periodLabel(p).replace(' 20', ' ’'), parts: data.byMonth.get(p)! }))} max={monthMax} />
              <Legend />
            </Card>
            <Card title="Cost by branch">
              <div className="space-y-1.5">
                {branchRows.map((b) => (
                  <div key={b.code} className="flex items-center gap-2 text-sm" title={`R ${money(b.v)}`}>
                    <span className="w-10 font-medium">{b.code}</span>
                    <div className="h-4 flex-1 rounded-r bg-brand-card"><div className="h-4 rounded-r bg-brand-purple" style={{ width: `${(b.v / branchMax) * 100}%` }} /></div>
                    <span className="w-24 text-right tabular-nums text-xs text-slate-600">R {num(b.v)}</span>
                  </div>
                ))}
              </div>
            </Card>
          </div>

          <Card title="Cost of ownership per vehicle" actions={<span className="text-xs text-slate-500">{tableRows.length} of {data.vehicles.length} vehicles{Object.values(filt).some(Boolean) && <button type="button" className="ml-2 text-brand-purple hover:underline" onClick={() => setFilt({})}>clear filters</button>} · {typeTotals.map(([t, v]) => `${t} R ${num(v)}`).join(' · ')}</span>}>
            <Table head={[th('vehicle', 'Vehicle'), th('driver', 'Driver'), th('branch', 'Branch'), th('category', 'Category'), th('owned', 'Owned'), th('status', 'Status'), th('term', 'Avis term end'), th('odo', 'Odometer'), ...TYPES.map((t) => th(t, t)), th('total', 'Total'), th('km', 'km'), th('rpk', 'R / km'), 'Share']}>
              <tr className="bg-brand-card/60">
                <td className="px-1 py-1">{fText('vehicle', 'reg / make / model…')}</td><td className="px-1 py-1">{fText('driver', 'name…')}</td><td className="px-1 py-1">{fSel('branch', opt('branch'))}</td><td className="px-1 py-1">{fSel('category', opt('category'))}</td><td className="px-1 py-1">{fSel('owned', opt('owned'))}</td>
                <td className="px-1 py-1">{fSel('status', opt('status'))}</td><td className="px-1 py-1">{fSel('term', TERM_BUCKETS.filter((b) => data.vehicles.some((r) => termBucket(r.vehicle) === b)))}</td>
                <td className="px-1 py-1">{fNum('odo')}</td>
                {TYPES.map((t) => <td key={t} className="px-1 py-1">{fNum(t)}</td>)}
                <td className="px-1 py-1">{fNum('total')}</td><td className="px-1 py-1">{fNum('km')}</td><td className="px-1 py-1">{fNum('rpk')}</td><td />
              </tr>
              {tableRows.map((r) => (
                <tr key={r.vehicle.id} className="hover:bg-brand-card">
                  <Td><div className="font-medium">{r.vehicle.registration}</div><div className="text-xs text-slate-500">{r.vehicle.year} {r.vehicle.make} {r.vehicle.model}</div></Td>
                  <Td className="text-xs">{r.vehicle.driver_name ?? <span className="text-slate-400">pool</span>}</Td>
                  <Td>{m.bm.code(r.vehicle.branch_id)}</Td><Td className="text-xs">{r.vehicle.category}</Td>
                  <Td><Badge tone={r.vehicle.ownership === 'avis' ? 'pink' : 'teal'}>{r.vehicle.ownership}</Badge></Td>
                  <Td className="whitespace-nowrap" title={r.vehicle.disposal_note ?? undefined}><Badge tone={STATUS_TONE[statusOf(r.vehicle)]}>{statusOf(r.vehicle)}</Badge>{r.vehicle.disposal_date && <div className="text-xs text-slate-500">{fmtDate(r.vehicle.disposal_date)}</div>}</Td>
                  <Td className="whitespace-nowrap text-xs">{r.vehicle.ownership !== 'avis' ? <span className="text-slate-300">–</span> : !r.vehicle.lease_end ? <span className="text-amber-700">no date</span> : (
                    <><div className={termBucket(r.vehicle) === 'over term' ? 'font-semibold text-red-600' : termBucket(r.vehicle) === 'within 3 months' ? 'font-semibold text-amber-700' : ''}>{fmtDate(r.vehicle.lease_end)}</div>{(termBucket(r.vehicle) === 'over term' || termBucket(r.vehicle) === 'within 3 months') && <div className="text-[11px] text-slate-500">{termBucket(r.vehicle)}</div>}</>
                  )}</Td>
                  <OdoCell o={odo.get(r.vehicle.id)} latest={to} />
                  {TYPES.map((t) => <Td key={t} num><Money v={r.cost[t] || null} /></Td>)}
                  <Td num className="font-semibold"><Money v={r.total} /></Td>
                  <Td num title="km from the First Auto odometer readings on the vehicle's fleet card">{r.km ? num(r.km) : '–'}</Td><Td num className="font-medium" title={r.km ? 'total cost ÷ km on statements' : 'no odometer km on the fleet card for this period'}>{r.km ? money(r.total / r.km) : '–'}</Td>
                  <Td><div className="h-2 w-16 rounded bg-brand-card"><div className="h-2 rounded bg-brand-purple" style={{ width: `${(r.total / (data.vehicles[0]?.total || 1)) * 100}%` }} /></div></Td>
                </tr>
              ))}
              {tableRows.length > 0 && (
                <tr className="bg-brand-card font-semibold">
                  <Td>Total ({tableRows.length})</Td><Td /><Td /><Td /><Td /><Td /><Td /><Td />
                  {TYPES.map((t) => <Td key={t} num><Money v={tableTotal.cost[t] || null} /></Td>)}
                  <Td num><Money v={tableTotal.total} /></Td><Td num>{tableTotal.km ? num(tableTotal.km) : '–'}</Td><Td num>{tableTotal.km ? money(tableTotal.total / tableTotal.km) : '–'}</Td><Td />
                </tr>
              )}
              {tableRows.length === 0 && <tr><Td colSpan={19} className="text-center text-slate-500">No vehicles match the filters.</Td></tr>}
            </Table>
          </Card>
        </>
      )}
    </Page>
  )
}

/** Latest odometer reading and the month it was taken; the month turns amber when the reading is more than two months older than the last month shown */
function OdoCell({ o, latest }: { o: Odo | undefined; latest: string }) {
  if (!o) return <Td num title="no odometer reading on the vehicle's fleet card or on an Avis invoice"><span className="text-slate-300">–</span></Td>
  const stale = o.period < prevPeriod(latest, 2)
  return (
    <Td num className="whitespace-nowrap" title={`${o.src === 'Avis' ? 'reading on the Avis invoice' : "closing reading on the vehicle's First Auto fleet card"}, ${periodLabel(o.period)}${stale ? ' · no newer reading on file' : ''}`}>
      <div>{num(o.km)}</div><div className={`text-[11px] ${stale ? 'font-semibold text-amber-700' : 'text-slate-500'}`}>{periodLabel(o.period)}</div>
    </Td>
  )
}

function zero(): Record<CostType, number> { return { 'Fuel/Oil': 0, Maintenance: 0, Toll: 0, Lease: 0, Fines: 0, Tracking: 0, Insurance: 0 } }

function BarChart({ rows, max }: { rows: { label: string; parts: Record<CostType, number> }[]; max: number }) {
  const [hover, setHover] = useState<number | null>(null)
  const H = 180
  return (
    <div className="relative">
      <div className="flex h-[220px] items-end gap-2 border-b border-brand-hairline px-1">
        {rows.map((r, i) => {
          const total = TYPES.reduce((s, t) => s + r.parts[t], 0)
          return (
            <div key={r.label} className="flex flex-1 flex-col items-center justify-end" onMouseEnter={() => setHover(i)} onMouseLeave={() => setHover(null)}>
              {hover === i && <div className="mb-1 text-[11px] font-semibold tabular-nums text-brand-navy">R {num(total)}</div>}
              <div className="flex w-full max-w-10 flex-col-reverse gap-[2px]" style={{ height: `${(total / max) * H}px` }}>
                {TYPES.map((t) => r.parts[t] > 0 && <div key={t} style={{ flex: r.parts[t], background: COLORS[t], minHeight: 2 }} className="rounded-[2px] first:rounded-t-[4px]" title={`${t}: R ${money(r.parts[t])}`} />)}
              </div>
              <div className="mt-1 text-[10px] text-slate-500">{r.label}</div>
            </div>
          )
        })}
      </div>
      {hover != null && (
        <div className="absolute right-0 top-0 rounded-md border border-brand-hairline bg-white p-2 text-xs shadow">
          <div className="mb-1 font-semibold">{rows[hover].label}</div>
          {TYPES.filter((t) => rows[hover].parts[t]).map((t) => <div key={t} className="flex justify-between gap-4"><span><i className="mr-1 inline-block h-2 w-2 rounded-sm" style={{ background: COLORS[t] }} />{t}</span><span className="tabular-nums">R {money(rows[hover].parts[t])}</span></div>)}
        </div>
      )}
    </div>
  )
}
function Legend() {
  return <div className="mt-2 flex flex-wrap gap-3 text-xs text-slate-600">{TYPES.map((t) => <span key={t}><i className="mr-1 inline-block h-2.5 w-2.5 rounded-sm align-middle" style={{ background: COLORS[t] }} />{t}</span>)}</div>
}
