-- Bridge with Clinic Desk, where the real bookings live.
-- cd_bookings: a copy of Clinic Desk's upcoming bookings, refreshed by the doctor's Clinic Desk page.
-- booking_requests: what the assistant booked / moved / cancelled (after the doctor approved the reply);
--   Clinic Desk picks the pending ones up, applies them, and marks them done.
create table if not exists public.cd_bookings (
  id text primary key,            -- Clinic Desk booking id
  day date not null,
  name text,
  phone text,                     -- 01xxxxxxxxx
  patient_id text,
  visit_type text,
  signed_by text,
  arrived boolean default false,
  seen boolean default false,
  synced_at timestamptz default now()
);
create index if not exists cd_bookings_day on public.cd_bookings (day);
create index if not exists cd_bookings_phone on public.cd_bookings (phone);
create index if not exists cd_bookings_patient on public.cd_bookings (patient_id);
alter table public.cd_bookings enable row level security;
drop policy if exists "cd_bookings: doctor" on public.cd_bookings;
create policy "cd_bookings: doctor" on public.cd_bookings for select using (public.is_doctor());

create table if not exists public.booking_requests (
  id bigserial primary key,
  kind text not null check (kind in ('book', 'move', 'cancel')),
  conversation_id bigint references public.conversations(id) on delete set null,
  phone text,                     -- 01xxxxxxxxx
  name text,
  patient_id text,
  booking_id text,                -- Clinic Desk booking to move / cancel
  day date,                       -- new day (book / move)
  urgent boolean default false,
  status text not null default 'pending' check (status in ('pending', 'done', 'failed')),
  note text,                      -- why it failed
  cd_booking_id text,             -- the booking Clinic Desk made
  created_at timestamptz default now(),
  done_at timestamptz
);
create index if not exists booking_requests_pending on public.booking_requests (status) where status = 'pending';
alter table public.booking_requests enable row level security;
drop policy if exists "booking_requests: doctor" on public.booking_requests;
create policy "booking_requests: doctor" on public.booking_requests for select using (public.is_doctor());
