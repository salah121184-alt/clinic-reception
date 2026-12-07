-- 2026-12-07: Clinic Desk's Assistant tab sends through public.outbox; WhatsApp notifications bookkeeping.
alter table public.conversations add column if not exists notified_at timestamptz, add column if not exists notify_result text;

create table if not exists public.outbox (
  id bigserial primary key,
  conversation_id bigint not null references public.conversations(id),
  message_id bigint references public.messages(id),
  body text not null,
  status text not null default 'queued' check (status in ('queued','sent','failed')),
  result text,
  meta jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  sent_at timestamptz
);
alter table public.outbox enable row level security;

create or replace function public.outbox_send() returns trigger language plpgsql security definer set search_path = public as $$
begin
  perform net.http_post(
    url := 'https://xylwkbfkgjzxqejgddzq.supabase.co/functions/v1/wa-send?k=' || (select value from public.app_secrets where name = 'webhook_key'),
    headers := '{"content-type":"application/json"}'::jsonb,
    body := jsonb_build_object('outbox_id', new.id));
  return new;
end $$;
drop trigger if exists outbox_send on public.outbox;
create trigger outbox_send after insert on public.outbox for each row execute function public.outbox_send();
revoke all on function public.outbox_send() from public, anon, authenticated;
