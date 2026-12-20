-- =============================================================================
-- Morceaux par écran (Contrôle + lecteur 1.25) : une vidéo de mur découpée à l'envoi.
--   videos.tiles         : { "cols": 2, "rows": 2, "urls": ["écran 1", "écran 2", …] }
--   screens_config.tiles : { "url d'origine": "url du morceau de cet écran" }
-- Les anciennes TV ignorent ces colonnes et continuent de recadrer la vidéo entière.
-- À exécuter dans Supabase → SQL Editor. Ré-exécutable.
-- =============================================================================

alter table public.videos add column if not exists tiles jsonb;
alter table public.screens_config add column if not exists tiles jsonb;

-- Relevé des TV : recréé pour qu'il renvoie aussi la nouvelle colonne (inchangé sinon).
create or replace function public.screen_poll(p_id text)
returns setof public.screens_config
language plpgsql
security invoker
set search_path = public
as $$
begin
  update public.screens_config
     set last_ping = now()
   where id = p_id
     and (last_ping is null or last_ping < now() - interval '150 seconds');
  return query select * from public.screens_config where id = p_id;
end;
$$;

grant execute on function public.screen_poll(text) to anon, authenticated;

notify pgrst, 'reload schema';
