-- Fjárapp: nýir dálkar í gripir (keyra einu sinni í Supabase → SQL Editor → Run)
-- bu          = bú gripsins úr Fjárvís, t.d. "Stóru-Hámundarstaðir/Sæðingastöð"
-- fjarvis_id  = gripanúmer Fjárvís (GRIPUR_NUMER), til að tengja aftur við Fjárvís
-- afdrif      = t.d. "Slátrað" (fyrir dauða gripi, kemur síðar úr Afdrifayfirliti)
-- danardagur  = dánardagsetning
alter table public.gripir
  add column if not exists bu         text,
  add column if not exists fjarvis_id bigint,
  add column if not exists afdrif     text,
  add column if not exists danardagur date;

-- Láta API-ið vita af nýju dálkunum strax
notify pgrst, 'reload schema';

-- Staðfesting: á að skila 4 línum
select column_name from information_schema.columns
where table_schema = 'public' and table_name = 'gripir' and column_name in ('bu','fjarvis_id','afdrif','danardagur');
