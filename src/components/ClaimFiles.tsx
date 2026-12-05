import { useCallback, useEffect, useRef, useState } from 'react'
import { supabase } from '../lib/supabase'
import type { InsuranceClaim, InsuranceClaimFile, InsuranceClaimItem } from '../lib/types'
import { fmtDate } from '../lib/format'
import { GROUPS, fileBase, itemsOf } from '../lib/claims'
import { Button } from './ui'

const BUCKET = 'claim-files'
const MAX_MB = 15
const ACCEPT = 'image/*,.pdf,.doc,.docx,.xls,.xlsx,.csv,.txt,.msg,.eml,.zip,.mp4,.mov'
const isImage = (f: { mime: string | null; file_name: string }) => (f.mime ?? '').startsWith('image/') || /\.(jpe?g|png|gif|webp|heic)$/i.test(f.file_name)
const size = (n: number | null) => (n == null ? '' : n > 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`)
const ext = (name: string) => (name.match(/\.[A-Za-z0-9]{1,5}$/)?.[0] ?? '').toLowerCase()

/** Shrinks a phone photo to at most 1920 px on the long side (JPEG) so uploads stay small; other files are sent as they are. */
async function prepare(file: File): Promise<{ blob: Blob; name: string; mime: string }> {
  if (!/^image\/(jpeg|png|webp)$/.test(file.type) || file.size < 600 * 1024) return { blob: file, name: file.name, mime: file.type || 'application/octet-stream' }
  const url = URL.createObjectURL(file)
  try {
    const img = await new Promise<HTMLImageElement>((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = url })
    const scale = Math.min(1, 1920 / Math.max(img.width, img.height)); const w = Math.round(img.width * scale), h = Math.round(img.height * scale)
    const canvas = document.createElement('canvas'); canvas.width = w; canvas.height = h; canvas.getContext('2d')!.drawImage(img, 0, 0, w, h)
    const blob = await new Promise<Blob>((res, rej) => canvas.toBlob((b) => (b ? res(b) : rej(new Error('Could not process the photo'))), 'image/jpeg', 0.85))
    return { blob, name: file.name.replace(/\.(png|webp|jpe?g)$/i, '') + '.jpg', mime: 'image/jpeg' }
  } catch { return { blob: file, name: file.name, mime: file.type } } finally { URL.revokeObjectURL(url) }
}

/** The files on one claim, with signed links, and the upload / remove actions. A file uploaded against a checklist line gets a standard name and ticks the line off. */
// eslint-disable-next-line react-refresh/only-export-components
export function useClaimFiles(claimId: number, onChange: () => void) {
  const [files, setFiles] = useState<InsuranceClaimFile[] | null>(null); const [urls, setUrls] = useState<Record<string, string>>({})
  const [busy, setBusy] = useState<string | null>(null); const [err, setErr] = useState<string | null>(null)
  const load = useCallback(async () => {
    const { data, error } = await supabase.from('fleet_insurance_claim_files').select('*').eq('claim_id', claimId).order('created_at')
    if (error) { setErr(error.message); setFiles([]); return }
    const list = (data ?? []) as InsuranceClaimFile[]; setFiles(list)
    if (list.length) { const { data: signed } = await supabase.storage.from(BUCKET).createSignedUrls(list.map((f) => f.path), 3600); const m: Record<string, string> = {}; for (const s of signed ?? []) if (s.path && s.signedUrl) m[s.path] = s.signedUrl; setUrls(m) }
  }, [claimId])
  useEffect(() => { setFiles(null); setUrls({}); void load() }, [load])

  async function upload(list: FileList | null, item?: InsuranceClaimItem, baseName?: string) {
    const picked = Array.from(list ?? []); if (!picked.length) return
    setErr(null); const problems: string[] = []; const already = item ? (files ?? []).filter((f) => f.item_id === item.id).length : 0
    for (let i = 0; i < picked.length; i++) {
      const f = picked[i]; setBusy(`Uploading ${i + 1} of ${picked.length}: ${f.name}`)
      try {
        const p = await prepare(f)
        if (p.blob.size > MAX_MB * 1048576) { problems.push(`${f.name} is larger than ${MAX_MB} MB`); continue }
        const n = already + i + 1
        const name = baseName ? `${baseName}${n > 1 ? ` ${n}` : ''}${ext(p.name)}` : p.name
        const safe = name.normalize('NFKD').replace(/[^\w.\- ]+/g, '').replace(/\s+/g, '_').slice(-80) || 'file'
        const path = `${claimId}/${Date.now()}_${i}_${safe}`
        const up = await supabase.storage.from(BUCKET).upload(path, p.blob, { contentType: p.mime, upsert: false }); if (up.error) throw up.error
        const ins = await supabase.from('fleet_insurance_claim_files').insert({ claim_id: claimId, path, file_name: name, mime: p.mime, size_bytes: p.blob.size, kind: p.mime.startsWith('image/') ? 'photo' : 'document', item_id: item?.id ?? null })
        if (ins.error) { await supabase.storage.from(BUCKET).remove([path]); throw ins.error }
      } catch (e) { problems.push(`${f.name}: ${(e as Error).message}`) }
    }
    setBusy(null); if (problems.length) setErr(problems.join(' · ')); await load(); onChange()
  }
  async function remove(f: InsuranceClaimFile) {
    if (!confirm(`Remove "${f.file_name}" from this claim?`)) return
    setErr(null); const d = await supabase.from('fleet_insurance_claim_files').delete().eq('id', f.id); if (d.error) { setErr(d.error.message); return }
    await supabase.storage.from(BUCKET).remove([f.path]); await load(); onChange()
  }
  /** marks a file as internal: outside logins neither see nor can open it */
  async function setInternal(f: InsuranceClaimFile, internal: boolean) { setErr(null); const u = await supabase.from('fleet_insurance_claim_files').update({ internal }).eq('id', f.id); if (u.error) { setErr(u.error.message); return } await load() }
  return { files, urls, busy, err, upload, remove, setInternal }
}
type Files = ReturnType<typeof useClaimFiles>

/** Claims administrators switch a file between internal (hidden from outside logins) and shown. */
function InternalToggle({ f, fx }: { f: InsuranceClaimFile; fx: Files }) {
  return <button type="button" className={`rounded px-1 text-[10px] font-semibold uppercase ${f.internal ? 'bg-slate-600 text-white' : 'text-slate-300 hover:text-slate-600'}`} title={f.internal ? 'Internal: not shown to outside logins. Click to show it to them.' : 'Click to make this internal (hidden from outside logins)'} onClick={() => void fx.setInternal(f, !f.internal)}>internal</button>
}

function FileChip({ f, url, onRemove, toggle }: { f: InsuranceClaimFile; url: string | undefined; onRemove?: () => void; toggle?: Files }) {
  return (
    <span className="inline-flex max-w-full items-center gap-1 rounded border border-slate-200 bg-white px-1.5 py-0.5 text-xs">
      {isImage(f) && url ? <a href={url} target="_blank" rel="noreferrer"><img src={url} alt="" loading="lazy" className="h-8 w-8 rounded object-cover" /></a> : null}
      <a href={url} target="_blank" rel="noreferrer" className="truncate text-brand-purple hover:underline" title={`${f.file_name} · ${size(f.size_bytes)} · ${f.uploaded_by_name || 'unknown'} · ${fmtDate(f.created_at.slice(0, 10))}`}>{f.file_name}</a>
      {toggle ? <InternalToggle f={f} fx={toggle} /> : null}
      {onRemove && <button type="button" className="text-slate-400 hover:text-red-600" onClick={onRemove} aria-label={`Remove ${f.file_name}`}>✕</button>}
    </span>
  )
}

/** The claim's checklist: what must be reported, photographed, sent and closed out, who owes it, and the files uploaded against each line. */
export function ClaimChecklist({ claim, registration, fx, canAdd, canDeleteAll, userId, onChange }: { claim: InsuranceClaim; registration: string | null | undefined; fx: Files; canAdd: boolean; canDeleteAll: boolean; userId: string | undefined; onChange: () => void }) {
  const input = useRef<HTMLInputElement>(null); const target = useRef<InsuranceClaimItem | null>(null); const [saving, setSaving] = useState<number | null>(null); const [err, setErr] = useState<string | null>(null)
  const items = itemsOf(claim); const canDelete = (f: InsuranceClaimFile) => canDeleteAll || (!!userId && f.uploaded_by === userId)
  async function set(i: InsuranceClaimItem, status: InsuranceClaimItem['status']) {
    let note = i.note
    if (status === 'na') { const r = prompt('Why does this not apply to this claim?', i.note ?? ''); if (r == null) return; note = r.trim() || null }
    setSaving(i.id); setErr(null)
    const { error } = await supabase.from('fleet_insurance_claim_items').update({ status, note }).eq('id', i.id)
    setSaving(null); if (error) { setErr(error.message); return } onChange()
  }
  const pick = (i: InsuranceClaimItem) => { target.current = i; input.current?.click() }
  if (!items.length) return null
  return (
    <div className="space-y-3">
      <input ref={input} type="file" multiple accept={ACCEPT} className="hidden" onChange={(e) => { const i = target.current; if (i) void fx.upload(e.target.files, i, fileBase(claim, registration, i)); e.target.value = '' }} />
      {(fx.busy || fx.err || err) && <p className={`text-xs ${fx.busy ? 'text-slate-500' : 'text-red-600'}`}>{fx.busy ?? fx.err ?? err}</p>}
      {GROUPS.map(([g, title, who]) => { const list = items.filter((i) => i.grp === g); if (!list.length) return null; const open = list.filter((i) => i.required && i.status === 'needed').length; return (
        <div key={g} className="rounded-md border border-slate-200">
          <div className="flex flex-wrap items-center gap-2 border-b border-slate-200 bg-slate-50 px-3 py-1.5"><span className="font-display text-sm font-semibold text-brand-navy">{title}</span><span className="text-xs text-slate-500">{who}</span>
            <span className={`ml-auto rounded-full px-2 text-xs font-semibold ${open ? 'bg-amber-100 text-amber-800' : 'bg-emerald-100 text-emerald-800'}`}>{open ? `${open} still needed` : 'complete'}</span></div>
          <ul className="divide-y divide-slate-100">
            {list.map((i) => { const mine = (fx.files ?? []).filter((f) => f.item_id === i.id); return (
              <li key={i.id} className="px-3 py-2">
                <div className="flex flex-wrap items-start gap-2">
                  <span className={`mt-0.5 inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-xs font-bold ${i.status === 'received' ? 'bg-emerald-500 text-white' : i.status === 'na' ? 'bg-slate-200 text-slate-500' : i.required ? 'border-2 border-amber-400 text-amber-600' : 'border border-slate-300 text-slate-400'}`}>{i.status === 'received' ? '✓' : i.status === 'na' ? '–' : ''}</span>
                  <div className="min-w-0 flex-1">
                    <div className={i.status === 'na' ? 'text-slate-400 line-through' : ''}>{i.label}{!i.required && <span className="ml-1 text-xs text-slate-400">(optional)</span>}</div>
                    {i.hint && i.status === 'needed' && <div className="text-xs text-slate-500">{i.hint}</div>}
                    <div className="text-xs text-slate-500">{i.status === 'received' ? `Received ${fmtDate(i.done_on)}${i.done_by_name ? ` · ${i.done_by_name}` : ''}` : i.status === 'na' ? `Not applicable${i.note ? `: ${i.note}` : ''}` : i.owed_by ? `From: ${i.owed_by}` : ''}{i.status === 'received' && i.note ? ` · ${i.note}` : ''}</div>
                    {mine.length > 0 && <div className="mt-1 flex flex-wrap gap-1">{mine.map((f) => <FileChip key={f.id} f={f} url={fx.urls[f.path]} onRemove={canDelete(f) ? () => void fx.remove(f) : undefined} toggle={canDeleteAll ? fx : undefined} />)}</div>}
                  </div>
                  {canAdd && <div className="flex shrink-0 flex-wrap items-center gap-1 text-xs">
                    {i.kind !== 'action' && i.status !== 'na' && <button type="button" className="rounded border border-brand-purple px-2 py-0.5 font-medium text-brand-purple hover:bg-brand-purple hover:text-white disabled:opacity-50" disabled={!!fx.busy} onClick={() => pick(i)}>{i.kind === 'photo' ? 'Add photo' : 'Upload'}</button>}
                    {i.status === 'needed' && <button type="button" className="rounded border border-slate-300 px-2 py-0.5 text-slate-600 hover:bg-slate-50 disabled:opacity-50" disabled={saving === i.id} onClick={() => void set(i, 'received')}>{i.kind === 'action' ? 'Done' : 'Have it'}</button>}
                    {i.status === 'needed' && <button type="button" className="rounded border border-slate-300 px-2 py-0.5 text-slate-500 hover:bg-slate-50 disabled:opacity-50" disabled={saving === i.id} onClick={() => void set(i, 'na')}>N/A</button>}
                    {i.status !== 'needed' && <button type="button" className="text-slate-400 hover:text-slate-700 hover:underline disabled:opacity-50" disabled={saving === i.id} onClick={() => void set(i, 'needed')}>undo</button>}
                  </div>}
                </div>
              </li>) })}
          </ul>
        </div>) })}
    </div>
  )
}

/** Everything else on the claim: files that were not uploaded against a checklist line (mail trails, extra photos). */
export default function ClaimFiles({ fx, canAdd, canDeleteAll, userId }: { fx: Files; canAdd: boolean; canDeleteAll: boolean; userId: string | undefined }) {
  const input = useRef<HTMLInputElement>(null)
  const other = (fx.files ?? []).filter((f) => !f.item_id); const photos = other.filter(isImage), docs = other.filter((f) => !isImage(f))
  const canDelete = (f: InsuranceClaimFile) => canDeleteAll || (!!userId && f.uploaded_by === userId)
  return (
    <div>
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <h4 className="font-display font-semibold text-brand-navy">Other documents and photos{other.length > 0 ? ` (${other.length})` : ''}</h4>
        {canAdd && <span className="ml-auto"><Button size="sm" variant="secondary" disabled={!!fx.busy} onClick={() => input.current?.click()}>{fx.busy ? 'Uploading…' : 'Upload files'}</Button>
          <input ref={input} type="file" multiple accept={ACCEPT} className="hidden" onChange={(e) => { void fx.upload(e.target.files); e.target.value = '' }} /></span>}
      </div>
      {fx.files == null ? <p className="text-xs text-slate-500">Loading…</p> : other.length === 0 ? <p className="text-xs text-slate-500">Nothing here. Use the checklist above for the standard documents; anything else (mail trails, extra photos) goes here, up to {MAX_MB} MB each.</p> : (
        <div className="space-y-3">
          {photos.length > 0 && (
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              {photos.map((f) => (
                <figure key={f.id} className="overflow-hidden rounded-md border border-slate-200">
                  <a href={fx.urls[f.path]} target="_blank" rel="noreferrer">{fx.urls[f.path] ? <img src={fx.urls[f.path]} alt={f.file_name} loading="lazy" className="h-28 w-full object-cover" /> : <div className="flex h-28 items-center justify-center text-xs text-slate-400">photo</div>}</a>
                  <figcaption className="flex items-start gap-1 px-2 py-1 text-[11px] text-slate-500"><span className="min-w-0 flex-1 truncate" title={`${f.file_name} · ${f.uploaded_by_name}`}>{fmtDate(f.created_at.slice(0, 10))} · {f.uploaded_by_name || 'unknown'}</span>{canDeleteAll && <InternalToggle f={f} fx={fx} />}{canDelete(f) && <button type="button" className="text-slate-400 hover:text-red-600" onClick={() => void fx.remove(f)} aria-label={`Remove ${f.file_name}`}>✕</button>}</figcaption>
                </figure>
              ))}
            </div>
          )}
          {docs.length > 0 && (
            <ul className="divide-y divide-slate-200 rounded-md border border-slate-200">
              {docs.map((f) => (
                <li key={f.id} className="flex flex-wrap items-center gap-2 px-3 py-1.5">
                  <a href={fx.urls[f.path]} target="_blank" rel="noreferrer" className="min-w-0 flex-1 truncate font-medium text-brand-purple hover:underline">{f.file_name}</a>
                  <span className="text-xs text-slate-500">{size(f.size_bytes)} · {fmtDate(f.created_at.slice(0, 10))} · {f.uploaded_by_name || 'unknown'}</span>
                  {canDeleteAll && <InternalToggle f={f} fx={fx} />}
                  {canDelete(f) && <button type="button" className="text-xs text-slate-400 hover:text-red-600" onClick={() => void fx.remove(f)}>remove</button>}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  )
}
