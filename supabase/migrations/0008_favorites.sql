-- Favorites: staff numbers (assistants, secretaries). Doctor-only. Their chats get their name and the assistant never drafts replies to them.
create table if not exists public.favorites (
  id bigint generated always as identity primary key,
  name text not null,
  phone text not null unique,
  sort int not null default 0,
  created_at timestamptz not null default now()
);
alter table public.favorites enable row level security;
create policy "fav: doctor" on public.favorites for all using (public.is_doctor()) with check (public.is_doctor());

create or replace function public.fav_conv() returns trigger language plpgsql security definer set search_path = public as $$
declare f record;
begin
  select name into f from favorites where phone = new.phone;
  if found then new.name := f.name; new.ai_on := false; end if;
  return new;
end $$;
drop trigger if exists fav_conv on public.conversations;
create trigger fav_conv before insert on public.conversations for each row execute function public.fav_conv();

create or replace function public.fav_sync() returns trigger language plpgsql security definer set search_path = public as $$
begin
  update conversations set name = new.name, ai_on = false where phone = new.phone;
  return new;
end $$;
drop trigger if exists fav_sync on public.favorites;
create trigger fav_sync after insert or update on public.favorites for each row execute function public.fav_sync();
-- the numbers themselves are added from the database, not kept in this public repo
