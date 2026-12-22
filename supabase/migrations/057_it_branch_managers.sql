-- 057: Branch managers see the IT equipment of their own branches (Herman, 22 Dec 2026).
--   A branch manager (holds the branch in the Budget app, see fleet_my_branches in 017) may now
--     - see every device held by the people and the stock of their branches, with its history;
--     - edit a device's details and photos;
--     - propose a move, to a person in their own branches or to any branch's stock. An IT equipment administrator
--       approves it (and may send the device somewhere else) or rejects it, in the same queue as the return requests.
--   They may not move, scrap or restore a device themselves, and they may not add devices for other people.
--   A proposal is a row in fleet_it_returns with kind = 'move'; one request (return or move) can be waiting per device.

-- holders (people and branch stock) in the branches this login manages; empty for a login without a branch
create or replace function fleet_it_branch_holders() returns setof bigint language sql stable security definer set search_path = public as
$$ select s.id from fleet_staff s where s.branch_id in (select * from fleet_my_branches()) $$;
revoke all on function fleet_it_branch_holders() from public, anon;
grant execute on function fleet_it_branch_holders() to authenticated;

-- edit details and photos (fleet_it_update, fleet_it_set_photo, fleet_it_set_photo2): administrators, the holder, and now the branch's managers
create or replace function fleet_it_can_manage(p_holder bigint) returns boolean language sql stable security definer set search_path = public as
$$ select fleet_it_admin() or p_holder = fleet_my_staff() or p_holder in (select * from fleet_it_branch_holders()) $$;

-- ---------------------------------------------------------------- requests: returns and proposed moves
alter table fleet_it_returns add column if not exists kind text not null default 'return' check (kind in ('return', 'move'));
alter table fleet_it_returns add column if not exists proposed_to bigint references fleet_staff(id);   -- where the branch manager wants the device to go
alter table fleet_it_returns add column if not exists requested_by_user uuid;                          -- the login that asked (a manager need not be on the staff list)

alter table fleet_it_moves drop constraint if exists fleet_it_moves_action_check;
alter table fleet_it_moves add constraint fleet_it_moves_action_check check (action in ('added','moved','scrapped','restored','edited','return_requested','return_cancelled','return_rejected','move_proposed','move_cancelled','move_rejected'));

-- ---------------------------------------------------------------- read access
drop policy if exists ita_select on fleet_it_assets;
create policy ita_select on fleet_it_assets for select using (fleet_it_admin() or holder_id = fleet_my_staff() or holder_id in (select * from fleet_it_branch_holders()));
drop policy if exists staff_select on fleet_staff;
create policy staff_select on fleet_staff for select using (fleet_it_admin() or id = fleet_my_staff() or kind = 'stock' or branch_id in (select * from fleet_my_branches()));
-- history and requests follow the device: whoever may see the device sees them (the row-level security of fleet_it_assets applies inside the sub-select)
drop policy if exists itm_select on fleet_it_moves;
create policy itm_select on fleet_it_moves for select using (fleet_it_admin() or asset_id in (select a.id from fleet_it_assets a));
drop policy if exists itr_select on fleet_it_returns;
create policy itr_select on fleet_it_returns for select using (fleet_it_admin() or requested_by = fleet_my_staff() or requested_by_user = auth.uid() or asset_id in (select a.id from fleet_it_assets a));

-- ---------------------------------------------------------------- a branch manager proposes a move
create or replace function fleet_it_propose_move(p_asset bigint, p_to bigint, p_note text)
returns bigint language plpgsql security definer set search_path = public as
$$
declare a fleet_it_assets; t fleet_staff; r bigint;
begin
  select * into a from fleet_it_assets where id = p_asset; if a.id is null then raise exception 'Asset not found'; end if;
  if not (a.holder_id in (select * from fleet_it_branch_holders())) then raise exception 'You may propose a move only for devices in the branches you manage'; end if;
  if a.status = 'scrapped' then raise exception 'This device is scrapped'; end if;
  select * into t from fleet_staff where id = p_to; if t.id is null then raise exception 'Choose the person or the branch stock the device should go to'; end if;
  if t.id = a.holder_id then raise exception 'The device is already with this holder'; end if;
  if not (t.kind = 'stock' or (t.status = 'active' and t.branch_id in (select * from fleet_my_branches()))) then
    raise exception 'Propose a move to a person in your own branches or to a branch''s stock. For a person in another branch, choose that branch''s stock and name the person in the note';
  end if;
  if exists (select 1 from fleet_it_returns where asset_id = p_asset and status = 'pending') then raise exception 'A return or a move is already waiting for approval on this device'; end if;
  insert into fleet_it_returns (asset_id, kind, proposed_to, requested_by, requested_by_user, requested_by_name, note)
  values (p_asset, 'move', p_to, fleet_my_staff(), auth.uid(), fleet_my_name(), nullif(trim(coalesce(p_note, '')), '')) returning id into r;
  insert into fleet_it_moves (asset_id, action, from_holder, to_holder, note, by_user, by_name) values (p_asset, 'move_proposed', a.holder_id, p_to, nullif(trim(coalesce(p_note, '')), ''), auth.uid(), fleet_my_name());
  return r;
