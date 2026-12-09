-- 056: New vehicles — every vehicle that is planned, on order or on its way to a branch (the New vehicles page).
--
-- One row per vehicle from the day it is decided until it is handed over at the branch: who supplies it, what it must be
-- fitted with (canopy, roof rack, towbar, mine spec), when it is needed, when it is expected in Johannesburg, when it is
-- branded and when it goes to the branch. A fitting or the branding left empty (null) means "still to confirm".
-- Dates that are not filled in are worked out on the page from the order date and the planning allowances.
-- Fleet administrators keep the list; a login with the all-vehicle view sees everything; a branch manager sees the
-- vehicles for their own branches.
-- (The registrations a supplier bills that are not on the fleet master are a different list: Fleet → New registrations.)

create table if not exists fleet_new_vehicles (
  id                bigserial primary key,
  branch_id         bigint references fleet_branches(id),
  description       text not null,                 -- e.g. Mahindra Pik Up S6 double cab 4x2
  for_whom          text,                          -- driver or team it is meant for
  replaces          text,                          -- registration(s) it replaces, free text
  supplier          text,                          -- WesBank lease, Avis lease, Purchased ...
  reference         text,                          -- quote or order form number
  monthly_rental    numeric(12,2),                 -- excl VAT
  status            text not null default 'planned'
                    check (status in ('planned','quoted','ordered','on_its_way','delivered','branding','ready','at_branch','cancelled')),
  needed_by         date,                          -- the day the branch needs it
  ordered_on        date,
  lead_weeks        smallint check (lead_weeks is null or lead_weeks between 0 and 104),   -- delivery time the dealer quoted
  expected_date     date,                          -- expected delivery in Johannesburg
  delivered_on      date,
  canopy            boolean,
  roof_rack         boolean,
  towbar            boolean,
  mine_spec         boolean,
  branding          boolean,
  extras            text,                          -- other fittings
  branding_date     date,                          -- forecast or booked
  branding_booked   boolean not null default false,
  branded_on        date,
  branch_date       date,                          -- planned handover at the branch
  at_branch_on      date,
  insurance_added   boolean not null default false,
  tracking_ordered  boolean not null default false,
  fuel_card_ordered boolean not null default false,
  registration      text,
  notes             text,
  updated_by_name   text not null default '',
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now()
);
create index if not exists fleet_new_vehicles_branch on fleet_new_vehicles (branch_id);

create or replace function fleet_new_vehicle_stamp() returns trigger language plpgsql security definer set search_path = public as
$$ begin
  new.updated_at := now();
  new.updated_by_name := coalesce(fleet_my_name(), nullif(new.updated_by_name, ''), '');
  return new;
end $$;
drop trigger if exists fleet_new_vehicle_stamp on fleet_new_vehicles;
create trigger fleet_new_vehicle_stamp before insert or update on fleet_new_vehicles for each row execute function fleet_new_vehicle_stamp();

alter table fleet_new_vehicles enable row level security;
drop policy if exists nv_select on fleet_new_vehicles;
create policy nv_select on fleet_new_vehicles for select to authenticated
  using (fleet_can_view_all() or branch_id in (select * from fleet_my_branches()));
drop policy if exists nv_admin on fleet_new_vehicles;
create policy nv_admin on fleet_new_vehicles for all to authenticated using (fleet_is_admin()) with check (fleet_is_admin());
revoke all on fleet_new_vehicles from anon;
grant select, insert, update, delete on fleet_new_vehicles to authenticated;
grant usage, select on sequence fleet_new_vehicles_id_seq to authenticated;
