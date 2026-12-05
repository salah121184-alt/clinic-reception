-- Clinic reception + assistant — initial schema
-- Roles: secretary (bookings only), doctor (everything). The WhatsApp assistant runs as service_role.

create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  name text not null,
  role text not null check (role in ('secretary','doctor')),
  created_at timestamptz not null default now()
);
alter table public.profiles enable row level security;

create or replace function public.my_role() returns text
language sql stable security definer set search_path = public as $$
  select role from public.profiles where id = auth.uid()
$$;
create or replace function public.is_staff() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce(public.my_role() in ('secretary','doctor'), false)
$$;
create or replace function public.is_doctor() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce(public.my_role() = 'doctor', false)
$$;

create policy "profiles: read own or doctor" on public.profiles
  for select to authenticated using (id = auth.uid() or public.is_doctor());

-- Bookings (the secretary's list; the assistant books here too, booked_by = 'المساعد')
create table if not exists public.bookings (
  id bigint generated always as identity primary key,
  day date not null,
  name text not null,
  phone text not null default '',
  type text not null default 'متابعه',
  src text not null default 'مريضة قديمة',
  paid text not null default '',
  booked_by text not null default '',
  urgent boolean not null default false,
  turn int not null default 0,
  status text not null default 'wait' check (status in ('wait','ok','in','done')),
  conf_sent boolean not null default false,
  chk_sent boolean not null default false,
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists bookings_day on public.bookings(day);
create index if not exists bookings_phone on public.bookings(phone);
alter table public.bookings enable row level security;
create policy "bookings: staff all" on public.bookings
  for all to authenticated using (public.is_staff()) with check (public.is_staff());

create or replace function public.touch_updated() returns trigger language plpgsql as $$
begin new.updated_at = now(); return new; end $$;
create trigger bookings_touch before update on public.bookings
  for each row execute function public.touch_updated();

-- Arrival: next turn number for that day, atomically
create or replace function public.mark_arrived(b_id bigint) returns int
language plpgsql security invoker set search_path = public as $$
declare d date; t int;
begin
  select day into d from public.bookings where id = b_id for update;
  select coalesce(max(turn),0)+1 into t from public.bookings where day = d;
  update public.bookings set turn = t, status = 'ok' where id = b_id;
  return t;
end $$;

-- Clinic settings (days/hours, numbers)
create table if not exists public.settings (
  key text primary key,
  value jsonb not null,
  updated_at timestamptz not null default now()
);
alter table public.settings enable row level security;
create policy "settings: staff read" on public.settings for select to authenticated using (public.is_staff());
create policy "settings: doctor write" on public.settings for all to authenticated using (public.is_doctor()) with check (public.is_doctor());
insert into public.settings(key, value) values
  ('clinic_days', '{"0":{"arrive":"7:00","start":"7:30","pm":"مساءً"},"1":{"arrive":"7:00","start":"7:30","pm":"مساءً"},"3":{"arrive":"7:00","start":"7:30","pm":"مساءً"},"4":{"arrive":"1:30","start":"1:30","pm":"ظهراً"}}'),
  ('numbers', '{"assistant":"01108319899","clinic":"01550265700"}'),
  ('fees', '{"urgent":400}')
on conflict (key) do nothing;

-- ===== Assistant (doctor only) =====
create table if not exists public.conversations (
  id bigint generated always as identity primary key,
  phone text not null unique,
  name text not null default '',
  ai_on boolean not null default true,
  last_at timestamptz not null default now(),
  created_at timestamptz not null default now()
);
create table if not exists public.messages (
  id bigint generated always as identity primary key,
  conversation_id bigint not null references public.conversations(id) on delete cascade,
  dir text not null check (dir in ('in','out')),
  body text not null default '',
  media_url text,
  status text not null default 'sent' check (status in ('received','draft','sent','failed','discarded')),
  protocol text,
  flag text check (flag in ('green','yellow','red')),
  wa_id text,
  created_at timestamptz not null default now()
);
create index if not exists messages_conv on public.messages(conversation_id, created_at);
create table if not exists public.alerts (
  id bigint generated always as identity primary key,
  conversation_id bigint references public.conversations(id) on delete cascade,
  level text not null check (level in ('red','yellow')),
  reason text not null default '',
  done boolean not null default false,
  created_at timestamptz not null default now()
);
create table if not exists public.qa_bank (
  id text primary key,
  data jsonb not null,
  updated_at timestamptz not null default now()
);
alter table public.conversations enable row level security;
alter table public.messages enable row level security;
alter table public.alerts enable row level security;
alter table public.qa_bank enable row level security;
create policy "conv: doctor" on public.conversations for all to authenticated using (public.is_doctor()) with check (public.is_doctor());
create policy "msg: doctor" on public.messages for all to authenticated using (public.is_doctor()) with check (public.is_doctor());
create policy "alerts: doctor" on public.alerts for all to authenticated using (public.is_doctor()) with check (public.is_doctor());
create policy "qa: doctor" on public.qa_bank for all to authenticated using (public.is_doctor()) with check (public.is_doctor());

-- Live updates
alter publication supabase_realtime add table public.bookings;
alter publication supabase_realtime add table public.messages;
alter publication supabase_realtime add table public.alerts;
