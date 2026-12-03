import { Fragment, useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { supabase } from '../../lib/supabase'
import { useAuth } from '../../context/AuthContext'
import { fmtDateTime } from '../../lib/format'
import { normReg } from '../../lib/match'
import { inboxChanged, syncInbox, type InboxSync } from '../../hooks/useInbox'
import { Alert, Badge, Button, Card, Empty, Input, Page, Select, Spinner, Table, Td } from '../../components/ui'

const BUCKET = 'fleet-inbox'
interface InboxAttachment { id: number; file_name: string; mime: string | null; size_bytes: number | null; path: string | null }
interface InboxMessage {
  id: number; received_at: string; from_name: string; from_email: string; to_emails: string; cc_emails: string; subject: string; preview: string; body: string
  has_attachments: boolean; kind: 'mail' | 'auto_reply' | 'bounce'; employee_id: number | null; vehicle_id: number | null
  status: 'new' | 'done'; note: string; handled_by_name: string; handled_at: string | null
  employee: { full_name: string; emp_no: string | null } | null; vehicle: { registration: string } | null; attachments: InboxAttachment[]
}
type Show = 'open' | 'done' | 'all'
const size = (n: number | null) => (n == null ? '' : n > 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`)
const KIND = { mail: null, auto_reply: 'automatic reply', bounce: 'not delivered' } as const

/** Mail sent to the app's own mailbox (the address the reminders and approval mails come from). Read-only copy: nothing is changed in the mailbox. */
export default function Inbox() {
  const { session, profile } = useAuth()
  const [rows, setRows] = useState<InboxMessage[] | null>(null); const [err, setErr] = useState<string | null>(null)
  const [sync, setSync] = useState<InboxSync | null>(null); const [busy, setBusy] = useState(false)
  const [show, setShow] = useState<Show>('open'); const [autos, setAutos] = useState(false); const [q, setQ] = useState(''); const [open, setOpen] = useState<number | null>(null)
  const [vehicles, setVehicles] = useState<{ id: number; registration: string }[]>([])

  async function load() {
    const { data, error } = await supabase.from('fleet_inbox_messages')
      .select('*, employee:fleet_employees(full_name, emp_no), vehicle:fleet_vehicles(registration), attachments:fleet_inbox_attachments(id, file_name, mime, size_bytes, path)')
      .order('received_at', { ascending: false }).limit(500)
    if (error) { setErr(error.message); setRows([]); return }
    setRows((data ?? []) as unknown as InboxMessage[])
  }
  async function check() {
    setBusy(true); const r = await syncInbox(); setSync(r); setBusy(false); await load()
  }
  useEffect(() => {
    void load(); void check()
    void supabase.from('fleet_vehicles').select('id, registration').order('registration').then(({ data }) => setVehicles((data ?? []) as { id: number; registration: string }[]))
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  async function patch(m: InboxMessage, change: Partial<InboxMessage>) {
    setErr(null); const { error } = await supabase.from('fleet_inbox_messages').update(change).eq('id', m.id)
    if (error) { setErr(error.message); return }
    await load(); inboxChanged()
  }
  const setDone = (m: InboxMessage, done: boolean) => patch(m, done
    ? { status: 'done', handled_by: session?.user.id, handled_by_name: profile?.full_name || session?.user.email || '', handled_at: new Date().toISOString() } as Partial<InboxMessage>
    : { status: 'new', handled_by: null, handled_by_name: '', handled_at: null } as Partial<InboxMessage>)

  const shown = useMemo(() => {
    const needle = q.trim().toLowerCase()
    return (rows ?? []).filter((m) => (show === 'all' || (show === 'open') === (m.status === 'new')) && (autos || m.kind === 'mail')
      && (!needle || [m.subject, m.from_name, m.from_email, m.preview, m.vehicle?.registration ?? '', m.employee?.full_name ?? ''].some((s) => s.toLowerCase().includes(needle))))
  }, [rows, show, autos, q])
  const hiddenAutos = (rows ?? []).filter((m) => m.kind !== 'mail' && m.status === 'new').length
  const mailbox = sync?.mailbox ?? 'the app’s mailbox'

  return (
    <Page title="Inbox" subtitle={<>Mail sent to <b>{mailbox}</b>, the address the app’s reminders and approval mails come from. The app looks for new mail every five minutes while it is open.</>}
      actions={<><Input placeholder="Search" value={q} onChange={(e) => setQ(e.target.value)} className="w-40" />
        <Select value={show} onChange={(e) => setShow(e.target.value as Show)}><option value="open">Open</option><option value="done">Done</option><option value="all">All</option></Select>
        <Button variant="secondary" disabled={busy} onClick={() => void check()}>{busy ? 'Checking…' : 'Check for new mail'}</Button></>}>
      <div className="space-y-3">
        {sync?.error && <Alert tone="amber">{sync.error}</Alert>}
        {sync && !sync.error && (sync.added ?? 0) > 0 && <Alert tone="green">{sync.added} new mail{sync.added === 1 ? '' : 's'} copied in.{sync.more ? ' There is more — check again.' : ''}</Alert>}
        {sync?.problems?.length ? <Alert tone="amber">{sync.problems.join(' · ')}</Alert> : null}
        {err && <Alert tone="red">{err}</Alert>}
        <Card title={`${shown.length} mail${shown.length === 1 ? '' : 's'}`} actions={<label className="flex items-center gap-1 text-xs text-slate-500"><input type="checkbox" checked={autos} onChange={(e) => setAutos(e.target.checked)} /> show automatic replies and bounces{hiddenAutos > 0 && !autos ? ` (${hiddenAutos})` : ''}</label>}>
          {rows == null ? <Spinner /> : shown.length === 0 ? <Empty>{rows.length === 0 ? 'No mail has been copied in yet.' : 'Nothing here.'}</Empty> : (
            <Table head={['Received', 'From', 'Subject', 'Vehicle', 'Files', 'Status']}>
              {shown.map((m) => (
                <Fragment key={m.id}>
                  <tr className={`cursor-pointer hover:bg-brand-card ${open === m.id ? 'bg-brand-card' : ''}`} onClick={() => setOpen(open === m.id ? null : m.id)}>
                    <Td className="whitespace-nowrap text-xs">{fmtDateTime(m.received_at)}</Td>
                    <Td><div className={m.status === 'new' ? 'font-semibold' : ''}>{m.employee?.full_name || m.from_name || m.from_email}</div><div className="text-xs text-slate-400">{m.from_email}</div></Td>
                    <Td><div className={m.status === 'new' ? 'font-semibold' : ''}>{m.subject || '(no subject)'} {KIND[m.kind] && <Badge>{KIND[m.kind]}</Badge>}</div><div className="max-w-xl truncate text-xs text-slate-500">{m.preview}</div></Td>
                    <Td className="whitespace-nowrap">{m.vehicle?.registration ?? ''}</Td>
                    <Td className="text-xs">{m.attachments.length || ''}</Td>
                    <Td><Badge tone={m.status === 'new' ? 'amber' : 'green'}>{m.status === 'new' ? 'open' : 'done'}</Badge></Td>
                  </tr>
                  {open === m.id && <tr><Td colSpan={6} className="bg-slate-50"><Detail m={m} vehicles={vehicles} onPatch={(c) => patch(m, c)} onDone={(d) => setDone(m, d)} /></Td></tr>}
                </Fragment>
              ))}
            </Table>
          )}
        </Card>
      </div>
    </Page>
  )
}

function Detail({ m, vehicles, onPatch, onDone }: { m: InboxMessage; vehicles: { id: number; registration: string }[]; onPatch: (c: Partial<InboxMessage>) => Promise<void>; onDone: (done: boolean) => Promise<void> }) {
  const [urls, setUrls] = useState<Record<string, string>>({}); const [note, setNote] = useState(m.note); const [reg, setReg] = useState(m.vehicle?.registration ?? ''); const [regErr, setRegErr] = useState<string | null>(null)
  useEffect(() => {
    const paths = m.attachments.map((a) => a.path).filter((p): p is string => !!p); if (!paths.length) return
    void supabase.storage.from(BUCKET).createSignedUrls(paths, 3600).then(({ data }) => { const u: Record<string, string> = {}; for (const s of data ?? []) if (s.path && s.signedUrl) u[s.path] = s.signedUrl; setUrls(u) })
  }, [m.id]) // eslint-disable-line react-hooks/exhaustive-deps
  async function saveVehicle() {
    setRegErr(null); const k = normReg(reg)
    if (!k) { if (m.vehicle_id != null) await onPatch({ vehicle_id: null }); return }
    const v = vehicles.find((x) => normReg(x.registration) === k)
    if (!v) { setRegErr(`${reg.trim()} is not on the fleet master`); return }
    if (v.id !== m.vehicle_id) await onPatch({ vehicle_id: v.id })
  }
  const reply = `mailto:${m.from_email}?subject=${encodeURIComponent(/^re:/i.test(m.subject) ? m.subject : `Re: ${m.subject}`)}`
  return (
    <div className="space-y-3 py-2 text-sm">
      <div className="text-xs text-slate-500">
        <div><b>From</b> {m.from_name} &lt;{m.from_email}&gt;{m.employee && <> · traveller <b>{m.employee.full_name}</b>{m.employee.emp_no ? ` (${m.employee.emp_no})` : ''}</>}</div>
        <div><b>To</b> {m.to_emails}{m.cc_emails && <> · <b>Cc</b> {m.cc_emails}</>}</div>
      </div>
      <pre className="max-h-96 overflow-auto whitespace-pre-wrap rounded-md border border-slate-200 bg-white p-3 font-sans text-sm text-slate-800">{m.body || m.preview || '(no text)'}</pre>
      {m.attachments.length > 0 && (
        <ul className="divide-y divide-slate-200 rounded-md border border-slate-200 bg-white">
          {m.attachments.map((a) => (
            <li key={a.id} className="flex flex-wrap items-center gap-2 px-3 py-1.5">
              {a.path ? <a href={urls[a.path]} target="_blank" rel="noreferrer" className="min-w-0 flex-1 truncate font-medium text-brand-purple hover:underline">{a.file_name}</a>
                : <span className="min-w-0 flex-1 truncate text-slate-500" title="Not copied into the app (too large or it could not be read). It is still in the mailbox.">{a.file_name} — not copied, open it in the mailbox</span>}
              <span className="text-xs text-slate-500">{size(a.size_bytes)}</span>
            </li>
          ))}
        </ul>
      )}
      <div className="flex flex-wrap items-end gap-3">
        <label className="text-xs text-slate-500">Vehicle<br />
          <Input list="inbox-regs" value={reg} placeholder="registration" className="w-36" onChange={(e) => setReg(e.target.value)} onBlur={() => void saveVehicle()} onClick={(e) => e.stopPropagation()} />
        </label>
        <label className="min-w-64 flex-1 text-xs text-slate-500">Note<br />
          <Input value={note} placeholder="what was done about it" className="w-full" onChange={(e) => setNote(e.target.value)} onBlur={() => { if (note !== m.note) void onPatch({ note }) }} />
        </label>
        <a href={reply} className="rounded-md border border-slate-300 bg-white px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50">Reply from my mail</a>
        {m.employee_id != null && <Link to="/travellers" className="text-sm text-brand-purple hover:underline">Travellers →</Link>}
        {m.status === 'new' ? <Button onClick={() => void onDone(true)}>Mark done</Button> : <Button variant="secondary" onClick={() => void onDone(false)}>Reopen</Button>}
      </div>
      {regErr && <p className="text-xs text-red-600">{regErr}</p>}
      {m.status === 'done' && <p className="text-xs text-slate-500">Marked done by {m.handled_by_name || 'unknown'}{m.handled_at ? ` on ${fmtDateTime(m.handled_at)}` : ''}.</p>}
      <datalist id="inbox-regs">{vehicles.map((v) => <option key={v.id} value={v.registration} />)}</datalist>
    </div>
  )
}
