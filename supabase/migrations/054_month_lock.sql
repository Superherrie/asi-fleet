-- 054: Closing a month for travel logs once its payroll entries have gone to payroll.
--
-- A closed month takes no new logs and no changes to draft or returned logs from the traveller. The traveller asks for the
-- month to be reopened and must give a reason; an administrator approves or declines. An approved request opens the month
-- for that one person for 7 days. Everything that reaches payroll after the month closed is flagged late: it is paid with
-- the next run, in the "late claims" section of that month's payroll entries.
--
-- Not blocked: administrators (they capture on behalf of people), the service role (imports), and a manager approving or
-- returning a log that was submitted before the month closed.

create table if not exists fleet_period_locks (
  period          text primary key check (period ~ '^[0-9]{4}-[0-9]{2}$'),
  locked_at       timestamptz not null default now(),
  locked_by       uuid,
  locked_by_name  text,
  note            text
);

create table if not exists fleet_reopen_requests (
  id                 bigserial primary key,
  period             text not null check (period ~ '^[0-9]{4}-[0-9]{2}$'),
  employee_id        bigint not null references fleet_employees(id) on delete cascade,
  reason             text not null check (length(btrim(reason)) >= 10),
  status             text not null default 'pending' check (status in ('pending', 'approved', 'declined')),
  requested_by       uuid,
  requested_by_name  text,
  requested_at       timestamptz not null default now(),
  decided_by         uuid,
  decided_by_name    text,
  decided_at         timestamptz,
  decision_note      text,
  open_until         timestamptz
);
create index if not exists fleet_reopen_requests_emp on fleet_reopen_requests (employee_id, period);

alter table fleet_travel_logs add column if not exists late boolean not null default false;

-- read: any signed-in staff member sees which months are closed; a request is seen by its owner, their manager and administrators.
-- write: only through the functions below.
alter table fleet_period_locks enable row level security;
alter table fleet_reopen_requests enable row level security;
revoke all on fleet_period_locks, fleet_reopen_requests from anon;
revoke insert, update, delete, truncate on fleet_period_locks, fleet_reopen_requests from authenticated;
drop policy if exists period_locks_select on fleet_period_locks;
create policy period_locks_select on fleet_period_locks for select to authenticated using (not (select fleet_is_external()));
drop policy if exists reopen_select on fleet_reopen_requests;
create policy reopen_select on fleet_reopen_requests for select to authenticated
  using (fleet_is_admin() or employee_id = fleet_my_employee() or fleet_manages(employee_id));

alter table fleet_notifications drop constraint if exists fleet_notifications_kind_check;
alter table fleet_notifications add constraint fleet_notifications_kind_check
  check (kind in ('log_submitted', 'log_approved', 'log_rejected', 'log_reminder', 'reopen_request', 'reopen_decided'));

create or replace function fleet_month_name(p_period text) returns text language sql immutable as
$$ select to_char(to_date(p_period || '-01', 'YYYY-MM-DD'), 'FMMonth YYYY') $$;

-- is the month open for this person: not closed, or reopened for them and still inside the 7 days
create or replace function fleet_period_open(p_period text, p_employee bigint)
returns boolean language sql stable security definer set search_path = public as
$$
  select not exists (select 1 from fleet_period_locks where period = p_period)
      or exists (select 1 from fleet_reopen_requests r
                  where r.period = p_period and r.employee_id = p_employee and r.status = 'approved'
                    and (r.open_until is null or r.open_until > now()))
$$;

-- ---------------------------------------------------------------- the lock itself
create or replace function fleet_travel_log_period_lock()
returns trigger language plpgsql security definer set search_path = public as
$$
declare own_work boolean; reaches_payroll boolean;
begin
  if not exists (select 1 from fleet_period_locks where period = new.period) then return new; end if;
  if tg_op = 'INSERT' then
    own_work := true; reaches_payroll := true;
  else
    own_work := old.status in ('draft', 'rejected');
    reaches_payroll := new.status is distinct from old.status and new.status in ('submitted', 'approved');
  end if;
  -- the traveller's own work on a closed month: a new log, or changing / submitting a draft or returned log
  if own_work and auth.uid() is not null and not fleet_is_admin() and not fleet_period_open(new.period, new.employee_id) then
    raise exception '% is closed: its payroll entries have gone to payroll. Ask for the month to be reopened under My Travel Logs and give your reason.', fleet_month_name(new.period);
  end if;
  -- whatever reaches payroll after the month closed is a late claim
  if reaches_payroll then new.late := true; end if;
  return new;
end $$;
drop trigger if exists fleet_travel_log_period_lock on fleet_travel_logs;
create trigger fleet_travel_log_period_lock before insert or update on fleet_travel_logs for each row execute function fleet_travel_log_period_lock();

-- the day-by-day lines follow the log
create or replace function fleet_log_editable(log bigint)
returns boolean language sql stable security definer set search_path = public as
$$
  select exists (
    select 1 from fleet_travel_logs l
    where l.id = log
      and (fleet_is_admin() or (l.employee_id = fleet_my_employee() and l.status in ('draft','rejected') and fleet_period_open(l.period, l.employee_id)))
  )
$$;

-- ---------------------------------------------------------------- close / reopen a month (administrators)
create or replace function fleet_lock_period(p_period text, p_note text default null)
returns void language plpgsql security definer set search_path = public as
$$
begin
  if not fleet_is_admin() then raise exception 'Administrators only'; end if;
  if p_period !~ '^[0-9]{4}-[0-9]{2}$' then raise exception 'Month must look like 2026-11'; end if;
  insert into fleet_period_locks (period, locked_by, locked_by_name, note)
  values (p_period, auth.uid(), fleet_my_name(), nullif(btrim(coalesce(p_note, '')), ''))
  on conflict (period) do nothing;
