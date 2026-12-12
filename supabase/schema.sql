-- =====================================================================
-- Fjárapp – gagnagrunnur í Supabase (PostgreSQL)
-- Keyrist einu sinni í Supabase: SQL Editor → New query → líma → Run.
-- Hönnun: hver skráning er sjálfstæð færsla sem er aðeins bætt við
-- (aldrei skrifað yfir), svo tveir símar geta skráð samtímis án árekstra.
-- Eyðing = merkt sem eytt (deleted = true), svo ekkert glatast óvart.
-- =====================================================================

create extension if not exists pgcrypto;

-- ---------- Aðgangur: aðeins netföng á þessum lista komast inn ----------
create table if not exists public.notendur (
  email      text primary key,
  nafn       text,
  created_at timestamptz not null default now()
);

create or replace function public.er_notandi()
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.notendur n where lower(n.email) = lower(auth.jwt() ->> 'email'));
$$;

-- ---------- Gripir (hlaðið inn úr Fjárvís, Gripaleit) ----------
create table if not exists public.gripir (
  num        text primary key,          -- Fjárvísnúmer, t.d. 22-391
  eid        text unique,               -- örmerki, t.d. "937 000004677724"
  nafn       text,
  faedingarar text,
  kyn        text,
  fadir      text,
  modir      text,
  litur      text,
  horn       text,
  stada      text,                      -- Lifandi / Dautt / Annað bú (forfaðir af öðru búi)
  arfgerd    text,                      -- riðuarfgerð, t.d. R-, ?H, --, V- (V136)
  athugasemd text,
  heimild    text,                      -- t.d. gripaleit-27_11_2026_LOK.xlsx
  uppfaert   timestamptz not null default now()
);
-- Bætt við 2026-11-28 (sjá 2026-11-28_gripir_bu.sql)
alter table public.gripir
  add column if not exists bu         text,
  add column if not exists fjarvis_id bigint,
  add column if not exists afdrif     text,
  add column if not exists danardagur date;
-- Bætt við 2026-12-12: viðvörun Fjárvís um arfgerðargreiningu/ætterni (FLAG_VILLA), aðeins lesin í appinu
alter table public.gripir
  add column if not exists flag_villa text;

-- ---------- Atburðir: þyngd, holdastig, lyfjagjöf, athugasemd ----------
create table if not exists public.atburdir (
  id         uuid primary key default gen_random_uuid(),
  client_id  text unique,               -- kemur í veg fyrir tvískráningu ef sending er endurtekin
  num        text not null,
  eid        text,
  tegund     text not null,             -- weight | score | med | note | fetus | cull (ástæða förgunar)
  gildi      text not null,
  skrad_tima timestamptz not null default now(),
  skrad_af   text default (auth.jwt() ->> 'email'),
  eytt       boolean not null default false
);
create index if not exists atburdir_num on public.atburdir (num);

-- ---------- Viðvaranir á gripum ----------
create table if not exists public.vidvaranir (
  id         uuid primary key default gen_random_uuid(),
  num        text not null,
  texti      text not null,
  skrad_tima timestamptz not null default now(),
  skrad_af   text default (auth.jwt() ->> 'email'),
  eytt       boolean not null default false
);
create index if not exists vidvaranir_num on public.vidvaranir (num) where not eytt;

-- ---------- Burður og lömb ----------
create table if not exists public.burdur (
  id          uuid primary key default gen_random_uuid(),
  client_id   text unique,
  modir       text not null,            -- Fjárvísnúmer ærinnar
  fadir       text,
  faedingardagur date not null,
  athugasemd  text,
  skrad_tima  timestamptz not null default now(),
  skrad_af    text default (auth.jwt() ->> 'email'),
  eytt        boolean not null default false
);
create table if not exists public.lomb (
  id          uuid primary key default gen_random_uuid(),
  burdur_id   uuid not null references public.burdur(id) on delete cascade,
  nr          int  not null,            -- lamb 1, 2, 3 ...
  kyn         text not null check (kyn in ('H','G')),
  lambanumer  text,
  eid         text unique,
  athugasemd  text
);

