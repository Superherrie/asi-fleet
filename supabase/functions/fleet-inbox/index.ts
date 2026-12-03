// Copies mail that arrives in the app's own mailbox (fleet_settings.notify_from, e.g. fleet@asiconnect.co.za) into
// fleet_inbox_messages, so replies to the app's reminders and approval mails are seen in the app (Inbox page).
// Uses the same Entra app registration as fleet-notify (MS_TENANT_ID, MS_CLIENT_ID, MS_CLIENT_SECRET); it needs the Graph
// application permission Mail.Read on that mailbox. Read-only: nothing in the mailbox is changed, moved or marked.
//   (no action) / 'sync'   fleet administrator or the service role: copy new mail (up to BATCH per call; { more: true } = call again)
//   action 'status'         fleet administrator: { configured, mailbox, canRead, total, unread } — can the app read the mailbox?
import { createClient, type SupabaseClient } from 'jsr:@supabase/supabase-js@2'

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, 'Content-Type': 'application/json' } })

const BUCKET = 'fleet-inbox'
const BATCH = 20                      // new mails copied per call
const PAGE = 50                       // mails listed per Graph page
const MAX_PAGES = 10                  // newest 500 mails are looked at
const MAX_ATTACHMENT = 15 * 1048576   // larger attachments are listed but not copied
const MAX_BODY = 30000
const NOT_SET = 'E-mail is not set up yet: the Microsoft 365 keys (MS_TENANT_ID, MS_CLIENT_ID, MS_CLIENT_SECRET) are not on the server.'
const NO_READ = 'Microsoft 365 has not given the app read access to this mailbox yet (Graph application permission Mail.Read). Until IT adds it, mail sent to this address is not shown here.'
const GRAPH = 'https://graph.microsoft.com/v1.0'

