-- 050: Insurance claims workflow.
--   * every claim gets a checklist (what to report, the photos the insurer asks for, the documents, the write-off pack, close-out);
--     files are uploaded against a checklist line, which ticks it off
--   * branch managers report incidents on their branch's vehicles; a claims administrator drives the claim from there
--   * deadlines and money: next action + due date, authorised / invoiced / paid amounts, what we recover from a driver or third party
--   * outside parties who use our vehicles (role 'external') see and report claims on the vehicles given to them, and nothing else

-- ---------------------------------------------------------------- claim fields
alter table fleet_insurance_claims
  add column if not exists incident_time      text,            -- hh:mm, matters for the 23:00-04:00 excess
  add column if not exists damage             text,            -- what is damaged
  add column if not exists inspect_at         text,            -- where the vehicle / item can be inspected now
  add column if not exists third_party        text,            -- other party: name, phone, registration, insurer
  add column if not exists police_officer     text,
  add column if not exists police_report_date date,
  add column if not exists next_action_due    date,            -- due date of "outstanding / next action"
  add column if not exists authorised_amount  numeric(14,2),   -- repair amount the insurer authorised
  add column if not exists invoice_amount     numeric(14,2),   -- final repair invoice, incl. VAT
  add column if not exists paid_date          date,            -- insurer's payment in our bank
  add column if not exists paid_ref           text,
  add column if not exists recovery_from      text,            -- who owes us our share (driver, third party)
  add column if not exists recovery_amount    numeric(14,2),
  add column if not exists recovery_received  numeric(14,2),
  add column if not exists insurer_reason     text,            -- insurer's reason when not paid (below excess, rejected …)
  add column if not exists reported_by_name   text;

alter table fleet_insurance_claims drop constraint if exists fleet_insurance_claims_status_check;
alter table fleet_insurance_claims add constraint fleet_insurance_claims_status_check
  check (status in ('reported','documents_outstanding','registered','assessment','approved','in_repair','write_off','settled','not_claimed','rejected','withdrawn'));
alter table fleet_insurance_claims drop constraint if exists fleet_insurance_claims_incident_type_check;
alter table fleet_insurance_claims add constraint fleet_insurance_claims_incident_type_check
  check (incident_type in ('accident','hijacking','theft','break_in','windscreen','third_party','stock_in_transit','equipment','other'));

insert into fleet_settings (key, value, description) values
  ('claims_owner', 'Herman de Vries', 'Person who drives new insurance claims on our side'),
  ('claims_broker_email', 'claims@asi.co.za', 'Broker mailbox for insurance claims (ASI Insure)')
on conflict (key) do nothing;

-- ---------------------------------------------------------------- outside parties and their vehicles
alter table fleet_profiles drop constraint if exists fleet_profiles_role_check;
alter table fleet_profiles add constraint fleet_profiles_role_check check (role in ('admin','finance','payroll','manager','driver','external'));

