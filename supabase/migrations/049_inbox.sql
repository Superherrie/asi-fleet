-- 049: Inbox. Mail that people send to the app's own mailbox (fleet_settings.notify_from, fleet@asiconnect.co.za) is copied into
-- the app by the fleet-inbox edge function, so replies to reminders and approval mails are seen. Fleet administrators only.
-- Attachments live in the private storage bucket 'fleet-inbox' under <message id>/<file>.
create table if not exists fleet_inbox_messages (
  id                  bigserial primary key,
  graph_id            text not null unique,          -- Microsoft 365 message id (immutable id)
  internet_message_id text,
  conversation_id     text,
  received_at         timestamptz not null,
  from_name           text not null default '',
  from_email          text not null default '',
  to_emails           text not null default '',
  cc_emails           text not null default '',
  subject             text not null default '',
  preview             text not null default '',
  body                text not null default '',      -- plain text
  has_attachments     boolean not null default false,
  kind                text not null default 'mail' check (kind in ('mail','auto_reply','bounce')),
  employee_id         bigint references fleet_employees(id) on delete set null,   -- sender, matched on e-mail address
  vehicle_id          bigint references fleet_vehicles(id) on delete set null,    -- registration found in the subject or text
  status              text not null default 'new' check (status in ('new','done')),
  note                text not null default '',
  handled_by          uuid,
  handled_by_name     text not null default '',
  handled_at          timestamptz,
  created_at          timestamptz not null default now()
);
create index if not exists fleet_inbox_messages_received on fleet_inbox_messages(received_at desc);
create index if not exists fleet_inbox_messages_status on fleet_inbox_messages(status, kind);

create table if not exists fleet_inbox_attachments (
  id          bigserial primary key,
  message_id  bigint not null references fleet_inbox_messages(id) on delete cascade,
  file_name   text not null,
  mime        text,
  size_bytes  bigint,
  path        text unique,                           -- object path in the fleet-inbox bucket; null = not copied (too large)
  created_at  timestamptz not null default now()
);
create index if not exists fleet_inbox_attachments_message on fleet_inbox_attachments(message_id);

alter table fleet_inbox_messages enable row level security;
alter table fleet_inbox_attachments enable row level security;
-- rows are written by the edge function (service role); administrators read them and mark them done
drop policy if exists inbox_select on fleet_inbox_messages;
create policy inbox_select on fleet_inbox_messages for select using (fleet_is_admin());
drop policy if exists inbox_update on fleet_inbox_messages;
create policy inbox_update on fleet_inbox_messages for update using (fleet_is_admin()) with check (fleet_is_admin());
drop policy if exists inbox_att_select on fleet_inbox_attachments;
create policy inbox_att_select on fleet_inbox_attachments for select using (fleet_is_admin());
grant select, update on fleet_inbox_messages to authenticated;
grant select on fleet_inbox_attachments to authenticated;

insert into storage.buckets (id, name, public) values ('fleet-inbox', 'fleet-inbox', false) on conflict (id) do nothing;
drop policy if exists fleet_inbox_read on storage.objects;
create policy fleet_inbox_read on storage.objects for select using (bucket_id = 'fleet-inbox' and fleet_is_admin());