type Addr = { emailAddress?: { name?: string; address?: string } }
type GraphMessage = {
  id: string; internetMessageId?: string; conversationId?: string; receivedDateTime: string; subject?: string; bodyPreview?: string
  body?: { content?: string }; from?: Addr; toRecipients?: Addr[]; ccRecipients?: Addr[]; hasAttachments?: boolean
}
type GraphAttachment = { id: string; name?: string; contentType?: string; size?: number; isInline?: boolean; '@odata.type'?: string }

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })
  try {
    const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } })
    const jwt = (req.headers.get('Authorization') ?? '').replace('Bearer ', '')
    const isService = !!jwt && jwt === Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')
    if (!isService) {
      const { data: caller } = await admin.auth.getUser(jwt)
      if (!caller?.user) return json({ error: 'Not authenticated' }, 401)
      const { data: prof } = await admin.from('fleet_profiles').select('is_admin, role').eq('user_id', caller.user.id).maybeSingle()
      if (!prof || !(prof.is_admin || ['admin', 'finance', 'payroll'].includes(prof.role))) return json({ error: 'Fleet administrators only' }, 403)
    }
    let body: Record<string, unknown> = {}; try { body = await req.json() } catch { /* called without a body */ }
    const action = String(body.action ?? 'sync')

    const { data: st } = await admin.from('fleet_settings').select('key,value').eq('key', 'notify_from')
    const mailbox = Deno.env.get('NOTIFY_FROM') || st?.[0]?.value || 'fleet@asiconnect.co.za'
    const configured = !!(Deno.env.get('MS_TENANT_ID') && Deno.env.get('MS_CLIENT_ID') && Deno.env.get('MS_CLIENT_SECRET'))
    if (!configured) return json({ configured, mailbox, canRead: false, error: NOT_SET })
    const tk = await graphToken(); if ('error' in tk) return json({ configured, mailbox, canRead: false, error: tk.error })
    const headers = { Authorization: `Bearer ${tk.token}`, Prefer: 'IdType="ImmutableId", outlook.body-content-type="text"' }
    const box = `${GRAPH}/users/${encodeURIComponent(mailbox)}`

    if (action === 'status') {
      const res = await fetch(`${box}/mailFolders/inbox?$select=totalItemCount,unreadItemCount`, { headers })
      if (!res.ok) return json({ configured, mailbox, canRead: false, error: await refusal(res) })
      const f = await res.json()
      return json({ configured, mailbox, canRead: true, total: f.totalItemCount ?? null, unread: f.unreadItemCount ?? null })
    }

    // 1) list the inbox newest first until a whole page is already in the app
    const fresh: { id: string; receivedDateTime: string }[] = []
    let url: string | null = `${box}/mailFolders/inbox/messages?$select=id,receivedDateTime&$orderby=receivedDateTime desc&$top=${PAGE}`
    for (let page = 0; url && page < MAX_PAGES; page++) {
      const res: Response = await fetch(url, { headers })
      if (!res.ok) return json({ configured, mailbox, canRead: false, added: 0, error: await refusal(res) })
      const j = await res.json(); const list = (j.value ?? []) as { id: string; receivedDateTime: string }[]
      if (!list.length) break
      const { data: known, error } = await admin.from('fleet_inbox_messages').select('graph_id').in('graph_id', list.map((m) => m.id))
      if (error) return json({ error: error.message }, 500)
      const have = new Set((known ?? []).map((k) => k.graph_id as string))
      const unseen = list.filter((m) => !have.has(m.id)); fresh.push(...unseen)
      if (!unseen.length) break
      url = (j['@odata.nextLink'] as string | undefined) ?? null
    }
    if (!fresh.length) return json({ configured, mailbox, canRead: true, added: 0, more: false })

    // 2) copy the oldest of them first
    fresh.sort((a, b) => a.receivedDateTime.localeCompare(b.receivedDateTime))
    const todo = fresh.slice(0, BATCH)
    const match = await loadMatchers(admin)
    let added = 0; const problems: string[] = []
    for (const m of todo) {
      const res = await fetch(`${box}/messages/${m.id}?$select=id,internetMessageId,conversationId,receivedDateTime,subject,bodyPreview,body,from,toRecipients,ccRecipients,hasAttachments`, { headers })
      if (!res.ok) { problems.push(await refusal(res)); continue }
      const g = (await res.json()) as GraphMessage
      const fromEmail = (g.from?.emailAddress?.address ?? '').toLowerCase(); const subject = g.subject ?? ''
      const text = (g.body?.content ?? '').replace(/\r\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim()
      const { data: row, error } = await admin.from('fleet_inbox_messages').insert({
        graph_id: g.id, internet_message_id: g.internetMessageId ?? null, conversation_id: g.conversationId ?? null, received_at: g.receivedDateTime,
        from_name: g.from?.emailAddress?.name ?? '', from_email: fromEmail, to_emails: addrs(g.toRecipients), cc_emails: addrs(g.ccRecipients),
        subject, preview: (g.bodyPreview ?? '').slice(0, 300), body: text.slice(0, MAX_BODY), has_attachments: !!g.hasAttachments,
        kind: kindOf(subject, fromEmail), employee_id: match.employee(fromEmail), vehicle_id: match.vehicle(`${subject}\n${text.slice(0, 4000)}`),
      }).select('id').single()
      if (error) { if (!/duplicate key/i.test(error.message)) problems.push(error.message); continue }   // duplicate = another call copied it meanwhile
      added++
      if (g.hasAttachments) { const p = await copyAttachments(admin, box, headers, g.id, row.id as number); if (p) problems.push(p) }
    }
    return json({ configured, mailbox, canRead: true, added, more: fresh.length > todo.length, ...(problems.length ? { problems: problems.slice(0, 5) } : {}) })
  } catch (e) {
    return json({ error: (e as Error).message }, 500)
  }
})

/** App-only sign-in to Microsoft Graph (client credentials). */
async function graphToken(): Promise<{ token: string } | { error: string }> {
  try {
    const res = await fetch(`https://login.microsoftonline.com/${Deno.env.get('MS_TENANT_ID')}/oauth2/v2.0/token`, {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_id: Deno.env.get('MS_CLIENT_ID')!, client_secret: Deno.env.get('MS_CLIENT_SECRET')!, scope: 'https://graph.microsoft.com/.default', grant_type: 'client_credentials' }),
    })
    const j = await res.json().catch(() => ({}))
    if (!res.ok || !j.access_token) return { error: `Microsoft 365 sign-in failed: ${String(j.error_description ?? j.error ?? res.status).slice(0, 300)}` }
    return { token: j.access_token as string }
  } catch (e) { return { error: `Microsoft 365 sign-in failed: ${(e as Error).message}` } }
}

/** Why Microsoft refused a read: 401/403 means the Mail.Read permission is not there yet. */
async function refusal(res: Response): Promise<string> {
  const t = (await res.text()).slice(0, 300)
  return res.status === 401 || res.status === 403 ? NO_READ : `Microsoft 365 refused the request (${res.status}): ${t}`
}

