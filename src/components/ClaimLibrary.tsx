import { useCallback, useEffect, useRef, useState } from 'react'
import { supabase } from '../lib/supabase'
import type { ClaimLibraryDoc } from '../lib/types'
import { fmtDate } from '../lib/format'
import { Button } from './ui'

const BUCKET = 'claim-files'
const MAX_MB = 15
const ACCEPT = '.pdf,.doc,.docx,.xls,.xlsx,image/*'
// eslint-disable-next-line react-refresh/only-export-components
export const LIBRARY_CATEGORIES = ['Claim forms', 'Write-off documents', 'Proxy documents', 'Company documents', 'Tracking and fuel cards', 'Other']
const size = (n: number | null) => (n == null ? '' : n > 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`)
const box = 'w-full rounded-md border border-slate-300 px-2 py-1.5 text-sm focus:border-brand-lilac focus:outline-none'
const BLANK = { category: LIBRARY_CATEGORIES[0], title: '', note: '', internal: false }

/** Standard documents for claims: blank forms, the change-of-ownership form, the proxy letter and so on. Everybody who is signed in can
 *  open them; a document marked internal (one with an ID number on it) is for claims administrators only, who also add and remove documents. */
export default function ClaimLibrary({ admin }: { admin: boolean }) {
  const [docs, setDocs] = useState<ClaimLibraryDoc[] | null>(null); const [urls, setUrls] = useState<Record<string, string>>({})
  const [busy, setBusy] = useState<string | null>(null); const [err, setErr] = useState<string | null>(null)
  const [adding, setAdding] = useState(false); const [f, setF] = useState(BLANK); const input = useRef<HTMLInputElement>(null)
  const load = useCallback(async () => {
    const { data, error } = await supabase.from('fleet_claim_library').select('*').order('sort').order('title')
    if (error) { setErr(error.message); setDocs([]); return }
    const list = (data ?? []) as ClaimLibraryDoc[]; setDocs(list)
    if (list.length) { const { data: signed } = await supabase.storage.from(BUCKET).createSignedUrls(list.map((d) => d.path), 3600); const m: Record<string, string> = {}; for (const s of signed ?? []) if (s.path && s.signedUrl) m[s.path] = s.signedUrl; setUrls(m) }
  }, [])
  useEffect(() => { void load() }, [load])

  async function add() {
    const file = input.current?.files?.[0]; const title = f.title.trim()
    if (!file) { setErr('Choose the file.'); return }
    if (!title) { setErr('Give the document a name.'); return }
    if (file.size > MAX_MB * 1048576) { setErr(`${file.name} is larger than ${MAX_MB} MB.`); return }
    setErr(null); setBusy(`Uploading ${file.name}`)
    const safe = file.name.normalize('NFKD').replace(/[^\w.\- ]+/g, '').replace(/\s+/g, '_').slice(-80) || 'file'
    const path = `library/${Date.now()}_${safe}`; const mime = file.type || 'application/octet-stream'
    try {
      const up = await supabase.storage.from(BUCKET).upload(path, file, { contentType: mime, upsert: false }); if (up.error) throw up.error
      const ins = await supabase.from('fleet_claim_library').insert({ category: f.category, title, note: f.note.trim() || null, internal: f.internal, path, file_name: file.name, mime, size_bytes: file.size, sort: (LIBRARY_CATEGORIES.indexOf(f.category) + 1) * 100 + 50 })
      if (ins.error) { await supabase.storage.from(BUCKET).remove([path]); throw ins.error }
      setF(BLANK); setAdding(false); if (input.current) input.current.value = ''
    } catch (e) { setErr((e as Error).message) }
    setBusy(null); await load()
  }
  async function remove(d: ClaimLibraryDoc) {
    if (!confirm(`Remove "${d.title}" from the standard documents?`)) return
    setErr(null); const del = await supabase.from('fleet_claim_library').delete().eq('id', d.id); if (del.error) { setErr(del.error.message); return }
    await supabase.storage.from(BUCKET).remove([d.path]); await load()
  }
  async function setInternal(d: ClaimLibraryDoc, internal: boolean) { setErr(null); const u = await supabase.from('fleet_claim_library').update({ internal }).eq('id', d.id); if (u.error) { setErr(u.error.message); return } await load() }

  const cats = [...LIBRARY_CATEGORIES, ...[...new Set((docs ?? []).map((d) => d.category))].filter((c) => !LIBRARY_CATEGORIES.includes(c))]
  return (
    <div className="space-y-3">
      <p className="text-xs text-slate-500">Blank forms and the standard papers a claim or a write-off needs. Open a document to print it or save it; a completed form goes back onto the claim's checklist.</p>
      {(busy || err) && <p className={`text-xs ${busy ? 'text-slate-500' : 'text-red-600'}`}>{busy ?? err}</p>}
      {docs == null ? <p className="text-xs text-slate-500">Loading…</p> : docs.length === 0 ? <p className="rounded-md border border-dashed border-slate-300 px-4 py-6 text-center text-sm text-slate-400">No standard documents have been loaded yet.</p> : cats.map((cat) => { const list = docs.filter((d) => d.category === cat); if (!list.length) return null; return (
        <div key={cat} className="rounded-md border border-slate-200">
          <div className="border-b border-slate-200 bg-slate-50 px-3 py-1.5 font-display text-sm font-semibold text-brand-navy">{cat}</div>
          <ul className="divide-y divide-slate-100">
            {list.map((d) => (
              <li key={d.id} className="flex flex-wrap items-start gap-2 px-3 py-2">
                <div className="min-w-0 flex-1">
                  <a href={urls[d.path]} target="_blank" rel="noreferrer" className="font-medium text-brand-purple hover:underline">{d.title}</a>
                  {d.internal && <span className="ml-2 rounded bg-slate-600 px-1 text-[10px] font-semibold uppercase text-white" title="Only claims administrators see this document">internal</span>}
                  {d.note && <div className="text-xs text-slate-500">{d.note}</div>}
                  <div className="text-[11px] text-slate-400">{d.file_name} · {size(d.size_bytes)} · added {fmtDate(d.created_at.slice(0, 10))}{d.uploaded_by_name ? ` by ${d.uploaded_by_name}` : ''}</div>
                </div>
                {admin && <div className="flex shrink-0 items-center gap-2 text-xs">
                  <button type="button" className="text-slate-400 hover:text-slate-700 hover:underline" title={d.internal ? 'Show this document to everybody who is signed in' : 'Hide this document from everybody except claims administrators'} onClick={() => void setInternal(d, !d.internal)}>{d.internal ? 'show to all' : 'make internal'}</button>
                  <button type="button" className="text-slate-400 hover:text-red-600" onClick={() => void remove(d)}>remove</button>
                </div>}
              </li>
            ))}
          </ul>
        </div>) })}
      {admin && (adding ? (
        <div className="space-y-2 rounded-md border border-slate-200 bg-slate-50 p-3">
          <div className="grid gap-2 sm:grid-cols-2">
            <label className="text-xs text-slate-600">Group<select className={box} value={f.category} onChange={(e) => setF({ ...f, category: e.target.value })}>{LIBRARY_CATEGORIES.map((c) => <option key={c}>{c}</option>)}</select></label>
            <label className="text-xs text-slate-600">Name of the document<input className={box} value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} placeholder="e.g. Motor accident claim form (blank)" /></label>
          </div>
          <label className="block text-xs text-slate-600">When to use it (optional)<input className={box} value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} /></label>
          <input ref={input} type="file" accept={ACCEPT} className="block text-xs" />
          <label className="flex items-center gap-2 text-xs text-slate-600"><input type="checkbox" checked={f.internal} onChange={(e) => setF({ ...f, internal: e.target.checked })} />Internal: claims administrators only (use this for anything with an ID number on it)</label>
          <div className="flex gap-2"><Button size="sm" disabled={!!busy} onClick={() => void add()}>{busy ? 'Uploading…' : 'Add to the library'}</Button><Button size="sm" variant="secondary" onClick={() => { setAdding(false); setErr(null) }}>Cancel</Button></div>
        </div>
      ) : <Button size="sm" variant="secondary" onClick={() => setAdding(true)}>Add a document</Button>)}
    </div>
  )
}
