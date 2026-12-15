// Captures d'écran à la demande (lecteur 1.18+), prises au même instant sur toutes les TV choisies.
// Temporaires : effacées dès qu'on ferme la fenêtre ; la base supprime aussi tout ce qui a plus de 10 min.
import { sbClient } from './supabase';
import { must, mustAll, uuid } from './data';

export interface ScreenShot {
  id: number;
  batch: string;
  screen_id: string;
  target_at: string | null;
  taken_at: string | null;
  position_ms: number | null;
  item_index: number | null;
  item_count: number | null;
  playing: boolean | null;
  speed: number | null;
  master: boolean | null;
  note: string | null;
  image: string | null;
}

/**
 * Instant de la capture : les TV relèvent leurs commandes 5 s après chaque minute pile ;
 * on vise 20 s après le prochain relevé, le temps que toutes aient reçu la demande.
 */
export function shotInstant(now = Date.now()) {
  const poll = Math.ceil((now + 4000 - 5000) / 60000) * 60000 + 5000;
  return poll + 20000;
}

/** Demande une capture aux écrans : chacun la prend à l'instant prévu, sur son heure synchronisée. */
export async function requestShots(screenIds: string[]) {
  const batch = uuid();
  const target = shotInstant();
  const at = new Date().toISOString();
  await mustAll(
    screenIds.map(id =>
      sbClient.from('screens_config').update({ command: `shot:${target}:${batch}`, command_id: uuid(), command_at: at }).eq('id', id),
    ),
  );
  return { batch, target };
}

export async function fetchShots(batch: string): Promise<ScreenShot[]> {
  const { data } = must(await sbClient.from('screen_shots').select('*').eq('batch', batch));
  return (data || []) as ScreenShot[];
}

/** Efface les captures d'un envoi, et au passage tout ce qui traînerait depuis plus de 10 min. */
export async function deleteShots(batch: string | null) {
  const old = new Date(Date.now() - 10 * 60 * 1000).toISOString();
  await Promise.all([
    batch ? sbClient.from('screen_shots').delete().eq('batch', batch) : Promise.resolve(),
    sbClient.from('screen_shots').delete().lt('created_at', old),
  ]);
}

/**
 * Position de lecture ramenée à l'instant visé : la TV note sa position et l'heure exacte
 * du relevé ; on corrige les quelques millisecondes d'écart avec l'instant commun.
 */
export function positionAtTarget(s: ScreenShot): number | null {
  if (s.position_ms == null || !s.taken_at || !s.target_at) return null;
  const late = new Date(s.taken_at).getTime() - new Date(s.target_at).getTime();
  if (Math.abs(late) > 2000) return null;
  return s.position_ms - (s.playing ? late * (s.speed || 1) : 0);
}