const addrs = (list: Addr[] | undefined) => (list ?? []).map((a) => a.emailAddress?.address ?? '').filter(Boolean).join('; ')

function kindOf(subject: string, from: string): 'mail' | 'auto_reply' | 'bounce' {
  if (/^(undeliverable|delivery (status notification|has failed)|mail delivery (failed|subsystem))/i.test(subject) || /^(postmaster|mailer-daemon|microsoftexchange)/i.test(from)) return 'bounce'
  if (/^(automatic reply|auto(matic)?[- ]?(reply|response)|out of (the )?office)/i.test(subject)) return 'auto_reply'
  return 'mail'
}

/** Sender → employee (on e-mail address) and text → vehicle (a registration, or a supplier's other label for it, in the subject or text). */
async function loadMatchers(admin: SupabaseClient) {
  const norm = (s: unknown) => String(s ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '')
  const [{ data: emps }, { data: vehs }] = await Promise.all([
    admin.from('fleet_employees').select('id, email, active').not('email', 'is', null),
    admin.from('fleet_vehicles').select('id, registration, alt_regs'),
  ])
  const byEmail = new Map<string, number>()
  for (const e of (emps ?? []).sort((a, b) => Number(a.active) - Number(b.active))) if (e.email) byEmail.set(String(e.email).toLowerCase(), e.id as number)   // an active record wins
  const byReg = new Map<string, number>()
  for (const v of vehs ?? []) for (const r of [v.registration, ...((v.alt_regs as string[] | null) ?? [])]) { const k = norm(r); if (k.length >= 6 && !byReg.has(k)) byReg.set(k, v.id as number) }
  return {
    employee: (email: string) => byEmail.get(email) ?? null,
    vehicle: (text: string) => {
      const words = text.toUpperCase().split(/[^A-Z0-9]+/).filter(Boolean)
      for (let i = 0; i < words.length; i++) {       // a registration may be typed as one word or with spaces: KK34SZGP, KK 34 SZ GP
        let joined = ''
        for (let n = 0; n < 4 && i + n < words.length; n++) { joined += words[i + n]; if (joined.length > 12) break; const id = byReg.get(joined); if (id != null) return id }
      }
      return null
    },
  }
}

/** Copies a mail's file attachments into storage. Returns a problem text, or null. */
async function copyAttachments(admin: SupabaseClient, box: string, headers: Record<string, string>, graphId: string, messageId: number): Promise<string | null> {
  const res = await fetch(`${box}/messages/${graphId}/attachments?$select=id,name,contentType,size,isInline`, { headers })
  if (!res.ok) return `Attachments not read: ${await refusal(res)}`
  const list = ((await res.json()).value ?? []) as GraphAttachment[]
  let n = 0; const problems: string[] = []
  for (const a of list) {
    if (a.isInline || a['@odata.type'] !== '#microsoft.graph.fileAttachment') continue   // signature logos; attached mails and links are not copied
    const name = a.name || 'attachment'; const row = { message_id: messageId, file_name: name, mime: a.contentType ?? null, size_bytes: a.size ?? null }
    if ((a.size ?? 0) > MAX_ATTACHMENT) { await admin.from('fleet_inbox_attachments').insert({ ...row, path: null }); continue }
    const file = await fetch(`${box}/messages/${graphId}/attachments/${a.id}/$value`, { headers: { Authorization: headers.Authorization, Prefer: 'IdType="ImmutableId"' } })
    if (!file.ok) { problems.push(`${name}: ${file.status}`); await admin.from('fleet_inbox_attachments').insert({ ...row, path: null }); continue }
    const safe = name.normalize('NFKD').replace(/[^\w.\- ]+/g, '').replace(/\s+/g, '_').slice(-80) || 'file'
    const path = `${messageId}/${n++}_${safe}`
    const up = await admin.storage.from(BUCKET).upload(path, await file.arrayBuffer(), { contentType: a.contentType || 'application/octet-stream', upsert: true })
    await admin.from('fleet_inbox_attachments').insert({ ...row, path: up.error ? null : path })
    if (up.error) problems.push(`${name}: ${up.error.message}`)
  }
  return problems.length ? `Attachments not copied: ${problems.join('; ')}` : null
}
