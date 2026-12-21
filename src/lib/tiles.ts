// Morceaux par écran : une vidéo (ou image) de mur est découpée à l'envoi, un fichier par écran.
// Chaque TV à jour (lecteur 1.25+) lit son morceau tel quel, sans recadrer : image plus nette,
// 2 à 4 fois moins de téléchargement. Les anciennes TV continuent de recadrer la vidéo entière.
//
// Où c'est rangé (migration 20261220_tiles.sql) :
//   videos.tiles         = { cols, rows, urls: [écran 1, écran 2, …] } (ligne par ligne)
//   screens_config.tiles = { "url d'origine": "url du morceau de CET écran" }
// La playlist (video_url) ne change jamais : programmations, calage et anciennes TV restent identiques.

import { parseFormat, parsePlaylist, transformStorageUrl } from './media';
import { sbClient } from './supabase';
import { uploadMedia, type StorageSpace } from './storage';

export interface VideoTiles {
  cols: number;
  rows: number;
  urls: string[];
}

export const readTiles = (raw: unknown): VideoTiles | null => {
  const t = raw as Partial<VideoTiles> | null;
  if (!t || !Number.isInteger(t.cols) || !Number.isInteger(t.rows) || !Array.isArray(t.urls)) return null;
  if (t.urls.length !== t.cols! * t.rows! || t.urls.some(u => typeof u !== 'string' || !u.startsWith('http'))) return null;
  return { cols: t.cols!, rows: t.rows!, urls: t.urls };
};

const baseName = (name: string) => name.replace(/\.[^.]+$/, '').replace(/[^\w-]+/g, '-').slice(0, 60) || 'media';

/* ------------------------------ Découpage ------------------------------ */

/** Image : découpe exacte au pixel près (JPEG haute qualité). */
async function cutImage(file: File, cols: number, rows: number): Promise<Blob[]> {
  const bitmap = await createImageBitmap(file);
  const w = Math.floor(bitmap.width / cols);
  const h = Math.floor(bitmap.height / rows);
  const out: Blob[] = [];
  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < cols; col++) {
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      canvas.getContext('2d')!.drawImage(bitmap, col * w, row * h, w, h, 0, 0, w, h);
      out.push(await new Promise<Blob>((ok, ko) => canvas.toBlob(b => (b ? ok(b) : ko(new Error('Image illisible'))), 'image/jpeg', 0.95)));
    }
  }
  bitmap.close();
  return out;
}

/**
 * Découpe puis envoie les morceaux, un par un (peu de mémoire, même sur téléphone).
 * onStep reçoit le numéro d'écran en cours et l'avancement global (0 à 1).
 */
export async function cutAndUpload(
  file: File,
  isImage: boolean,
  cols: number,
  rows: number,
  space: StorageSpace,
  onStep: (screen: number, total: number, progress: number) => void,
  signal: AbortSignal,
): Promise<VideoTiles> {
  const total = cols * rows;
  const name = baseName(file.name);
  const urls: string[] = [];

  if (isImage) {
    const blobs = await cutImage(file, cols, rows);
    for (let i = 0; i < total; i++) {
      onStep(i + 1, total, i / total);
      const part = new File([blobs[i]], `${name}-ecran${i + 1}.jpg`, { type: 'image/jpeg' });
      urls.push(transformStorageUrl(await uploadMedia(space, part, () => {}, signal)));
    }
    onStep(total, total, 1);
    return { cols, rows, urls };
  }

  // Bibliothèque vidéo chargée seulement ici (elle est lourde et inutile ailleurs).
  const { readSource, tiles, encodeTile, encodeAllTiles } = await import('./split');
  const info = await readSource(file);
  const parts = tiles(info, cols, rows);

  // Rapide : vidéo lue une seule fois, tous les écrans encodés ensemble (80 %), puis envoi (20 %).
  let fast: Blob[] | null = null;
  try {
    fast = await encodeAllTiles(file, info, parts, p => onStep(1, total, p * 0.8), signal);
  } catch (err) {
    if (signal.aborted) throw err;
    console.warn('Découpage rapide impossible, écran par écran :', err);
  }
  if (fast) {
    for (const [i, blob] of fast.entries()) {
      const part = new File([blob], `${name}-ecran${i + 1}.mp4`, { type: 'video/mp4' });
      const url = await uploadMedia(space, part, p => onStep(i + 1, total, 0.8 + ((i + p) / total) * 0.2), signal);
      urls.push(transformStorageUrl(url));
    }
    return { cols, rows, urls };
  }

  const cancel: { cancel?: () => Promise<void> } = {};
  const onAbort = () => void cancel.cancel?.();
  signal.addEventListener('abort', onAbort);
  try {
    for (const tile of parts) {
      if (signal.aborted) throw new DOMException('Arrêté', 'AbortError');
      // 80 % du temps pour le découpage, 20 % pour l'envoi.
      const res = await encodeTile(file, info, tile, p => onStep(tile.index + 1, total, (tile.index + p * 0.8) / total), cancel);
      if (signal.aborted) throw new DOMException('Arrêté', 'AbortError');
      const part = new File([res.blob], `${name}-ecran${tile.index + 1}.mp4`, { type: 'video/mp4' });
      const url = await uploadMedia(space, part, p => onStep(tile.index + 1, total, (tile.index + 0.8 + p * 0.2) / total), signal);
      urls.push(transformStorageUrl(url));
    }
  } finally {
    signal.removeEventListener('abort', onAbort);
  }
  return { cols, rows, urls };
}

