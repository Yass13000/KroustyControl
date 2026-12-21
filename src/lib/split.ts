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
  VideoSample,
  VideoSampleSink,
  VideoSampleSource,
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

/**
 * Débit d'un morceau, plafonné d'après la vidéo d'origine : sa part de surface, avec de la marge
 * pour le réencodage. Une vidéo légère donne des morceaux légers (moins à télécharger pour les TV).
 */
function tileBitrate(file: File, info: SourceInfo, tile: Tile, fps: number): number {
  const target = bitrateFor(tile.crop.width, tile.crop.height, fps);
  if (!info.duration || !file.size) return target;
  const share = (tile.crop.width * tile.crop.height) / Math.max(1, info.width * info.height);
  const fromSource = ((file.size * 8) / info.duration) * share * 2.5;
  return Math.round(Math.min(target, Math.max(3e6, fromSource)));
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
      quality: new Quality({ bitrate: tileBitrate(file, info, tile, fps) }),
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

/**
 * Tous les morceaux en un seul passage : la vidéo est décodée UNE fois, chaque image est
 * découpée (sans copie) et envoyée aux encodeurs des écrans, qui travaillent en parallèle.
 * Bien plus rapide que de relire la vidéo entière pour chaque écran.
 * Toutes les images de tous les morceaux portent exactement les mêmes instants.
 */
export async function encodeAllTiles(
  file: File,
  info: SourceInfo,
  parts: Tile[],
  onProgress: (p: number) => void,
  signal: AbortSignal,
): Promise<Blob[]> {
  if (typeof VideoFrame === 'undefined') throw new Error('Découpage rapide indisponible');
  const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
  const fps = Math.round(info.fps) || 30;
  const outs = parts.map(tile => {
    const output = new Output({ format: new Mp4OutputFormat({ fastStart: 'in-memory' }), target: new BufferTarget() });
    const source = new VideoSampleSource({
      codec: 'avc', // lu par toutes les TV
      bitrate: tileBitrate(file, info, tile, fps),
      keyFrameInterval: 2,
      hardwareAcceleration: 'prefer-hardware',
    });
    output.addVideoTrack(source, { frameRate: fps });
    return { tile, output, source };
  });
  try {
    const track = await input.getPrimaryVideoTrack();
    if (!track) throw new Error('Aucune image dans ce fichier');
    await Promise.all(outs.map(o => o.output.start()));
    const duration = info.duration || 1;
    for await (const sample of new VideoSampleSink(track).samples()) {
      const frame = sample.toVideoFrame();
      try {
        if (signal.aborted) throw new DOMException('Arrêté', 'AbortError');
        await Promise.all(
          outs.map(async o => {
            const { left: x, top: y, width, height } = o.tile.crop;
            const part = new VideoSample(new VideoFrame(frame, { visibleRect: { x, y, width, height } }), {
              timestamp: sample.timestamp,
              duration: sample.duration,
            });
            try {
              await o.source.add(part);
            } finally {
              part.close();
            }
          }),
        );
        onProgress(Math.min(1, (sample.timestamp + sample.duration) / duration));
      } finally {
        frame.close();
        sample.close();
      }
    }
    outs.forEach(o => o.source.close());
    await Promise.all(outs.map(o => o.output.finalize()));
    return outs.map(o => {
      const buffer = (o.output.target as BufferTarget).buffer;
      if (!buffer) throw new Error('Fichier vide');
      return new Blob([buffer], { type: 'video/mp4' });
    });
  } catch (err) {
    await Promise.all(outs.map(o => o.output.cancel().catch(() => {})));
    throw err;
  } finally {
    input.dispose?.();
  }
}
