-- 055: Standard documents for insurance claims (the library on the Insurance claims page).
--
-- Blank claim forms, the change-of-ownership form, the proxy letter and the like, kept in one place so nobody has to hunt
-- through old mail for them. The files live in the private bucket 'claim-files' under library/<file>.
-- Everybody who is signed in can open a document, except one marked internal: those are for claims administrators only
-- (documents that carry an ID number, such as the certified ID copy of the company's proxy).
-- Only claims administrators add, change or remove documents.

create table if not exists fleet_claim_library (
  id               bigserial primary key,
  category         text not null default 'Other',
  title            text not null,
  note             text,
  path             text not null unique,          -- object path in the claim-files bucket, always library/<file>
  file_name        text not null,
  mime             text,
  size_bytes       bigint,
  internal         boolean not null default false, -- claims administrators only
  sort             int not null default 100,
  uploaded_by      uuid default auth.uid(),
  uploaded_by_name text not null default '',
  created_at       timestamptz not null default now(),
  check (path like 'library/%')
);

create or replace function fleet_claim_library_stamp() returns trigger language plpgsql security definer set search_path = public as
$$ begin
  new.uploaded_by_name := coalesce(nullif(new.uploaded_by_name, ''), fleet_my_name(), '');
  return new;
end $$;
drop trigger if exists fleet_claim_library_stamp on fleet_claim_library;
create trigger fleet_claim_library_stamp before insert on fleet_claim_library for each row execute function fleet_claim_library_stamp();

alter table fleet_claim_library enable row level security;
drop policy if exists cl_select on fleet_claim_library;
create policy cl_select on fleet_claim_library for select to authenticated using (not internal or fleet_claims_admin());
drop policy if exists cl_admin on fleet_claim_library;
create policy cl_admin on fleet_claim_library for all to authenticated using (fleet_claims_admin()) with check (fleet_claims_admin());
revoke all on fleet_claim_library from anon;
grant select, insert, update, delete on fleet_claim_library to authenticated;
grant usage, select on sequence fleet_claim_library_id_seq to authenticated;

-- storage: a library file that has no row (yet) counts as internal
create or replace function fleet_claim_library_internal(p_path text) returns boolean language sql stable security definer set search_path = public as
$$ select coalesce((select internal from fleet_claim_library where path = p_path), true) $$;
grant execute on function fleet_claim_library_internal(text) to authenticated;

drop policy if exists claim_library_read on storage.objects;
create policy claim_library_read on storage.objects for select to authenticated
  using (bucket_id = 'claim-files' and (storage.foldername(name))[1] = 'library' and (fleet_claims_admin() or not fleet_claim_library_internal(name)));
drop policy if exists claim_library_write on storage.objects;
create policy claim_library_write on storage.objects for insert to authenticated
  with check (bucket_id = 'claim-files' and (storage.foldername(name))[1] = 'library' and fleet_claims_admin());
-- removing a library file: claim_files_delete (028) already lets a claims administrator remove any object in the bucket
