-- Delivery reports from 180 (sent / delivered / read / failed), kept so a message WhatsApp refused shows as failed. Server-only.
create table if not exists public.wa_events (
  id bigint generated always as identity primary key,
  wa_id text,
  status text,
  payload jsonb,
  created_at timestamptz not null default now()
);
alter table public.wa_events enable row level security;
create index if not exists wa_events_wa_id on public.wa_events (wa_id);
