-- =====================================================================
-- Fjárapp / Forysta – vallistar í einni töflu.
-- Listarnir sem áður voru skrifaðir inn í kóðann: atburðir Fjárvís, förgunarástæður,
-- tilbúnar viðvaranir og markmið riðuáætlunar. Breytingar í Table Editor birtast í öllum
-- símum næst þegar appið sækir gögn – ekki þarf nýja útgáfu af appinu.
-- Keyrist einu sinni í Supabase: SQL Editor → New query → líma → Run. Má keyra aftur.
--
-- Flokkar (dálkurinn flokkur):
--   atburdur     – „Skrá atburð“ í Fjárvís. kyn: L = lömb, H = hrútar, Æ = ær. kodi = númer í Fjárvís.
--   forgun       – ástæður förgunar (sami listi og „Skrá ástæðu förgunar“ í Fjárvís).
--   vidvorun     – tilbúnar viðvaranir á spjaldi.
--   ridu_aer     – riðuáætlun, ær: kodi = haust, gildi = lágmarkshlutfall (%) áa sem bera V eða MV.
--   ridu_hrutar  – riðuáætlun, hrútar: kodi = haust (gildir áfram þar til næsta lína tekur við),
--                  gildi = lágmarkshlutfall (%) V/V eða V/MV, heiti = hvað restin má vera,
--                  auka = sömu flokkar sem kóði (V, MV, MVMV) aðskildir með kommu.
-- Til að fela línu: virkur = false. Röð í vallista: rodun.
-- =====================================================================

create table if not exists public.vallistar (
  id       bigint generated always as identity primary key,
  flokkur  text not null,
  kyn      text not null default '',     -- L / H / Æ fyrir atburði, annars tómt
  kodi     int,                          -- númer í Fjárvís eða ár
  heiti    text not null,
  gildi    numeric,                      -- t.d. markmið í %
  auka     text,                         -- aukaupplýsingar (t.d. flokkar riðuarfgerða)
  rodun    int,
  virkur   boolean not null default true
);
create unique index if not exists vallistar_einkvaemt on public.vallistar (flokkur, kyn, coalesce(kodi, -1), heiti);

-- Atburðir – lömb (Fjárvís, Skrá atburð)
insert into public.vallistar (flokkur, kyn, kodi, heiti, rodun) values
  ('atburdur','L',2,'Vanskapað / óskilgreint',2), ('atburdur','L',3,'Slasaðist / troðið undir',3),
  ('atburdur','L',4,'Ómarktækur til einkunna',4), ('atburdur','L',5,'Síðheimtungur',5),
  ('atburdur','L',6,'Fékk slefsýki',6), ('atburdur','L',7,'Fékk blóðsótt',7),
  ('atburdur','L',8,'Fékk stíuskjögur',8), ('atburdur','L',9,'Beitt á grænfóður',9),
  ('atburdur','L',10,'Skoða lamb til lífs í haust',10), ('atburdur','L',11,'Lambið fæddist lífslítið',11),
  ('atburdur','L',12,'Lambið er heimalningur',12), ('atburdur','L',14,'Erfitt að koma á spena',14),
  ('atburdur','L',15,'Joðskortur',15), ('atburdur','L',16,'Naflaslit / kviðslit',16),
  ('atburdur','L',17,'Fótagallar',17), ('atburdur','L',19,'Annað',19),
  ('atburdur','L',29,'Áverkar eftir dýrbít',29)
on conflict do nothing;

-- Atburðir – hrútar
insert into public.vallistar (flokkur, kyn, kodi, heiti, rodun) values
  ('atburdur','H',3,'Kviðrif',3), ('atburdur','H',4,'Fóðureitrun',4), ('atburdur','H',5,'Sólarofnæmi',5),
  ('atburdur','H',8,'Tannlos',8), ('atburdur','H',9,'Slasaðist',9), ('atburdur','H',10,'Farga næsta haust',10),
  ('atburdur','H',11,'Vanþrif',11), ('atburdur','H',12,'Slæmir fætur',12), ('atburdur','H',13,'Afvelta',13),
  ('atburdur','H',19,'Annað',19), ('atburdur','H',29,'Áverkar eftir dýrbít',29)
on conflict do nothing;

