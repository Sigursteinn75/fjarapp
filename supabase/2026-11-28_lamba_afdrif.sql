-- =====================================================================
-- Fjárapp – tafla fyrir lömb sem drápust eða vantar (úr Afdrifayfirliti Fjárvís)
-- Sláturlömb eru í töflunni slatrun; hér eru lömb sem ekki komu til slátrunar.
-- Keyrist einu sinni í Supabase: SQL Editor → New query → líma → Run.
-- =====================================================================

create table if not exists public.lamba_afdrif (
  id          bigint primary key,            -- NUMER í Fjárvís
  ar          int not null,                  -- árið sem lambið drapst (= fæðingarár)
  gripur      text,                          -- lambanúmer, t.d. L0138 (getur verið tómt)
  fadir       text,                          -- t.d. "25-567 Kusi"
  modir       text,                          -- t.d. "23-437 Glæra"
  dagsetning  date,
  afdrif      text,                          -- Lamb drapst að vori / um sumar / að hausti, Vantar af fjalli …
  uppfaert    timestamptz not null default now()
);
create index if not exists lamba_afdrif_modir on public.lamba_afdrif (modir);
create index if not exists lamba_afdrif_fadir on public.lamba_afdrif (fadir);

alter table public.lamba_afdrif enable row level security;
drop policy if exists notendur_allt on public.lamba_afdrif;
create policy notendur_allt on public.lamba_afdrif for all to authenticated
  using (public.er_notandi()) with check (public.er_notandi());
grant select, insert, update, delete on public.lamba_afdrif to authenticated;
revoke all on public.lamba_afdrif from anon;

notify pgrst, 'reload schema';

-- Staðfesting: á að skila 0 (taflan er tóm þar til gögnin eru send)
select count(*) as lamba_afdrif_radir from public.lamba_afdrif;
