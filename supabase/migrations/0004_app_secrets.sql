-- Server-only values (read by edge functions with the service role). RLS on and no policies = no client access.
create table if not exists public.app_secrets (name text primary key, value text not null);
alter table public.app_secrets enable row level security;
insert into public.app_secrets (name, value)
  values ('webhook_key', replace(gen_random_uuid()::text, '-', ''))
  on conflict (name) do nothing;
