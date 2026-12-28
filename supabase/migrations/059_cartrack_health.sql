-- 059: Cartrack health report (Herman, 28 Dec 2026).
--   Cartrack's account manager mails three workbooks each month: the Health Report (status, battery, last ignition and odometer
--   per unit), the All Contract Analysis Report (every contract with its state, package and monthly fee) and the Active Vehicle
--   List (unit type, fitment date, emergency contacts). They are loaded together as one dated snapshot under Fleet -> Tracker
--   health; a later load of the same report date replaces the earlier one. The app compares the snapshot with the fleet master:
--   units on vehicles that left the fleet, active vehicles without a unit, units that need attention, fees that differ from the
--   invoice, and emergency contacts who are no longer on the staff list.
--   Branch managers see the tracker status of their own vehicles (fleet_branch_tracker_health); the contacts stay with the administrators.

create table if not exists fleet_cartrack_reports (
  id             bigint generated always as identity primary key,
  report_date    date not null unique,
  account        text,
  file_names     text,
  unit_count     int not null default 0,
  loaded_by      uuid,
  loaded_by_name text,
  loaded_at      timestamptz not null default now()
);

-- one row per contract on Cartrack's list (all states); the health columns are filled on the active units
create table if not exists fleet_cartrack_units (
  id               bigint generated always as identity primary key,
  report_id        bigint not null references fleet_cartrack_reports(id) on delete cascade,
  reg              text not null,                                   -- as Cartrack writes it (may carry a suffix such as S1, OLD, -STOLEN)
  vehicle_id       bigint references fleet_vehicles(id) on delete set null,
  vin              text,
  contract_state   text not null,
  package          text,
  subscription     numeric(10,2),                                   -- monthly fee incl VAT
  contract_start   date,
  fitment_date     date,
  health_status    text,
  battery_v        numeric(6,2),
  last_ignition    timestamp,                                       -- as reported (South African time)
  odometer         int,
  insurance_broker text,
  policy_no        text
);
create index if not exists fleet_cartrack_units_report on fleet_cartrack_units(report_id);
create index if not exists fleet_cartrack_units_vehicle on fleet_cartrack_units(vehicle_id);

-- who Cartrack phones about a unit (names only, no numbers)
create table if not exists fleet_cartrack_contacts (
  id         bigint generated always as identity primary key,
  report_id  bigint not null references fleet_cartrack_reports(id) on delete cascade,
  reg        text not null,
  position   smallint not null,
  name       text not null
);
create index if not exists fleet_cartrack_contacts_report on fleet_cartrack_contacts(report_id);

alter table fleet_cartrack_reports enable row level security;
alter table fleet_cartrack_units enable row level security;
alter table fleet_cartrack_contacts enable row level security;

drop policy if exists ctr_all on fleet_cartrack_reports;
create policy ctr_all on fleet_cartrack_reports for all using (fleet_is_admin()) with check (fleet_is_admin());
drop policy if exists ctu_all on fleet_cartrack_units;
create policy ctu_all on fleet_cartrack_units for all using (fleet_is_admin()) with check (fleet_is_admin());
drop policy if exists ctc_all on fleet_cartrack_contacts;
create policy ctc_all on fleet_cartrack_contacts for all using (fleet_is_admin()) with check (fleet_is_admin());
-- logins with the all-vehicle view read the reports and units (not the contacts)
drop policy if exists view_all_select on fleet_cartrack_reports;
create policy view_all_select on fleet_cartrack_reports for select using (fleet_can_view_all());
drop policy if exists view_all_select on fleet_cartrack_units;
create policy view_all_select on fleet_cartrack_units for select using (fleet_can_view_all());

revoke all on fleet_cartrack_reports, fleet_cartrack_units, fleet_cartrack_contacts from anon;

-- tracker status of the vehicles in the caller's branches, from the latest report (one row per vehicle: the main unit, not a backup tag)
create or replace function fleet_branch_tracker_health()
returns table (vehicle_id bigint, report_date date, health_status text, battery_v numeric, last_ignition timestamp)
language sql stable security definer set search_path = public as
$$
  select distinct on (u.vehicle_id) u.vehicle_id, r.report_date, u.health_status, u.battery_v, u.last_ignition
  from fleet_cartrack_units u
  join fleet_cartrack_reports r on r.id = u.report_id
  join fleet_vehicles v on v.id = u.vehicle_id
  where r.report_date = (select max(report_date) from fleet_cartrack_reports)
    and u.contract_state = 'Active' and u.health_status is not null
    and v.branch_id in (select * from fleet_my_branches())
  order by u.vehicle_id, (u.odometer is null), u.id
$$;
revoke all on function fleet_branch_tracker_health() from public, anon;
grant execute on function fleet_branch_tracker_health() to authenticated;
