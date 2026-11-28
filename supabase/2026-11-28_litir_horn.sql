-- =====================================================================
-- Fjárapp – vallistar fyrir lit og hornalag + merking handbreyttra reita.
-- Keyrist einu sinni í Supabase: SQL Editor → New query → líma → Run.
-- Má keyra aftur (if not exists / on conflict do nothing).
-- Listana má lengja eða laga beint í Table Editor (töflur litir og hornalag).
-- =====================================================================

-- Litir (litakóðar Fjárvís: tugurinn er grunnlitur, einingin afbrigði)
create table if not exists public.litir (
  heiti   text primary key,        -- t.d. "Svart ekki nánar tilgreint"
  kodi    int unique,              -- t.d. 30 (tómt ef kóði er óþekktur)
  rodun   int,                     -- röð í vallista
  virkur  boolean not null default true
);

-- Hornalag
create table if not exists public.hornalag (
  heiti   text primary key,        -- t.d. "Hyrnd"
  kodi    int unique,              -- t.d. 4
  rodun   int,
  virkur  boolean not null default true
);

-- Allir litir og hornalög sem koma fyrir í gripum búsins (úr Fjárvís)
insert into public.litir (kodi, heiti, rodun) values
  (10, 'Hvítt, ekki nánar tilgreint', 10),
  (11, 'Alhvítt', 11),
  (12, 'Gult á haus og fótum, hvítt á belg (vel hvítar kindur)', 12),
  (13, 'Gulflekkótt á belg, þar með talið gult á hálsi', 13),
  (14, 'Mikið gulflekkótt á belg', 14),
  (16, 'Grá- eða blákolótt', 16),
  (17, 'Mókolótt', 17),
  (20, 'Grátt ekki nánar tilgreint', 20),
  (21, 'Ljósgrátt', 21),
  (22, 'Hélugrátt', 22),
  (23, 'Dökkgrátt', 23),
  (27, 'Grábotnótt', 27),
  (28, 'Grágolsótt', 28),
  (29, 'Tvílitt með gráu', 29),
  (30, 'Svart ekki nánar tilgreint', 30),
  (34, 'Hrafnsvart', 34),
  (37, 'Svartbotnótt', 37),
  (38, 'Svartgolsótt', 38),
  (39, 'Tvílitt með svörtu', 39),
  (40, 'Mórautt ekki nánar tilgreint', 40),
  (41, 'Ljóshélumórautt', 41),
  (44, 'Dökkhélumórautt', 44),
  (47, 'Móbotnótt', 47),
  (48, 'Mógolsótt', 48),
  (50, 'Grámórautt', 50),
  -- Koma fyrir án kóða í eldri gögnum – kóða má bæta við síðar
  (null, 'Dökkmórautt', 43),
  (null, 'Tvílitt með mórauðu', 49),
  (null, 'Tvílitt með grámórauðu', 59)
on conflict (heiti) do nothing;

insert into public.hornalag (kodi, heiti, rodun) values
  (1, 'Kollótt', 1),
  (2, 'Smáhnýflótt', 2),
  (3, 'Sívalhyrnd', 3),
  (4, 'Hyrnd', 4)
on conflict (heiti) do nothing;

-- Reitir sem breytt er í appinu (t.d. {litur,horn}) – uppfærsla úr Fjárvís skrifar ekki yfir þá
alter table public.gripir add column if not exists handbreytt text[] not null default '{}';

-- Aðgangur: sömu reglur og aðrar töflur appsins
do $$
declare t text;
begin
  foreach t in array array['litir','hornalag'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('drop policy if exists notendur_allt on public.%I', t);
    execute format('create policy notendur_allt on public.%I for all to authenticated using (public.er_notandi()) with check (public.er_notandi())', t);
    execute format('grant select, insert, update, delete on public.%I to authenticated', t);
    execute format('revoke all on public.%I from anon', t);
  end loop;
end $$;

notify pgrst, 'reload schema';

-- Staðfesting: á að skila 3 línum (litir 28, hornalag 4, handbreytt 1)
select 'litir' as hlutur, count(*) from public.litir
union all select 'hornalag', count(*) from public.hornalag
union all select 'handbreytt', count(*) from information_schema.columns where table_schema = 'public' and table_name = 'gripir' and column_name = 'handbreytt';