create table if not exists fleet_vehicle_access (
  user_id    uuid   not null references auth.users(id) on delete cascade,
  vehicle_id bigint not null references fleet_vehicles(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (user_id, vehicle_id)
);
alter table fleet_vehicle_access enable row level security;
drop policy if exists fva_select on fleet_vehicle_access;
create policy fva_select on fleet_vehicle_access for select using (user_id = auth.uid() or fleet_is_admin());
drop policy if exists fva_write on fleet_vehicle_access;
create policy fva_write on fleet_vehicle_access for all using (fleet_is_admin()) with check (fleet_is_admin());
grant select, insert, delete on fleet_vehicle_access to authenticated;

create or replace function fleet_my_vehicles() returns setof bigint language sql stable security definer set search_path = public as
$$ select vehicle_id from fleet_vehicle_access where user_id = auth.uid() $$;
grant execute on function fleet_my_vehicles() to authenticated;

create or replace function fleet_is_external() returns boolean language sql stable security definer set search_path = public as
$$ select coalesce((select role = 'external' from fleet_profiles where user_id = auth.uid()), false) $$;
grant execute on function fleet_is_external() to authenticated;

-- An outside login reads nothing from the tables every signed-in person may read, except the vehicles given to it.
drop policy if exists external_vehicles on fleet_vehicles;
create policy external_vehicles on fleet_vehicles as restrictive for select using (not (select fleet_is_external()) or id in (select fleet_my_vehicles()));
do $$ declare t text; begin
  foreach t in array array['fleet_allocations','fleet_branches','fleet_claim_rates','fleet_copiers','fleet_employees','fleet_equipment_counts','fleet_equipment_items','fleet_reg_decisions','fleet_settings','fleet_vehicle_drivers'] loop
    execute format('drop policy if exists external_none on %I', t);
    execute format('create policy external_none on %I as restrictive for select using (not (select fleet_is_external()))', t);
  end loop;
end $$;

-- ---------------------------------------------------------------- who may see, report and add to a claim
create or replace function fleet_can_see_claim(p_claim bigint) returns boolean language sql stable security definer set search_path = public as
$$ select fleet_can_view_all() or fleet_claims_admin() or exists (select 1 from fleet_insurance_claims c where c.id = p_claim and (c.branch_id in (select * from fleet_my_branches()) or c.vehicle_id in (select fleet_my_vehicles()))) $$;
create or replace function fleet_can_add_to_claim(p_claim bigint) returns boolean language sql stable security definer set search_path = public as
$$ select fleet_claims_admin() or exists (select 1 from fleet_insurance_claims c where c.id = p_claim and (c.branch_id in (select * from fleet_my_branches()) or c.vehicle_id in (select fleet_my_vehicles()))) $$;

drop policy if exists icl_select on fleet_insurance_claims;
create policy icl_select on fleet_insurance_claims for select using (fleet_can_view_all() or fleet_claims_admin() or branch_id in (select * from fleet_my_branches()) or vehicle_id in (select fleet_my_vehicles()));
-- branch managers (and outside parties, for their vehicles) report an incident and keep its incident details up to date;
-- the guard trigger below keeps status, claim number, owner and the money for the claims administrator
drop policy if exists icl_report on fleet_insurance_claims;
create policy icl_report on fleet_insurance_claims for insert with check (branch_id in (select * from fleet_my_branches()) or vehicle_id in (select fleet_my_vehicles()));
drop policy if exists icl_report_update on fleet_insurance_claims;
create policy icl_report_update on fleet_insurance_claims for update using (branch_id in (select * from fleet_my_branches()) or vehicle_id in (select fleet_my_vehicles()))
  with check (branch_id in (select * from fleet_my_branches()) or vehicle_id in (select fleet_my_vehicles()));
drop policy if exists ice_insert on fleet_insurance_claim_events;
create policy ice_insert on fleet_insurance_claim_events for insert with check (fleet_can_add_to_claim(claim_id));

create or replace function fleet_insurance_claim_guard() returns trigger language plpgsql security definer set search_path = public as
$$ declare v_branch bigint; v_admin boolean := auth.uid() is null or fleet_claims_admin();
begin
  if tg_op = 'INSERT' then
    if new.vehicle_id is not null then select branch_id into v_branch from fleet_vehicles where id = new.vehicle_id; end if;
    if not v_admin then
      new.branch_id := coalesce(v_branch, new.branch_id);
      new.status := 'reported'; new.claim_no := null; new.handler := null; new.reported_insurer := null; new.closed_date := null; new.owner_name := null;
      new.insurer := null; new.policy_no := null; new.reported_internal := current_date; new.reported_by_name := null;
      new.quote_amount := null; new.excess_amount := null; new.settlement_amount := null; new.authorised_amount := null; new.invoice_amount := null;
      new.paid_date := null; new.paid_ref := null; new.recovery_from := null; new.recovery_amount := null; new.recovery_received := null; new.insurer_reason := null;
    end if;
    new.branch_id         := coalesce(new.branch_id, v_branch);
    new.insurer           := coalesce(new.insurer, 'ONE Insurance (via ASI Insure Brokers)');
    new.policy_no         := coalesce(new.policy_no, case when new.incident_date < date '2026-11-01' then 'COMM/806363' else 'ONEC/1294647' end);
    new.owner_name        := coalesce(new.owner_name, (select value from fleet_settings where key = 'claims_owner'), 'Herman de Vries');
    new.reported_internal := coalesce(new.reported_internal, current_date);
    new.reported_by_name  := coalesce(new.reported_by_name, fleet_my_name());
    return new;
  end if;
  if not v_admin then
    new.vehicle_id := old.vehicle_id; new.branch_id := old.branch_id; new.status := old.status; new.claim_no := old.claim_no; new.handler := old.handler;
    new.reported_internal := old.reported_internal; new.reported_insurer := old.reported_insurer; new.closed_date := old.closed_date; new.owner_name := old.owner_name;
    new.insurer := old.insurer; new.policy_no := old.policy_no; new.reported_by_name := old.reported_by_name; new.outstanding := old.outstanding; new.next_action_due := old.next_action_due;
    new.quote_amount := old.quote_amount; new.excess_amount := old.excess_amount; new.settlement_amount := old.settlement_amount; new.authorised_amount := old.authorised_amount; new.invoice_amount := old.invoice_amount;
    new.paid_date := old.paid_date; new.paid_ref := old.paid_ref; new.recovery_from := old.recovery_from; new.recovery_amount := old.recovery_amount; new.recovery_received := old.recovery_received; new.insurer_reason := old.insurer_reason;
    new.created_by := old.created_by; new.created_at := old.created_at;
  end if;
  return new;
end $$;
drop trigger if exists fleet_insurance_claim_guard on fleet_insurance_claims;
create trigger fleet_insurance_claim_guard before insert or update on fleet_insurance_claims for each row execute function fleet_insurance_claim_guard();

-- ---------------------------------------------------------------- checklist
create table if not exists fleet_insurance_claim_items (
  id           bigserial primary key,
  claim_id     bigint not null references fleet_insurance_claims(id) on delete cascade,
  code         text not null,
  label        text not null,
  file_label   text,                                  -- short name used in the file name of an upload against this line
  grp          text not null check (grp in ('report','photos','documents','write_off','close_out')),
  kind         text not null default 'document' check (kind in ('document','photo','action')),
  required     boolean not null default true,
  owed_by      text,                                  -- who must supply it: Branch, Claims owner, Broker …
  hint         text,
  status       text not null default 'needed' check (status in ('needed','received','na')),
  note         text,
  done_on      date,
  done_by_name text,
  sort         int not null default 0,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  unique (claim_id, code)
);
create index if not exists fleet_insurance_claim_items_claim on fleet_insurance_claim_items(claim_id, sort);
alter table fleet_insurance_claim_files add column if not exists item_id bigint references fleet_insurance_claim_items(id) on delete set null;

alter table fleet_insurance_claim_items enable row level security;
drop policy if exists ici_select on fleet_insurance_claim_items;
create policy ici_select on fleet_insurance_claim_items for select using (fleet_can_see_claim(claim_id));
drop policy if exists ici_update on fleet_insurance_claim_items;
create policy ici_update on fleet_insurance_claim_items for update using (fleet_can_add_to_claim(claim_id)) with check (fleet_can_add_to_claim(claim_id));
drop policy if exists ici_admin on fleet_insurance_claim_items;
create policy ici_admin on fleet_insurance_claim_items for all using (fleet_claims_admin()) with check (fleet_claims_admin());
grant select, insert, update, delete on fleet_insurance_claim_items to authenticated;
grant usage, select on sequence fleet_insurance_claim_items_id_seq to authenticated;

create or replace function fleet_insurance_claim_item_stamp() returns trigger language plpgsql security definer set search_path = public as
$$ begin
  new.updated_at := now();
  if new.status is distinct from old.status then
    if new.status = 'needed' then new.done_on := null; new.done_by_name := null;
    else new.done_on := coalesce(new.done_on, current_date); new.done_by_name := coalesce(fleet_my_name(), new.done_by_name, ''); end if;
    update fleet_insurance_claims set updated_at = now() where id = new.claim_id;
  end if;
  return new;
end $$;
drop trigger if exists fleet_insurance_claim_item_stamp on fleet_insurance_claim_items;
create trigger fleet_insurance_claim_item_stamp before update on fleet_insurance_claim_items for each row execute function fleet_insurance_claim_item_stamp();

-- a file uploaded against a checklist line ticks the line off
create or replace function fleet_insurance_claim_file_item() returns trigger language plpgsql security definer set search_path = public as
$$ begin
  if new.item_id is not null then update fleet_insurance_claim_items set status = 'received', done_on = coalesce(done_on, current_date) where id = new.item_id and claim_id = new.claim_id and status <> 'received'; end if;
  return new;
end $$;
drop trigger if exists fleet_insurance_claim_file_item on fleet_insurance_claim_files;
create trigger fleet_insurance_claim_file_item after insert on fleet_insurance_claim_files for each row execute function fleet_insurance_claim_file_item();

-- The checklist for one claim, by incident type, ownership of the vehicle and whether it is a write-off. Adds what is missing, never removes.
-- Sources: ONE's claim forms and photo requirements, the broker's requests on the 2025-26 claims, the policy schedule (excess rules).
create or replace function fleet_claim_seed_items(p_claim bigint) returns void language plpgsql security definer set search_path = public as
$$ declare c fleet_insurance_claims; v_own text;
begin
  select * into c from fleet_insurance_claims where id = p_claim; if not found then return; end if;
  select ownership into v_own from fleet_vehicles where id = c.vehicle_id;
  insert into fleet_insurance_claim_items (claim_id, code, label, file_label, grp, kind, required, owed_by, hint, sort)
  select p_claim, t.code, t.label, t.file_label, t.grp, t.kind, t.required, t.owed_by, t.hint, t.sort
  from (values
    -- first 24 hours: the branch
    ('incident_report', 'Driver''s written incident report: what happened, where, when, who was in the vehicle', 'Incident report', 'report', 'document', true, 'Branch', 'Signed by the driver. The insurer compares it with the claim form, so times and places must agree.', 10, null::text[], null::text, false),
    ('police_report', 'Police case or accident report number, and a copy of the report or case slip', 'Police report', 'report', 'document', true, 'Branch', 'Report to the police within 24 hours. ONE also asks for the officer''s name and the date of the report.', 20, array['accident','hijacking','theft','break_in','third_party','stock_in_transit'], null, false),
    ('driver_licence', 'Copy of the driver''s licence, both sides', 'Driver licence', 'report', 'document', true, 'Branch', 'Must have been valid on the day of the incident.', 30, array['accident','hijacking','theft','third_party'], null, false),
    ('third_party', 'Other party: name, ID, phone, registration, insurer, and photos of their vehicle and licence disc', 'Third party details', 'report', 'document', true, 'Branch', 'Mark as not applicable if nobody else was involved. Never admit liability at the scene.', 40, array['accident','third_party'], null, false),
    ('tracker_report', 'Tracking report for the day (Cartrack / Tracker)', 'Tracking report', 'report', 'document', true, 'Branch', 'A working tracker brings the theft and hijack excess down to nil, so ask for the waiver.', 50, array['hijacking','theft'], null, false),
    ('glass_call', 'Phone the ONE incident centre (0861 000 286) before any glass work is done', null, 'report', 'action', true, 'Branch', 'No excess if the glass is repaired, or replaced through the incident centre. Otherwise 25%, minimum R350.', 60, array['windscreen'], null, false),
    ('loss_list', 'List of what was lost or damaged, with values (invoices, delivery notes, job number)', 'Loss list', 'report', 'document', true, 'Branch', 'Copper cable is not covered in transit. Phones, laptops and other IT equipment are not insured.', 70, array['stock_in_transit','equipment','break_in','other'], null, false),
    -- photos the insurer asks for before it appoints an assessor
    ('ph_front',  'Whole vehicle from the front',  'Photo front',  'photos', 'photo', true, 'Branch', null, 110, array['accident','hijacking','break_in','third_party'], null, false),
    ('ph_rear',   'Whole vehicle from the rear',   'Photo rear',   'photos', 'photo', true, 'Branch', null, 120, array['accident','hijacking','break_in','third_party'], null, false),
    ('ph_left',   'Whole vehicle, left side',      'Photo left',   'photos', 'photo', true, 'Branch', null, 130, array['accident','hijacking','break_in','third_party'], null, false),
    ('ph_right',  'Whole vehicle, right side',     'Photo right',  'photos', 'photo', true, 'Branch', null, 140, array['accident','hijacking','break_in','third_party'], null, false),
    ('ph_damage', 'Close-ups of every damaged area', 'Photo damage', 'photos', 'photo', true, 'Branch', null, 150, array['accident','hijacking','break_in','third_party','windscreen','equipment','other'], null, false),
    ('ph_odo',    'Odometer reading',              'Photo odometer', 'photos', 'photo', true, 'Branch', null, 160, array['accident','hijacking','break_in','third_party'], null, false),
    ('ph_disc',   'Licence disc',                  'Photo licence disc', 'photos', 'photo', true, 'Branch', 'An expired disc holds up a write-off settlement: renew it before it lapses.', 170, array['accident','hijacking','break_in','third_party','windscreen'], null, false),
    ('ph_badge',  'Make and model badges',         'Photo badges', 'photos', 'photo', true, 'Branch', null, 180, array['accident','hijacking','break_in','third_party'], null, false),
    ('ph_scene',  'The scene: road, position of the vehicles', 'Photo scene', 'photos', 'photo', false, 'Branch', null, 190, array['accident','third_party'], null, false),
    -- lodging and driving the claim: the claims owner
    ('claim_form', 'ONE claim form, complete and signed by Herman (only the authorised signatory may sign)', 'Claim form signed', 'documents', 'document', true, 'Claims owner', 'Fill in every block: police officer, third party registration and damage, driver licence details. A half-complete form cost three months on XPX415GP.', 210, array['accident','hijacking','theft','break_in','third_party','stock_in_transit','equipment','other'], null, false),
    ('quote', 'Repair quotation from a registered panel beater', 'Repair quote', 'documents', 'document', true, 'Branch', 'If the quote is below the excess (5%, minimum R3,000) the insurer pays nothing: report it for the record, repair at our cost.', 220, array['accident','hijacking','break_in','equipment'], null, false),
    ('registration_copy', 'Copy of the vehicle licence / registration certificate', 'Registration copy', 'documents', 'document', true, 'Claims owner', null, 230, array['accident','hijacking','theft','break_in','third_party'], null, false),
    ('lodged', 'Lodged with ASI Insure (claims@asi.co.za), within 30 days of the loss', null, 'documents', 'action', true, 'Claims owner', 'The broker''s rule is 30 days from the date of loss. Put the policy or claim number in the subject line.', 240, null, null, false),
    ('claim_number', 'Claim number received from the broker', null, 'documents', 'action', true, 'Claims owner', null, 250, null, null, false),
    ('lessor', 'Avis told about the damage (leased vehicle)', null, 'documents', 'action', true, 'Claims owner', 'Avis owns the vehicle: a write-off settlement is paid to Avis.', 260, array['accident','hijacking','theft','break_in','third_party'], 'avis', false),
    ('authorisation', 'Insurer''s repair authorisation or settlement offer', 'Insurer authorisation', 'documents', 'document', true, 'Broker', 'Do not start repairs before this is in writing.', 270, array['accident','hijacking','theft','break_in','third_party','stock_in_transit','equipment','other'], null, false),
    -- write-off pack
    ('wo_letter',  'Insurer''s write-off letter', 'Write-off letter', 'write_off', 'document', true, 'Broker', null, 310, null, null, true),
    ('wo_rc1',     'Original registration certificate (RC1 / NaTIS) sent to the insurer', 'Registration certificate', 'write_off', 'document', true, 'Claims owner', 'Keep a scan. For an Avis vehicle Avis holds the certificate: mark as not applicable.', 320, null, null, true),
    ('wo_nco',     'Change-of-ownership form (NCO) signed by Herman and sent to the broker', 'NCO form signed', 'write_off', 'document', true, 'Claims owner', 'Signed is not sent: on WPB038GP the signed form sat for six weeks while the broker waited for it.', 330, null, null, true),
    ('wo_proxy',   'Company proxy letter and ID copy of the proxy', 'Proxy letter and ID', 'write_off', 'document', true, 'Claims owner', null, 340, null, null, true),
    ('wo_keys',    'All keys and remotes handed over, the spare included', null, 'write_off', 'action', true, 'Branch', null, 350, null, null, true),
    ('wo_disc',    'Licence disc valid for at least 30 more days (renew first if not)', null, 'write_off', 'action', true, 'Claims owner', null, 360, null, null, true),
    ('wo_collect', 'Collection address and contact person given for the salvage', null, 'write_off', 'action', true, 'Branch', 'The wreck belongs to the insurer once the claim is paid.', 370, null, null, true),
    ('wo_aol',     'Agreement of loss signed and returned', 'Agreement of loss signed', 'write_off', 'document', true, 'Claims owner', null, 380, null, null, true),
    -- close-out
    ('paid',           'Insurer''s payment received in the bank (date and reference recorded on the claim)', 'Proof of payment', 'close_out', 'document', true, 'Claims owner', null, 410, null, null, false),
    ('repair_invoice', 'Final repair invoice on file and paid', 'Repair invoice', 'close_out', 'document', true, 'Branch', 'Mark as not applicable on a write-off.', 420, array['accident','hijacking','break_in','windscreen','equipment'], null, false),
    ('recovery',       'Our share recovered from the driver or the third party where they were at fault', 'Acknowledgement of debt', 'close_out', 'document', false, 'Claims owner', 'A signed acknowledgement of debt before the person leaves our service.', 430, array['accident','hijacking','theft','break_in','third_party'], null, false),
    ('co_card',        'Fuel card cancelled', null, 'close_out', 'action', true, 'Claims owner', null, 440, null, null, true),
    ('co_tracker',     'Tracking unit cancelled', null, 'close_out', 'action', true, 'Claims owner', null, 450, null, null, true),
    ('co_schedule',    'Vehicle removed from the insurance schedule', null, 'close_out', 'action', true, 'Claims owner', null, 460, null, null, true),
    ('co_master',      'Vehicle marked as disposed on the fleet master and the fixed asset register', null, 'close_out', 'action', true, 'Claims owner', null, 470, null, null, true)
  ) as t(code, label, file_label, grp, kind, required, owed_by, hint, sort, types, ownership, write_off_only)
  where (t.types is null or c.incident_type = any(t.types))
    and (t.ownership is null or t.ownership = v_own)
    and (not t.write_off_only or c.status = 'write_off')
  on conflict (claim_id, code) do nothing;
end $$;

create or replace function fleet_insurance_claim_seed() returns trigger language plpgsql security definer set search_path = public as
$$ begin perform fleet_claim_seed_items(new.id); return null; end $$;
drop trigger if exists fleet_insurance_claim_seed_ins on fleet_insurance_claims;
create trigger fleet_insurance_claim_seed_ins after insert on fleet_insurance_claims for each row execute function fleet_insurance_claim_seed();
drop trigger if exists fleet_insurance_claim_seed_upd on fleet_insurance_claims;
create trigger fleet_insurance_claim_seed_upd after update of status, incident_type, vehicle_id on fleet_insurance_claims for each row execute function fleet_insurance_claim_seed();

-- checklists for the claims already on record
select fleet_claim_seed_items(id) from fleet_insurance_claims;
