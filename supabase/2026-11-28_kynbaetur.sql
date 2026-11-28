-- =====================================================================
-- Fjárapp – kynbótagögn úr Fjárvís (kynbótamat, dómar, arfgerðir, burður,
-- lömb, vigtanir og sæðingar). Keyrist einu sinni í Supabase:
-- SQL Editor → New query → líma → Run. Má keyra aftur (if not exists).
-- =====================================================================

-- Kynbótamat (BLUP) – gripir búsins og hrútar á landsvísu (sæðinga-, félags- og heimahrútar)
create table if not exists public.kynbotamat (
  id              bigint primary key,      -- GRIPUR_NUMER í Fjárvís
  num             text,                    -- valnúmer, t.d. 25-567 (tómt fyrir lömb)
  gripur          text,                    -- t.d. "25-567 Kusi" eða "L0007"
  kyn             text,
  stada           text,                    -- Lifandi / Dautt
  heild           numeric,                 -- heildareinkunn
  skrokk          numeric,                 -- skrokkgæði
  gerd            int, omvodvi int, fita int, omfita int,
  frjosemi        int, mjolk int,
  fallth_b        int, fallth_m int,       -- fallþungi: bein áhrif / mæðraáhrif
  lifth_b         int, lifth_m int,        -- lífþungi: bein áhrif / mæðraáhrif
  riduonaemi      int,                     -- riðunæmi (hærra = minna næmt)
  afurdastig      numeric,
  einkunn_bonda   int,
  fadir           text, modir text,
  stadsetning     text,                    -- bú
  hrutur_tegund   text,                    -- Sæðingahrútur / Fjárræktarfélagshrútur / Heimahrútur
  flag1           smallint, flag2 smallint,-- riðuflögg (1 villigerð, 2 V136, 3 T137, 4 N138, 5 C151, 6 H154, 7 R171)
  uppruni         text,                    -- 'bu' eða 'hrutar'
  uppfaert        timestamptz not null default now()
);
create index if not exists kynbotamat_num on public.kynbotamat (num);

-- Lífdómar (lambadómar á hausti)
create table if not exists public.domar (
  id          bigint primary key,          -- NUMER í Fjárvís
  ar          int, dags date,
  gripur      text, kyn text, stada text,
  fadir       text, modir text,
  lifthungi   numeric, fotleggur numeric, omvodvi numeric, omfita numeric, logun numeric,
  haus numeric, framp numeric, bringa numeric, bak numeric, malir numeric, laeri numeric,
  ull numeric, faetur numeric, samraemi numeric, heildarstig numeric,
  gallar      text,
  seat136 text, seat137 text, seat138 text, seat151 text, seat154 text, seat171 text,
  flag1 smallint, flag2 smallint,
  athugasemd  text,
  uppfaert    timestamptz not null default now()
);
create index if not exists domar_fadir on public.domar (fadir);
create index if not exists domar_modir on public.domar (modir);

-- Arfgerðir (PrP í öllum sætum) – arfgerðargreindir gripir búsins
create table if not exists public.arfgerdir (
  id        bigint primary key,            -- GRIPUR_NUMER
  num       text, gripur text, faedingarar int, kyn text, stada text,
  seat136 text, seat137 text, seat138 text, seat151 text, seat154 text, seat171 text,
  flag1 smallint, flag2 smallint,
  uppfaert  timestamptz not null default now()
);
create index if not exists arfgerdir_num on public.arfgerdir (num);

-- Burður (úr Burðaryfirliti)
create table if not exists public.burdir_fjarvis (
  id            bigint primary key,        -- FANG_NUMER (eitt fang/burður)
  aer_id        bigint,                    -- NUMER (ærin)
  ar            int, dags date,
  aer           text, hrutur text,
  burdur        smallint,                  -- fjöldi lamba
  afdrif_fangs  smallint,                  -- 1 hélt, 2 lét, 3 geld, 4 drapst fyrir burð, 5 óborin, 6 gemlingur hafður geldur
  hjalp_umfang  smallint, hjalp_astaeda smallint,
  fosturlomb    text, athugasemd text,
  uppfaert      timestamptz not null default now()
);
create index if not exists burdir_fjarvis_aer on public.burdir_fjarvis (aer);

-- Lömb (úr Lambayfirliti) – öll lömb sem fæðast, með kyni, lit, stærð og afdrifum
create table if not exists public.lomb_fjarvis (
  id          bigint primary key,          -- NUMER
  ar          int, gripur text,
  aer text, hrutur text,
  kyn smallint, litur text, staerd text, afdrif text, atburdur text, fosturmodir text,
  flag1 smallint, flag2 smallint, athugasemd text,
  uppfaert    timestamptz not null default now()
);
create index if not exists lomb_fjarvis_aer on public.lomb_fjarvis (aer);

-- Vigtanir (Þungayfirlit)
create table if not exists public.thungi (
  id          bigint primary key,          -- THUNGI_NUMER
  gripur_id   bigint, gripur text,
  vigtunardags date, thungi numeric,
  uppfaert    timestamptz not null default now()
);
create index if not exists thungi_gripur on public.thungi (gripur);

-- Sæðingar (Sæðingayfirlit) – án nafns og kennitölu sæðingamanns
create table if not exists public.saedingar (
  id          bigint primary key,          -- SERIAL
  ar int, dags date,
  aer text, hrutur text, afdrif text, fjoldi smallint,
  uppfaert    timestamptz not null default now()
);

-- Aðgangur: sömu reglur og aðrar töflur appsins
do $$
declare t text;
begin
  foreach t in array array['kynbotamat','domar','arfgerdir','burdir_fjarvis','lomb_fjarvis','thungi','saedingar'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('drop policy if exists notendur_allt on public.%I', t);
    execute format('create policy notendur_allt on public.%I for all to authenticated using (public.er_notandi()) with check (public.er_notandi())', t);
    execute format('grant select, insert, update, delete on public.%I to authenticated', t);
    execute format('revoke all on public.%I from anon', t);
  end loop;
end $$;

notify pgrst, 'reload schema';

-- Staðfesting: á að skila 7 línum
select table_name from information_schema.tables
where table_schema = 'public' and table_name in ('kynbotamat','domar','arfgerdir','burdir_fjarvis','lomb_fjarvis','thungi','saedingar')
order by table_name;
