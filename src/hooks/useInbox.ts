import { useEffect, useState } from 'react'
import { supabase } from '../lib/supabase'

export interface InboxSync { configured?: boolean; mailbox?: string; canRead?: boolean; added?: number; more?: boolean; error?: string; problems?: string[]; total?: number | null; unread?: number | null }

/** Tells every open counter that the inbox changed (a mail was copied in, or marked done). */
export const inboxChanged = () => window.dispatchEvent(new Event('fleet-inbox-changed'))

/** Copies new mail from the app's mailbox into the app. One call copies a batch; this keeps going while there is more (first run, a backlog). */
export async function syncInbox(maxCalls = 6): Promise<InboxSync> {
  let added = 0; let last: InboxSync = {}
  for (let i = 0; i < maxCalls; i++) {
    const { data, error } = await supabase.functions.invoke('fleet-inbox', { body: { action: 'sync' } })
    if (error) return { ...last, added, error: `Could not reach the mail function: ${error.message}` }
    last = (data ?? {}) as InboxSync; added += last.added ?? 0
    if (last.error || !last.more) break
  }
  if (added) inboxChanged()
  return { ...last, added }
}

/** Fleet administrators: while the app is open, look for new mail every five minutes and count the mails that still need attention. */
export function useInboxCount(enabled: boolean) {
  const [count, setCount] = useState(0)
  useEffect(() => {
    if (!enabled) return
    let stopped = false; let canRead = true
    const recount = async () => {
      const { count: c } = await supabase.from('fleet_inbox_messages').select('id', { count: 'exact', head: true }).eq('status', 'new').eq('kind', 'mail')
      if (!stopped) setCount(c ?? 0)
    }
    const tick = async () => {
      if (canRead) { const r = await syncInbox(2); if (r.canRead === false || r.error) canRead = false }   // no read access yet: don't keep asking; the Inbox page checks again when it is opened
      await recount()
    }
    void tick(); const timer = setInterval(() => void tick(), 5 * 60000)
    const onChange = () => void recount(); window.addEventListener('fleet-inbox-changed', onChange)
    return () => { stopped = true; clearInterval(timer); window.removeEventListener('fleet-inbox-changed', onChange) }
  }, [enabled])
  return count
}
