// Découpage d'une vidéo de mur en un fichier par écran, dans le navigateur (téléphone ou ordinateur).
// Chaque morceau vient du même original avec les mêmes réglages : même durée, même nombre d'images.

import {
  ALL_FORMATS,
  BlobSource,
  BufferTarget,
  Conversion,
  Input,
  Mp4OutputFormat,
  Output,
  Quality,
} from 'mediabunny';

export interface SourceInfo {
  width: number;
  height: number;
  fps: number;
  duration: number;
  codec: string | null;
}

export interface Tile {
  index: number; // numéro d'écran - 1 (ligne par ligne, comme sur les TV)
  col: number;
  row: number;
  crop: { left: number; top: number; width: number; height: number };
}

export interface TileResult extends Tile {
  blob: Blob;
  seconds: number;
}

const even = (n: number) => Math.max(2, Math.floor(n / 2) * 2);

export async function readSource(file: File): Promise<SourceInfo> {
  const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
  try {
    const track = await input.getPrimaryVideoTrack();
    if (!track) throw new Error('Aucune image dans ce fichier');
    const stats = await track.computePacketStats(120);
    return {
      width: track.displayWidth,
      height: track.displayHeight,
      fps: Math.round(stats.averagePacketRate * 100) / 100,
      duration: await input.computeDuration(),
      codec: track.codec,
    };
  } finally {
    input.dispose?.();
  }
}

/** Découpe en grille : même taille pour tous les morceaux (bords arrondis à un nombre pair de pixels). */
export function tiles(info: SourceInfo, cols: number, rows: number): Tile[] {
  const w = even(info.width / cols);
  const h = even(info.height / rows);
  const out: Tile[] = [];
  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < cols; col++) {
      out.push({ index: row * cols + col, col, row, crop: { left: col * w, top: row * h, width: w, height: h } });
    }
  }
  return out;
}

/** Débit visé pour un morceau : environ 12 Mbit/s pour du 1080p à 30 images/s. */
export function bitrateFor(w: number, h: number, fps: number): number {
  const b = w * h * Math.max(fps, 1) * 0.19;
  return Math.round(Math.min(40e6, Math.max(4e6, b)));
}

export async function encodeTile(
  file: File,
  info: SourceInfo,
  tile: Tile,
  onProgress: (p: number) => void,
  signal: { cancel?: () => Promise<void> },
): Promise<TileResult> {
  const started = performance.now();
  const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
  const output = new Output({
    format: new Mp4OutputFormat({ fastStart: 'in-memory' }),
    target: new BufferTarget(),
  });
  // Cadence fixe (celle de l'original, arrondie) : tous les morceaux ont exactement les mêmes images.
  const fps = Math.round(info.fps) || 30;
  const conversion = await Conversion.init({
    input,
    output,
    video: {
      crop: tile.crop,
      codec: 'avc', // lu par toutes les TV
      frameRate: fps,
      keyFrameInterval: 2,
      quality: new Quality({ bitrate: bitrateFor(tile.crop.width, tile.crop.height, fps) }),
      hardwareAcceleration: 'prefer-hardware',
      forceTranscode: true,
    },
    audio: { discard: true }, // les TV d'un mur n'ont pas de son
  });
  if (!conversion.isValid) {
    const why = conversion.discardedTracks.map((t) => t.reason).join(', ');
    throw new Error(`Découpage impossible sur cet appareil (${why || 'format non pris en charge'})`);
  }
  conversion.onProgress = onProgress;
  signal.cancel = () => conversion.cancel();
  await conversion.execute();
  input.dispose?.();
  const buffer = (output.target as BufferTarget).buffer;
  if (!buffer) throw new Error('Fichier vide');
  return { ...tile, blob: new Blob([buffer], { type: 'video/mp4' }), seconds: (performance.now() - started) / 1000 };
}