end $$;
revoke all on function fleet_it_propose_move(bigint, bigint, text) from public, anon;
grant execute on function fleet_it_propose_move(bigint, bigint, text) to authenticated;

-- the holder asks to hand a device back (unchanged, except that it records the login and knows about proposed moves)
create or replace function fleet_it_request_return(p_asset bigint, p_note text)
returns bigint language plpgsql security definer set search_path = public as
$$
declare a fleet_it_assets; r bigint; mine bigint := fleet_my_staff();
begin
  select * into a from fleet_it_assets where id = p_asset; if a.id is null then raise exception 'Asset not found'; end if;
  if mine is null or a.holder_id <> mine then raise exception 'You can only return a device that is recorded against your name'; end if;
  if a.status <> 'allocated' then raise exception 'This device is not allocated to you'; end if;
  if exists (select 1 from fleet_it_returns where asset_id = p_asset and status = 'pending') then raise exception 'A return or a move is already waiting for approval on this device'; end if;
  insert into fleet_it_returns (asset_id, requested_by, requested_by_user, requested_by_name, note) values (p_asset, mine, auth.uid(), fleet_my_name(), nullif(p_note, '')) returning id into r;
  insert into fleet_it_moves (asset_id, action, from_holder, note, by_user, by_name) values (p_asset, 'return_requested', a.holder_id, nullif(p_note, ''), auth.uid(), fleet_my_name());
  return r;
end $$;

-- whoever asked (or an administrator) withdraws a request that is still waiting
create or replace function fleet_it_cancel_return(p_return bigint)
returns void language plpgsql security definer set search_path = public as
$$
declare r fleet_it_returns;
begin
  select * into r from fleet_it_returns where id = p_return; if r.id is null then raise exception 'Request not found'; end if;
  if r.status <> 'pending' then raise exception 'This request has already been processed'; end if;
  if not (fleet_it_admin() or r.requested_by = fleet_my_staff() or r.requested_by_user = auth.uid()) then raise exception 'Not your request'; end if;
  update fleet_it_returns set status = 'cancelled', decided_by = fleet_my_name(), decided_at = now() where id = p_return;
  insert into fleet_it_moves (asset_id, action, note, by_user, by_name) values (r.asset_id, case when r.kind = 'move' then 'move_cancelled' else 'return_cancelled' end, null, auth.uid(), fleet_my_name());
end $$;

-- an administrator approves or rejects. On approval the device goes to p_to when given; otherwise to the proposed holder (move)
-- or to the stock of the holder's branch (return).
create or replace function fleet_it_decide_return(p_return bigint, p_approve boolean, p_note text, p_to bigint)
returns void language plpgsql security definer set search_path = public as
$$
declare r fleet_it_returns; a fleet_it_assets; h fleet_staff; t bigint; what text;
begin
  if not fleet_it_admin() then raise exception 'Only an IT equipment administrator may process returns and moves'; end if;
  select * into r from fleet_it_returns where id = p_return; if r.id is null then raise exception 'Request not found'; end if;
  if r.status <> 'pending' then raise exception 'This request has already been processed'; end if;
  select * into a from fleet_it_assets where id = r.asset_id; select * into h from fleet_staff where id = a.holder_id;
  if not p_approve then
    update fleet_it_returns set status = 'rejected', decided_by = fleet_my_name(), decided_at = now(), decision_note = nullif(p_note, '') where id = p_return;
    insert into fleet_it_moves (asset_id, action, from_holder, note, by_user, by_name) values (a.id, case when r.kind = 'move' then 'move_rejected' else 'return_rejected' end, a.holder_id, nullif(p_note, ''), auth.uid(), fleet_my_name());
    return;
  end if;
  t := coalesce(p_to, case when r.kind = 'move' then r.proposed_to end, (select id from fleet_staff where kind = 'stock' and branch_id = h.branch_id), (select id from fleet_staff where kind = 'stock' and branch_code = '000'));
  if t is null then raise exception 'No stock holder found for this branch; choose where the device goes'; end if;
  if r.kind = 'move' and t = a.holder_id then raise exception 'The device is already with this holder; choose where it goes or reject the proposal'; end if;
  what := case when r.kind = 'move' then 'Move approved' else 'Return approved' end;
  update fleet_it_assets set holder_id = t, status = case when (select kind from fleet_staff where id = t) = 'stock' then 'in_stock' else 'allocated' end, updated_at = now() where id = a.id;
  update fleet_it_returns set status = 'approved', to_holder = t, decided_by = fleet_my_name(), decided_at = now(), decision_note = nullif(p_note, '') where id = p_return;
  insert into fleet_it_moves (asset_id, action, from_holder, to_holder, note, by_user, by_name)
  values (a.id, 'moved', a.holder_id, t, what || case when r.kind = 'move' and r.requested_by_name is not null then ' (proposed by ' || r.requested_by_name || ')' else '' end || case when nullif(p_note, '') is null then '' else ': ' || p_note end, auth.uid(), fleet_my_name());
end $$;
