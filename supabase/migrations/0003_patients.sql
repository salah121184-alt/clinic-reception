-- Patient files (a short copy from Clinic Desk) so the assistant can show the doctor her file.
-- Doctor only. Clinic Desk stays the real record; this copy is refreshed from it.
create extension if not exists pg_trgm;

create table if not exists public.patients (
  id text primary key,                 -- Clinic Desk patient id
  name text not null default '',       -- English name in the file
  name_ar text not null default '',
  phones text[] not null default '{}', -- local form 01xxxxxxxxx
  summary jsonb not null default '{}', -- age, pregnancy, alarming history, last visit, next visit …
  updated_at timestamptz not null default now()
);
create index if not exists patients_phones on public.patients using gin (phones);
create index if not exists patients_name_trgm on public.patients using gin (name gin_trgm_ops);
create index if not exists patients_name_ar_trgm on public.patients using gin (name_ar gin_trgm_ops);
alter table public.patients enable row level security;
create policy "patients: doctor" on public.patients for all to authenticated using (public.is_doctor()) with check (public.is_doctor());

alter table public.conversations add column if not exists patient_id text references public.patients(id) on delete set null;
alter table public.conversations add column if not exists name_asked boolean not null default false;
alter table public.conversations add column if not exists candidates jsonb not null default '[]'::jsonb;

-- Search by phone or name (Arabic or English). security invoker: RLS still applies (doctor / service role only).
create or replace function public.find_patients(q text, n int default 5)
returns table(id text, name text, name_ar text, phones text[], score real)
language sql stable security invoker set search_path = public as $$
  with d as (select regexp_replace(q, '\D', '', 'g') as digits)
  select p.id, p.name, p.name_ar, p.phones,
         greatest(similarity(p.name, q), similarity(p.name_ar, q),
                  case when length((select digits from d)) >= 9 and exists (select 1 from unnest(p.phones) x where right(x, 9) = right((select digits from d), 9)) then 1 else 0 end)::real as score
  from public.patients p
  where (length((select digits from d)) >= 9 and exists (select 1 from unnest(p.phones) x where right(x, 9) = right((select digits from d), 9)))
     or p.name % q or p.name_ar % q
     or p.name ilike '%' || q || '%' or p.name_ar ilike '%' || q || '%'
  order by score desc
  limit n
$$;
