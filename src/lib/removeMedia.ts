// Suppression d'un média : son fichier et ses morceaux par écran dans le stockage, puis sa fiche.
// Jamais tant qu'un écran, une programmation ou une playlist de repli peut encore le lire.

import { must } from './data';
import { deleteFile } from './dropbox';
import { parsePlaylist, transformStorageUrl } from './media';
import { sbClient } from './supabase';
import { readTiles } from './tiles';
import type { VideoFile } from './types';

const same = (a: string, b: string) => transformStorageUrl(a) === transformStorageUrl(b);
const uses = (playlist: string | null | undefined, url: string) => parsePlaylist(playlist).some(u => same(u, url));

export interface MediaUsage {
  /** Écrans qui le diffusent, murs qui l'ont programmé (relus dans la base, tous restaurants). */
  places: string[];
}

/** Où ces médias servent-ils encore ? Relu dans la base : la page peut dater de plusieurs minutes. */
export async function mediaInUse(urls: string[]): Promise<MediaUsage> {
  const [scr, cfg, sch] = await Promise.all([
    sbClient.from('screens_config').select('id,video_url'),
    sbClient.from('configurations').select('id,name,default_video_url'),
    sbClient.from('playlist_schedules').select('configuration_id,video_url'),
  ]);
  must(scr);
  must(cfg);
  must(sch);
  const configs = cfg.data as { id: string; name: string; default_video_url: string | null }[];
  const schedules = sch.data as { configuration_id: string; video_url: string }[];
  const hit = (playlist: string | null | undefined) => urls.some(u => uses(playlist, u));

  const places = new Set<string>();
  for (const s of scr.data as { id: string; video_url: string | null }[]) if (hit(s.video_url)) places.add(s.id);
  for (const c of configs) {
    const own = schedules.filter(s => s.configuration_id === c.id);
    // La playlist normale d'un mur ne revient à l'écran que s'il a des programmations.
    if (own.some(s => hit(s.video_url)) || (own.length > 0 && hit(c.default_video_url))) places.add(`${c.name} (programmé)`);
  }
  return { places: [...places] };
}

/**
 * Supprime le fichier, puis la fiche. Si le stockage refuse, la fiche reste : on peut réessayer.
 * « kept » : fichier laissé en place (lien extérieur à SYNK, ou même fichier utilisé par un autre média).
 */
export async function removeMedia(video: VideoFile): Promise<'deleted' | 'kept'> {
  const { data } = must(await sbClient.from('videos').select('id,url').neq('id', video.id));
  const shared = (data as { id: string; url: string }[]).some(v => same(v.url, video.url));

  let kept = shared;
  if (!shared) {
    if ((await deleteFile(video.url)) === 'external') kept = true;
    for (const url of readTiles(video.tiles)?.urls || []) await deleteFile(url);
    // Playlist normale mémorisée d'un mur sans programmation : on en retire le lien devenu mort.
    const { data: cfg } = must(await sbClient.from('configurations').select('id,default_video_url').not('default_video_url', 'is', null));
    for (const c of cfg as { id: string; default_video_url: string }[]) {
      if (!uses(c.default_video_url, video.url)) continue;
      const rest = parsePlaylist(c.default_video_url).filter(u => !same(u, video.url));
      must(await sbClient.from('configurations').update({ default_video_url: rest.join(',') || null }).eq('id', c.id));
    }
  }
  must(await sbClient.from('videos').delete().eq('id', video.id));
  return kept ? 'kept' : 'deleted';
}