/* ------------------------------ Médias déjà envoyés ------------------------------ */

interface GridScreen {
  configuration_id: string | null;
  total_cols: number;
  total_rows: number;
  video_url: string | null;
}

const mostCommon = (grids: string[]) => {
  const count = new Map<string, number>();
  grids.forEach(g => count.set(g, (count.get(g) || 0) + 1));
  const best = [...count.entries()].sort((x, y) => y[1] - x[1])[0]?.[0];
  if (!best) return null;
  const [cols, rows] = best.split('x').map(Number);
  return { cols, rows };
};

/**
 * Grille dans laquelle découper un média : celle des écrans des murs qui le diffusent (un mur de
 * 3 écrans est rangé dans une grille 2×2), sinon celle des murs de son format, sinon son format.
 * Null : média d'un seul écran, rien à découper.
 */
export function gridForMedia(
  url: string,
  format: string | null | undefined,
  screens: GridScreen[],
  configurations: { id: string; format: string }[],
): { cols: number; rows: number } | null {
  const target = transformStorageUrl(url);
  const walls = new Map<string, GridScreen[]>();
  for (const s of screens) {
    if (!s.configuration_id || (s.total_cols || 1) * (s.total_rows || 1) <= 1) continue;
    walls.set(s.configuration_id, [...(walls.get(s.configuration_id) || []), s]);
  }
  const gridOf = (list: GridScreen[]) => `${list[0].total_cols}x${list[0].total_rows}`;
  const used = [...walls.values()].filter(list => list.some(s => parsePlaylist(s.video_url).some(u => transformStorageUrl(u) === target)));
  const fromUse = mostCommon(used.map(gridOf));
  if (fromUse) return fromUse;
  if (!format) return null;
  const sameFormat = configurations.filter(c => c.format === format && walls.has(c.id)).map(c => gridOf(walls.get(c.id)!));
  const fromFormat = mostCommon(sameFormat);
  if (fromFormat) return fromFormat;
  const f = parseFormat(format);
  return f.cols * f.rows > 1 ? { cols: f.cols, rows: f.rows } : null;
}

/** Récupère le fichier d'un média déjà en ligne, pour le découper. */
export async function downloadMedia(url: string, isImage: boolean, signal: AbortSignal): Promise<File> {
  const res = await fetch(transformStorageUrl(url), { signal });
  if (!res.ok) throw new Error(`Téléchargement impossible (${res.status})`);
  const blob = await res.blob();
  let name = 'media';
  try {
    name = decodeURIComponent(new URL(url).pathname.split('/').pop() || name);
  } catch {
    // adresse inhabituelle : nom par défaut
  }
  return new File([blob], name, { type: blob.type && blob.type !== 'application/octet-stream' ? blob.type : isImage ? 'image/jpeg' : 'video/mp4' });
}