end $$;

create or replace function fleet_unlock_period(p_period text)
returns void language plpgsql security definer set search_path = public as
$$
begin
  if not fleet_is_admin() then raise exception 'Administrators only'; end if;
  delete from fleet_period_locks where period = p_period;
end $$;

-- ---------------------------------------------------------------- ask for a closed month to be reopened (the traveller, or an administrator for them)
create or replace function fleet_request_reopen(p_period text, p_reason text, p_employee bigint default null)
returns bigint language plpgsql security definer set search_path = public as
$$
declare emp bigint; e fleet_employees; lk fleet_period_locks; to_mail text; app_url text; new_id bigint;
begin
  emp := coalesce(p_employee, fleet_my_employee());
  if emp is null then raise exception 'Your login is not linked to an employee record'; end if;
  if not (fleet_is_admin() or emp = fleet_my_employee()) then raise exception 'You can only ask for your own travel logs'; end if;
  select * into lk from fleet_period_locks where period = p_period;
  if lk.period is null then raise exception '% is not closed', fleet_month_name(p_period); end if;
  if length(btrim(coalesce(p_reason, ''))) < 10 then raise exception 'Give the reason the log is late, in a sentence'; end if;
  if fleet_period_open(p_period, emp) then raise exception '% is already open for you', fleet_month_name(p_period); end if;
  if exists (select 1 from fleet_reopen_requests where period = p_period and employee_id = emp and status = 'pending') then
    raise exception 'Your earlier request for % is still waiting for an answer', fleet_month_name(p_period);
  end if;
  select * into e from fleet_employees where id = emp;
  insert into fleet_reopen_requests (period, employee_id, reason, requested_by, requested_by_name)
  values (p_period, emp, btrim(p_reason), auth.uid(), fleet_my_name()) returning id into new_id;
  -- tell the person who closed the month (or, failing that, an administrator)
  to_mail := coalesce((select email from fleet_profiles where user_id = lk.locked_by and coalesce(email, '') <> ''),
                      (select email from fleet_profiles where is_admin and coalesce(email, '') <> '' order by full_name limit 1));
  select value into app_url from fleet_settings where key = 'app_url';
  if to_mail is not null then
    insert into fleet_notifications (kind, to_email, cc_email, subject, body)
    values ('reopen_request', to_mail, nullif(e.email, ''),
      format('Request to reopen %s: %s', fleet_month_name(p_period), e.full_name),
      format(E'%s asks for %s to be reopened for a travel log.\n\nReason: %s\n\nApprove or decline it in the app under Payroll: %s#/payroll\n\nIf approved, the month opens for %s only, for 7 days, and the log is paid as a late claim with the next payroll run.',
             e.full_name, fleet_month_name(p_period), btrim(p_reason), coalesce(app_url, ''), e.full_name));
  end if;
  return new_id;
end $$;

-- ---------------------------------------------------------------- approve / decline (administrators)
create or replace function fleet_decide_reopen(p_id bigint, p_approve boolean, p_note text default null)
returns void language plpgsql security definer set search_path = public as
$$
declare r fleet_reopen_requests; e fleet_employees; app_url text; until_ts timestamptz;
begin
  if not fleet_is_admin() then raise exception 'Administrators only'; end if;
  select * into r from fleet_reopen_requests where id = p_id;
  if r.id is null then raise exception 'Request not found'; end if;
  if r.status <> 'pending' then raise exception 'This request has already been %', r.status; end if;
  until_ts := case when p_approve then now() + interval '7 days' end;
  update fleet_reopen_requests
     set status = case when p_approve then 'approved' else 'declined' end, decided_by = auth.uid(), decided_by_name = fleet_my_name(),
         decided_at = now(), decision_note = nullif(btrim(coalesce(p_note, '')), ''), open_until = until_ts
   where id = p_id;
  select * into e from fleet_employees where id = r.employee_id;
  select value into app_url from fleet_settings where key = 'app_url';
  if coalesce(e.email, '') <> '' then
    insert into fleet_notifications (kind, to_email, subject, body)
    values ('reopen_decided', e.email,
      format('%s travel log: %s', fleet_month_name(r.period), case when p_approve then 'month reopened for you' else 'request declined' end),
      case when p_approve then
        format(E'%s is open for you again until %s.\n\nCapture and submit your travel log in the app: %s#/my-logs\n\nBecause the month had closed, the claim is late: it is paid with the next payroll run, not this one.%s',
               fleet_month_name(r.period), to_char(until_ts at time zone 'Africa/Johannesburg', 'FMDD Mon YYYY'), coalesce(app_url, ''),
               case when nullif(btrim(coalesce(p_note, '')), '') is not null then E'\n\nNote: ' || btrim(p_note) else '' end)
      else
        format(E'Your request to reopen %s was declined.%s',
               fleet_month_name(r.period),
               case when nullif(btrim(coalesce(p_note, '')), '') is not null then E'\n\nReason: ' || btrim(p_note) else '' end)
      end);
  end if;
end $$;

revoke all on function fleet_lock_period(text, text), fleet_unlock_period(text), fleet_request_reopen(text, text, bigint), fleet_decide_reopen(bigint, boolean, text) from public, anon;
grant execute on function fleet_lock_period(text, text), fleet_unlock_period(text), fleet_request_reopen(text, text, bigint), fleet_decide_reopen(bigint, boolean, text) to authenticated;
