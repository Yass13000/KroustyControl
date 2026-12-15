-- =============================================================================
-- Captures d'écran à la demande (lecteur 1.18+) : prises au même instant sur toutes les TV
-- d'un restaurant pour vérifier ce qui s'affiche et la synchro d'un mur.
-- Table TEMPORAIRE : l'app efface les captures dès qu'on ferme la fenêtre, et chaque nouvel
-- envoi supprime tout ce qui a plus de 10 minutes. Une image fait environ 50 Ko.
-- Les TV peuvent seulement ajouter une capture (clé publique) ; elles ne peuvent pas en lire.
-- À exécuter dans Supabase → SQL Editor. Ré-exécutable.
-- =============================================================================

create table if not exists public.screen_shots (
  id bigint generated always as identity primary key,
  batch text not null,
  screen_id text not null,
  target_at timestamptz,
  taken_at timestamptz,
  position_ms bigint,
  item_index int,
  item_count int,
  playing boolean,
  speed real,
  master boolean,
  note text,
  image text check (image is null or length(image) < 600000),
  created_at timestamptz not null default now()
);

create index if not exists screen_shots_batch_idx on public.screen_shots (batch);

alter table public.screen_shots enable row level security;

drop policy if exists "TV ajoute sa capture" on public.screen_shots;
create policy "TV ajoute sa capture" on public.screen_shots
  for insert to anon with check (true);

-- L'app (compte connecté) lit et efface les captures des écrans qu'elle voit déjà :
-- l'administrateur voit tout, un client seulement ses écrans (règles de screens_config).
drop policy if exists "App lit les captures" on public.screen_shots;
create policy "App lit les captures" on public.screen_shots
  for select to authenticated
  using (public.is_admin() or exists (select 1 from public.screens_config sc where sc.id = screen_shots.screen_id));

drop policy if exists "App efface les captures" on public.screen_shots;
create policy "App efface les captures" on public.screen_shots
  for delete to authenticated
  using (public.is_admin() or exists (select 1 from public.screens_config sc where sc.id = screen_shots.screen_id));

-- Ménage automatique : rien ne reste plus de 10 minutes.
create or replace function public.screen_shots_cleanup() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  delete from public.screen_shots where created_at < now() - interval '10 minutes';
  return null;
end $$;

drop trigger if exists screen_shots_cleanup on public.screen_shots;
create trigger screen_shots_cleanup after insert on public.screen_shots
  for each statement execute function public.screen_shots_cleanup();

notify pgrst, 'reload schema';