-- ---------- Fang (fengitími) ----------
create table if not exists public.fang (
  id          uuid primary key default gen_random_uuid(),
  client_id   text unique,
  aer         text not null,            -- Fjárvísnúmer ærinnar
  hrutur      text,                     -- Fjárvísnúmer hrútsins eða sæðingarhrútur
  dagsetning  date not null,
  adferd      text,                     -- natturulegt | saeding | hopur
  athugasemd  text,
  skrad_tima  timestamptz not null default now(),
  skrad_af    text default (auth.jwt() ->> 'email'),
  eytt        boolean not null default false
);
create index if not exists fang_aer on public.fang (aer) where not eytt;

-- ---------- Talning (sameiginleg á milli síma) ----------
create table if not exists public.talningar (
  id          uuid primary key default gen_random_uuid(),
  heiti       text not null,
  hafin       timestamptz not null default now(),
  skrad_af    text default (auth.jwt() ->> 'email'),
  lokid       boolean not null default false
);
create table if not exists public.talning_skannar (
  talning_id  uuid not null references public.talningar(id) on delete cascade,
  num         text not null,
  skannad     timestamptz not null default now(),
  skrad_af    text default (auth.jwt() ->> 'email'),
  primary key (talning_id, num)
);

-- ---------- Sæðingarhrútar (úr hrútaskrá sæðingastöðvanna) ----------
create table if not exists public.saedingarhrutar (
  num        text primary key,          -- t.d. 26-841
  nafn       text not null,
  hornalag   text,                      -- Hyrndur / Kollóttur / Feldhrútur / Forystuhrútur
  stod       text,                      -- Suðurland / Vesturland
  arfgerd    text,                      -- riðuarfgerð í kóða appsins, t.d. RR, R-, TH
  prp        text,                      -- PrP-arfgerð eins og í hrútaskrá, t.d. ARR//AHQ
  nyr        boolean not null default false,
  hrutaskra  text,                      -- t.d. 2026-2027
  virkur     boolean not null default true,  -- false þegar hrútur er ekki lengur á stöð
  uppfaert   timestamptz not null default now()
);

-- ---------- Aðgangsheimildir fyrir appið (Data API) ----------
-- Innskráðir notendur fá heimild á töflurnar; reglurnar hér fyrir neðan ráða svo hverjir sjá hvað.
grant usage on schema public to anon, authenticated;
grant select, insert, update, delete on all tables in schema public to authenticated;
revoke all on all tables in schema public from anon;
grant execute on function public.er_notandi() to authenticated;

-- ---------- Öryggisreglur (Row Level Security) ----------
-- Allir á notendalistanum hafa full réttindi; enginn annar sér neitt.
do $$
declare t text;
begin
  foreach t in array array['gripir','atburdir','vidvaranir','burdur','lomb','fang','talningar','talning_skannar','saedingarhrutar'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('drop policy if exists notendur_allt on public.%I', t);
    execute format('create policy notendur_allt on public.%I for all to authenticated using (public.er_notandi()) with check (public.er_notandi())', t);
  end loop;
end $$;

alter table public.notendur enable row level security;
drop policy if exists notendur_lesa on public.notendur;
create policy notendur_lesa on public.notendur for select to authenticated using (public.er_notandi());

-- ---------- Rauntímasamstilling ----------
do $$
declare t text;
begin
  foreach t in array array['atburdir','vidvaranir','burdur','lomb','fang','talning_skannar','gripir','saedingarhrutar'] loop
    begin
      execute format('alter publication supabase_realtime add table public.%I', t);
    exception when duplicate_object then null;
    end;
  end loop;
end $$;

-- ---------- Notendur: SETTU INN NETFÖNG ÞEIRRA SEM MEGA NOTA APPIÐ ----------
-- insert into public.notendur (email, nafn) values
--   ('netfang1@daemi.is', 'Nafn 1'),
--   ('netfang2@daemi.is', 'Nafn 2');
