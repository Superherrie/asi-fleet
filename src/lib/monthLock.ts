import { useCallback, useEffect, useState } from 'react'
import { supabase } from './supabase'
import type { PeriodLock, ReopenRequest } from './types'

/** Where a month stands for one traveller: closed or not, their latest reopen request, and whether they may work on it. */
export interface MonthState { lock: PeriodLock | null; request: ReopenRequest | null; open: boolean; openUntil: string | null }

const stillOpen = (r: ReopenRequest) => r.status === 'approved' && (!r.open_until || new Date(r.open_until).getTime() > Date.now())

/** Closed months (payroll entries sent) and this traveller's reopen requests. The database enforces the lock; this drives the screens. */
export function useMonthLocks(employeeId: number | null) {
  const [locks, setLocks] = useState<PeriodLock[]>([]); const [requests, setRequests] = useState<ReopenRequest[]>([])
  const reload = useCallback(async () => {
    const [l, r] = await Promise.all([
      supabase.from('fleet_period_locks').select('*'),
      employeeId == null ? Promise.resolve({ data: [] as ReopenRequest[] }) : supabase.from('fleet_reopen_requests').select('*').eq('employee_id', employeeId).order('id', { ascending: false }),
    ])
    setLocks((l.data ?? []) as PeriodLock[]); setRequests((r.data ?? []) as ReopenRequest[])
  }, [employeeId])
  useEffect(() => { void reload() }, [reload])
  const stateOf = (period: string): MonthState => {
    const lock = locks.find((x) => x.period === period) ?? null
    const mine = requests.filter((x) => x.period === period)
    const reopened = mine.find(stillOpen)
    return { lock, request: mine[0] ?? null, open: !lock || !!reopened, openUntil: reopened?.open_until ?? null }
  }
  return { locks, requests, stateOf, reload }
}
