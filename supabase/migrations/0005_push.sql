-- The doctor's devices for web push (his iPhone web app). Only the doctor reads/writes; edge functions use the service role.
create table if not exists public.push_subs (
  id bigserial primary key,
  endpoint text unique not null,
  sub jsonb not null,
  ua text,
  created_at timestamptz default now()
);
alter table public.push_subs enable row level security;
create policy "push_subs: doctor" on public.push_subs for all to authenticated using (public.is_doctor()) with check (public.is_doctor());
