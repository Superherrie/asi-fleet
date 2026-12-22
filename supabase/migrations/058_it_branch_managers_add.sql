-- 058: Branch managers may add IT devices for their own branches (Herman, 22 Dec 2026: "Yes they should add").
--   Until now only an IT equipment administrator could add a device for somebody else; everyone else could add only to themselves.
--   A branch manager may now also add a device to a person in the branches they manage, or to the stock of those branches
--   (fleet_it_can_manage, widened in 057). Moving and scrapping stay with the administrators.
create or replace function fleet_it_add(p_holder bigint, p_category text, p_description text, p_serial text, p_condition text, p_issued date, p_note text)
returns bigint language plpgsql security definer set search_path = public as
$$
declare h fleet_staff; a bigint;
begin
  select * into h from fleet_staff where id = p_holder;
  if h.id is null then raise exception 'Holder not found'; end if;
  if not fleet_it_can_manage(p_holder) then raise exception 'You may add equipment only to yourself, or to the people and the stock of the branches you manage'; end if;
  if coalesce(trim(p_description), '') = '' then raise exception 'Describe the device (make and model)'; end if;
  insert into fleet_it_assets (category, description, serial_no, condition, issued_on, holder_id, status, note, created_by, created_by_name)
  values (coalesce(nullif(p_category, ''), 'Other'), trim(p_description), nullif(trim(coalesce(p_serial, '')), ''), nullif(p_condition, ''), p_issued,
          p_holder, case when h.kind = 'stock' then 'in_stock' else 'allocated' end, nullif(p_note, ''), auth.uid(), fleet_my_name())
  returning id into a;
  insert into fleet_it_moves (asset_id, action, to_holder, note, by_user, by_name) values (a, 'added', p_holder, nullif(p_note, ''), auth.uid(), fleet_my_name());
  return a;
end $$;
