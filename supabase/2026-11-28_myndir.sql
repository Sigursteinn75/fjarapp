-- =====================================================================
-- Fjárapp – myndir af gripum.
-- Myndirnar sjálfar fara í lokaða geymslu (Storage bucket "myndir"),
-- taflan myndir heldur utan um hvaða mynd tilheyrir hvaða grip.
-- Aðeins notendur á notendalistanum sjá eða senda myndir.
-- Keyrist einu sinni í Supabase: SQL Editor → New query → líma → Run. Má keyra aftur.
-- =====================================================================

-- Geymsla: lokuð (public = false), mest 5 MB á mynd, aðeins myndasnið
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('myndir', 'myndir', false, 5242880, array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists myndir_lesa on storage.objects;
drop policy if exists myndir_senda on storage.objects;
drop policy if exists myndir_breyta on storage.objects;
drop policy if exists myndir_eyda on storage.objects;
create policy myndir_lesa   on storage.objects for select to authenticated using (bucket_id = 'myndir' and public.er_notandi());
create policy myndir_senda  on storage.objects for insert to authenticated with check (bucket_id = 'myndir' and public.er_notandi());
create policy myndir_breyta on storage.objects for update to authenticated using (bucket_id = 'myndir' and public.er_notandi()) with check (bucket_id = 'myndir' and public.er_notandi());
create policy myndir_eyda   on storage.objects for delete to authenticated using (bucket_id = 'myndir' and public.er_notandi());

-- Skrá yfir myndir
create table if not exists public.myndir (
  id         uuid primary key default gen_random_uuid(),
  num        text not null,                         -- Fjárvísnúmer gripsins, t.d. 20-320
  slod       text not null unique,                  -- slóð í geymslunni, t.d. 20-320/1764340000000-ab12cd.jpg
  tekin      timestamptz not null default now(),
  skrad_af   text default (auth.jwt() ->> 'email'),
  eytt       boolean not null default false
);
create index if not exists myndir_num on public.myndir (num) where not eytt;

alter table public.myndir enable row level security;
drop policy if exists notendur_allt on public.myndir;
create policy notendur_allt on public.myndir for all to authenticated using (public.er_notandi()) with check (public.er_notandi());
grant select, insert, update, delete on public.myndir to authenticated;
revoke all on public.myndir from anon;

-- Rauntímasamstilling: ný mynd í einum síma birtist í hinum
do $$ begin
  alter publication supabase_realtime add table public.myndir;
exception when duplicate_object then null;
end $$;

notify pgrst, 'reload schema';

-- Staðfesting: á að skila 2 línum (geymsla 1, tafla 1)
select 'geymsla' as hlutur, count(*) from storage.buckets where id = 'myndir' and not public
union all select 'tafla', count(*) from information_schema.tables where table_schema = 'public' and table_name = 'myndir';