-- Atburðir – ær
insert into public.vallistar (flokkur, kyn, kodi, heiti, rodun) values
  ('atburdur','Æ',1,'Júgúrbólga',1), ('atburdur','Æ',2,'Fékk doða',2), ('atburdur','Æ',3,'Kviðrif',3),
  ('atburdur','Æ',4,'Fóðureitrun',4), ('atburdur','Æ',5,'Sólarofnæmi',5), ('atburdur','Æ',6,'Leg gekk út',6),
  ('atburdur','Æ',7,'Skeiðarsig',7), ('atburdur','Æ',8,'Tannlos',8), ('atburdur','Æ',9,'Slasaðist',9),
  ('atburdur','Æ',10,'Farga næsta haust',10), ('atburdur','Æ',11,'Vanþrif',11), ('atburdur','Æ',12,'Slæmir fætur',12),
  ('atburdur','Æ',13,'Afvelta',13), ('atburdur','Æ',14,'Ill við lambið',14), ('atburdur','Æ',15,'Ærin sædd',15),
  ('atburdur','Æ',16,'Skemmt júgur',16), ('atburdur','Æ',17,'Gefnir frjósemishormónar',17),
  ('atburdur','Æ',18,'Óvenjuleg beiðslishegðun',18), ('atburdur','Æ',19,'Annað',19),
  ('atburdur','Æ',20,'Burðarerfiðleikar',20), ('atburdur','Æ',21,'Mjólkar lítið',21), ('atburdur','Æ',22,'Mjólkar vel',22),
  ('atburdur','Æ',23,'Keisaraskurður',23), ('atburdur','Æ',24,'Júgurgallar - illa staðsettur',24),
  ('atburdur','Æ',25,'Júgurgallar - dvergspenar',25), ('atburdur','Æ',26,'Júgurgallar - stórspena',26),
  ('atburdur','Æ',27,'Júgurgallar - misjúgra',27), ('atburdur','Æ',28,'Júgurgallar - stórt júgur',28),
  ('atburdur','Æ',29,'Áverkar eftir dýrbít',29), ('atburdur','Æ',31,'Legsnúningur',31), ('atburdur','Æ',32,'Bóglos',32),
  ('atburdur','Æ',33,'Slæmar klaufir',33), ('atburdur','Æ',34,'Helti/slys',34), ('atburdur','Æ',35,'Öndunarfæravandamál',35)
on conflict do nothing;

-- Ástæður förgunar
insert into public.vallistar (flokkur, heiti, rodun) values
  ('forgun','Elli',1), ('forgun','Fóðrunarvandamál',2), ('forgun','Fótavandamál',3), ('forgun','Almenn vanheilsa',4),
  ('forgun','Kviðslit',5), ('forgun','Bóglos',6), ('forgun','Fellt vegna arfgerðar',7), ('forgun','Annað',8)
on conflict do nothing;

-- Tilbúnar viðvaranir
insert into public.vallistar (flokkur, heiti, rodun) values
  ('vidvorun','Ekki setja á',1), ('vidvorun','Sónarskoða',2), ('vidvorun','Lyfjagjöf',3),
  ('vidvorun','Skoða júgur',4), ('vidvorun','Skoða klaufir',5), ('vidvorun','Selja',6)
on conflict do nothing;

-- Riðuáætlun – ær: hlutfall áa sem bera V eða MV (verndandi eða mögulega verndandi)
insert into public.vallistar (flokkur, kodi, heiti, gildi, rodun) values
  ('ridu_aer',2026,'Ær sem bera V eða MV',25,2026), ('ridu_aer',2027,'Ær sem bera V eða MV',37,2027),
  ('ridu_aer',2028,'Ær sem bera V eða MV',50,2028), ('ridu_aer',2029,'Ær sem bera V eða MV',63,2029),
  ('ridu_aer',2030,'Ær sem bera V eða MV',77,2030), ('ridu_aer',2031,'Ær sem bera V eða MV',90,2031)
on conflict do nothing;

-- Riðuáætlun – hrútar: hlutfall V/V eða V/MV og hvað restin má vera
insert into public.vallistar (flokkur, kodi, heiti, gildi, auka, rodun) values
  ('ridu_hrutar',2026,'V/x eða MV/x',25,'V,MV,MVMV',2026),
  ('ridu_hrutar',2027,'V/x eða MV/x',50,'V,MV,MVMV',2027),
  ('ridu_hrutar',2028,'MV/MV',75,'MVMV',2028)
on conflict do nothing;

-- Aðgangur: sömu reglur og aðrar töflur appsins
alter table public.vallistar enable row level security;
drop policy if exists notendur_allt on public.vallistar;
create policy notendur_allt on public.vallistar for all to authenticated using (public.er_notandi()) with check (public.er_notandi());
grant select, insert, update, delete on public.vallistar to authenticated;
revoke all on public.vallistar from anon;

-- Rauntímasamstilling: breyting í Table Editor birtist strax í opnum símum
do $$ begin
  alter publication supabase_realtime add table public.vallistar;
exception when duplicate_object then null;
end $$;

notify pgrst, 'reload schema';

-- Staðfesting: á að skila 5 línum (atburdur 62, forgun 8, ridu_aer 6, ridu_hrutar 3, vidvorun 6)
select flokkur, count(*) from public.vallistar group by flokkur order by flokkur;
