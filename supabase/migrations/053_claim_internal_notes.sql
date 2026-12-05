-- 053: Internal progress notes on insurance claims.
-- A progress note marked internal is not shown to outside logins (role 'external'): they follow their claim and what is
-- still needed from them, not our own handling notes. Everybody else who can see the claim still sees every note.
alter table fleet_insurance_claim_events add column if not exists internal boolean not null default false;
drop policy if exists external_no_internal on fleet_insurance_claim_events;
create policy external_no_internal on fleet_insurance_claim_events as restrictive for select using (not internal or not (select fleet_is_external()));

-- an outside login cannot write internal notes or change who wrote a note
create or replace function fleet_insurance_claim_event_stamp() returns trigger language plpgsql security definer set search_path = public as
$$ begin
  new.author_name := coalesce(nullif(new.author_name, ''), fleet_my_name(), '');
  if fleet_is_external() then new.internal := false; new.author_name := coalesce(fleet_my_name(), ''); end if;
  update fleet_insurance_claims set updated_at = now() where id = new.claim_id;
  return new;
end $$;

-- two checklist hints named specific claims; neutral wording, in the lines already created and in the template for new claims
update fleet_insurance_claim_items set hint = 'Fill in every block: police officer, third party registration and damage, driver licence details. An incomplete form is sent back and the claim waits.' where code = 'claim_form';
update fleet_insurance_claim_items set hint = 'Signed is not sent: confirm that the broker has received it.' where code = 'wo_nco';
do $$ declare src text; begin
  select pg_get_functiondef('fleet_claim_seed_items(bigint)'::regprocedure) into src;
  src := replace(src, 'A half-complete form cost three months on XPX415GP.', 'An incomplete form is sent back and the claim waits.');
  src := replace(src, 'Signed is not sent: on WPB038GP the signed form sat for six weeks while the broker waited for it.', 'Signed is not sent: confirm that the broker has received it.');
  execute src;
end $$;

-- The same for files: a document or photo marked internal is neither listed for nor downloadable by an outside login.
alter table fleet_insurance_claim_files add column if not exists internal boolean not null default false;
drop policy if exists external_no_internal on fleet_insurance_claim_files;
create policy external_no_internal on fleet_insurance_claim_files as restrictive for select using (not internal or not (select fleet_is_external()));
drop policy if exists icf_update on fleet_insurance_claim_files;
create policy icf_update on fleet_insurance_claim_files for update using (fleet_claims_admin()) with check (fleet_claims_admin());
grant update on fleet_insurance_claim_files to authenticated;

create or replace function fleet_claim_file_internal(p_path text) returns boolean language sql stable security definer set search_path = public as
$$ select coalesce((select internal from fleet_insurance_claim_files where path = p_path), false) $$;
grant execute on function fleet_claim_file_internal(text) to authenticated;
drop policy if exists claim_files_external on storage.objects;
create policy claim_files_external on storage.objects as restrictive for select using (bucket_id <> 'claim-files' or not (select fleet_is_external()) or not fleet_claim_file_internal(name));

-- a file an outside login uploads is never internal
create or replace function fleet_insurance_claim_file_stamp() returns trigger language plpgsql security definer set search_path = public as
$$ begin
  new.uploaded_by_name := coalesce(nullif(new.uploaded_by_name, ''), fleet_my_name(), '');
  if fleet_is_external() then new.internal := false; end if;
  update fleet_insurance_claims set updated_at = now() where id = new.claim_id;
  return new;
end $$;
