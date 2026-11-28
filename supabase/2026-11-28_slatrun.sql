-- =====================================================================
-- Fjárapp – tafla fyrir sláturupplýsingar úr Sláturyfirliti Fjárvís
-- Keyrist einu sinni í Supabase: SQL Editor → New query → líma → Run.
-- =====================================================================

create table if not exists public.slatrun (
  id            bigint primary key,          -- SLATRUN_NUMER í Fjárvís
  ar            int not null,                -- framleiðsluár (haustið sem slátrað var)
  tegund        text not null,               -- lamb | aer | hrutur
  gripur        text,                        -- L0001 (lambanúmer) eða 20-313 (valnúmer)
  gripur_id     bigint,                      -- GRIPUR_NUMER í Fjárvís
  kyn           smallint,                    -- 1 = hrútur/hrútlamb, 2 = ær/gimbur (eins og í Fjárvís)
  fadir         text,                        -- t.d. "24-562 Hnokki"
  modir         text,                        -- t.d. "20-313 Snör"
  dagsetning    date,
  fallthungi    numeric,                     -- kg
  vodvi         text,                        -- gerð (EUROP), t.d. E, U, R, O, P
  vodvi_nr      numeric,                     -- gerð sem tala (hærra = betra)
  fita          text,                        -- fituflokkur, t.d. 2, 3, 3+
  fita_nr       numeric,
  kjotprosenta  numeric,
  ormerki       text,
  uppfaert      timestamptz not null default now()
);
create index if not exists slatrun_ar on public.slatrun (ar);
create index if not exists slatrun_modir on public.slatrun (modir);
create index if not exists slatrun_fadir on public.slatrun (fadir);

alter table public.slatrun enable row level security;
drop policy if exists notendur_allt on public.slatrun;
create policy notendur_allt on public.slatrun for all to authenticated
  using (public.er_notandi()) with check (public.er_notandi());
grant select, insert, update, delete on public.slatrun to authenticated;
revoke all on public.slatrun from anon;

notify pgrst, 'reload schema';

-- Staðfesting: á að skila einni línu með 0 (taflan er tóm þar til gögnin eru send)
select count(*) as slatrun_radir from public.slatrun;