/** Enregistre les morceaux d'un média. Faux si la base n'a pas encore la colonne (migration à passer). */
export async function saveVideoTiles(videoId: string, tiles: VideoTiles): Promise<boolean> {
  const { error } = await sbClient.from('videos').update({ tiles }).eq('id', videoId);
  if (error) {
    console.warn('Morceaux non enregistrés :', error.message);
    return false;
  }
  await refreshTileMaps();
  return true;
}

/* ------------------------------ Table de chaque écran ------------------------------ */

interface WallScreen {
  id: string;
  configuration_id: string | null;
  pos_x: number;
  pos_y: number;
  total_cols: number;
  total_rows: number;
  video_url: string | null;
  tiles: Record<string, string> | null;
}

const sameMap = (a: Record<string, string> | null, b: Record<string, string>) => {
  const ka = Object.keys(a || {});
  return ka.length === Object.keys(b).length && ka.every(k => a![k] === b[k]);
};

/** Table d'un écran : chaque média qu'il peut diffuser → son morceau (même grille, sa place). */
export function tileMapFor(
  s: Pick<WallScreen, 'pos_x' | 'pos_y' | 'total_cols' | 'total_rows' | 'video_url'>,
  extraUrls: string[],
  byUrl: Map<string, VideoTiles>,
): Record<string, string> {
  const cols = s.total_cols || 1;
  const rows = s.total_rows || 1;
  const map: Record<string, string> = {};
  if (cols * rows <= 1) return map; // écran seul ou mur « séparé » : vidéo entière
  const index = s.pos_y * cols + s.pos_x;
  for (const url of new Set([...parsePlaylist(s.video_url), ...extraUrls])) {
    const t = byUrl.get(url);
    if (t && t.cols === cols && t.rows === rows && t.urls[index]) map[url] = t.urls[index];
  }
  return map;
}

/**
 * Met à jour la table « url d'origine → morceau » de chaque écran de mur, d'après tout ce qu'il
 * peut diffuser : sa playlist, la playlist normale du mur et ses programmations.
 * N'écrit que les écrans dont la table change. Sans effet si la migration n'est pas passée.
 */
export async function refreshTileMaps(): Promise<void> {
  try {
    const [scr, vid, cfg, sch] = await Promise.all([
      sbClient.from('screens_config').select('id,configuration_id,pos_x,pos_y,total_cols,total_rows,video_url,tiles'),
      sbClient.from('videos').select('url,tiles').not('tiles', 'is', null),
      sbClient.from('configurations').select('id,default_video_url'),
      sbClient.from('playlist_schedules').select('configuration_id,video_url'),
    ]);
    if (scr.error || vid.error) return; // colonne absente : rien à faire

    const byUrl = new Map<string, VideoTiles>();
    for (const v of vid.data as { url: string; tiles: unknown }[]) {
      const t = readTiles(v.tiles);
      if (!t) continue;
      byUrl.set(v.url, t);
      byUrl.set(transformStorageUrl(v.url), t);
    }

    const extra = new Map<string, string[]>();
    const add = (configId: string | null | undefined, raw: string | null | undefined) => {
      if (!configId) return;
      extra.set(configId, [...(extra.get(configId) || []), ...parsePlaylist(raw)]);
    };
    if (!cfg.error) (cfg.data as { id: string; default_video_url?: string | null }[]).forEach(c => add(c.id, c.default_video_url));
    if (!sch.error) (sch.data as { configuration_id: string; video_url: string }[]).forEach(s => add(s.configuration_id, s.video_url));

    const updates = [];
    for (const s of scr.data as WallScreen[]) {
      const map = tileMapFor(s, extra.get(s.configuration_id || '') || [], byUrl);
      if (!sameMap(s.tiles, map)) {
        updates.push(sbClient.from('screens_config').update({ tiles: Object.keys(map).length ? map : null }).eq('id', s.id));
      }
    }
    await Promise.all(updates);
  } catch (err) {
    console.warn('Tables des morceaux non mises à jour :', err);
  }
}
