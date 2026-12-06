-- Everything the secretary app needs to replace Clinic Desk's reception (agreed 2026-12-06).

-- 1. more booking fields (same meaning as in Clinic Desk)
alter table public.bookings
  add column if not exists patient_id text,          -- her Clinic Desk file, found by phone
  add column if not exists notes text,
  add column if not exists no_show boolean default false,
  add column if not exists remind_sent boolean default false,   -- 2-day reminder
  add column if not exists rebook_sent boolean default false,   -- "book again" after a no-show
  add column if not exists arrived_at timestamptz,
  add column if not exists seen_at timestamptz,
  add column if not exists case_kind text,           -- the doctor picks it after the visit
  add column if not exists deleted_at timestamptz,   -- bin: a deleted booking can be restored
  add column if not exists cd_id text;               -- id it had in Clinic Desk (moved on switch day)
create unique index if not exists bookings_cd_id on public.bookings (cd_id) where cd_id is not null;
create index if not exists bookings_patient on public.bookings (patient_id);
create index if not exists bookings_phone on public.bookings (phone);

-- arrival time with the turn
create or replace function public.mark_arrived(b_id bigint) returns integer language plpgsql set search_path to 'public' as $$
declare d date; t int;
begin
  select day into d from public.bookings where id = b_id for update;
  select coalesce(max(turn),0)+1 into t from public.bookings where day = d and deleted_at is null;
  update public.bookings set turn = t, status = 'ok', arrived_at = now(), no_show = false where id = b_id;
  return t;
end $$;

-- 2. link a booking to her file by phone (the secretary can't read files; this runs with the owner's rights)
create or replace function public.bookings_link() returns trigger language plpgsql security definer set search_path to 'public' as $$
declare d text; ids text[];
begin
  if new.patient_id is not null and new.patient_id <> '' then return new; end if;
  d := regexp_replace(coalesce(new.phone, ''), '\D', '', 'g');
  if d like '0020%' then d := substr(d, 5); elsif d like '20%' and length(d) = 12 then d := substr(d, 3); end if;
  if length(d) = 10 and d like '1%' then d := '0' || d; end if;
  if length(d) <> 11 then return new; end if;
  select array_agg(id) into ids from (select id from public.patients where phones @> array[d] limit 2) x;
  if array_length(ids, 1) = 1 then new.patient_id := ids[1]; end if;
  return new;
end $$;
drop trigger if exists bookings_link on public.bookings;
create trigger bookings_link before insert or update of phone on public.bookings for each row execute function public.bookings_link();

-- 3. the limited list for reminders: name, phone, next visit, the doctor's note as a sentence to her, pregnancy LMP.
--    Filled by the doctor's Clinic Desk. Nothing medical beyond that.
create table if not exists public.staff_dir (
  id text primary key,       -- Clinic Desk patient id
  name text, name_ar text, phone text,
  next_visit date,
  note_msg text,             -- Claude's sentence for her (never the raw note)
  lmp date,
  updated_at timestamptz default now()
);
create index if not exists staff_dir_next on public.staff_dir (next_visit);
alter table public.staff_dir enable row level security;
drop policy if exists "staff_dir: staff read" on public.staff_dir;
create policy "staff_dir: staff read" on public.staff_dir for select using (public.is_staff());

-- 4. reminder marks (same as Clinic Desk `reminded`: one row per file, for that next-visit date)
create table if not exists public.reminded (
  id text primary key,       -- patient id
  "for" date not null,
  at date,                   -- follow-up reminder sent
  missed_at date             -- "you missed it" message sent
);
alter table public.reminded enable row level security;
drop policy if exists "reminded: staff" on public.reminded;
create policy "reminded: staff" on public.reminded for all using (public.is_staff()) with check (public.is_staff());

-- 5. the daily limit: the secretary may change it
drop policy if exists "settings: staff capacity" on public.settings;
create policy "settings: staff capacity" on public.settings for update using (public.is_staff() and key = 'capacity') with check (public.is_staff() and key = 'capacity');

-- 6. where bookings live: 'clinic_desk' until the doctor moves the secretary, then 'reception'
insert into public.settings (key, value) values ('bookings_home', '"clinic_desk"'::jsonb) on conflict (key) do nothing;
