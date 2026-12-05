-- WhatsApp assistant (180 WhatsApp → Claude) — additions

-- one row per WhatsApp message id, so a re-sent webhook is ignored
create unique index if not exists messages_wa_id on public.messages(wa_id) where wa_id is not null;

-- what the assistant proposed alongside a draft (booking, alert reason, model info)
alter table public.messages add column if not exists meta jsonb not null default '{}'::jsonb;

alter table public.conversations add column if not exists unread int not null default 0;
alter table public.conversations add column if not exists last_body text not null default '';

-- Assistant switches. mode: 'draft' = never sends alone (the doctor approves every reply).
insert into public.settings(key, value) values
  ('assistant', '{"on": true, "mode": "draft"}'),
  ('wa180', '{"base": "https://wa.180card.com/api/5bad69b1-4397-49d3-900f-dd021cec7ca8"}'),
  ('capacity', '{"per_day": 30}')
on conflict (key) do nothing;

-- the doctor sees the conversations list live too
alter publication supabase_realtime add table public.conversations;
