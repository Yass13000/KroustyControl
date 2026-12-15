import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { deleteShots, fetchShots, positionAtTarget, requestShots, type ScreenShot } from '../lib/shots';
import { errorMessage } from '../lib/data';
import { isOnline } from '../lib/media';
import { isWebPlayer, supports } from '../lib/playerRelease';
import type { AppScreen, Configuration } from '../lib/types';
import { Button, Modal, cn, useFeedback } from './ui';

type Phase = 'idle' | 'sending' | 'waiting' | 'done';

/** Combien de temps on attend les retardataires après l'instant de la capture. */
const COLLECT_MS = 25_000;

/**
 * Captures d'écran simultanées d'un restaurant : chaque TV photographie ce qu'elle affiche
 * au même instant et donne sa position de lecture, d'où l'écart de synchro de chaque mur.
 * Rien n'est gardé : les captures sont effacées à la fermeture.
 */
export default function ScreenShots({
  open,
  onClose,
  title,
  screens,
  configurations,
  now,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  screens: AppScreen[];
  configurations: Configuration[];
  now: number;
}) {
  const { toast } = useFeedback();
  const [phase, setPhase] = useState<Phase>('idle');
  const [batch, setBatch] = useState<string | null>(null);
  const [target, setTarget] = useState(0);
  const [asked, setAsked] = useState<string[]>([]);
  const [shots, setShots] = useState<ScreenShot[]>([]);
  const [clock, setClock] = useState(Date.now());
  const [zoom, setZoom] = useState<ScreenShot | null>(null);
  const batchRef = useRef<string | null>(null);

  // Pourquoi un écran ne peut pas être capturé (null = il peut).
  const reasonOf = useCallback(
    (s: AppScreen) => {
      if (isWebPlayer(s)) return 'Lecteur web';
      if (!supports(s, 'shot')) return 'Lecteur 1.18 requis';
      if (!isOnline(s.last_ping, now)) return 'Hors ligne';
      if (s.power_state === 'sleep') return 'En veille';
      return null;
    },
    [now],
  );
  const capable = screens.filter(s => !reasonOf(s));

  const start = async () => {
    if (!capable.length) return;
    setPhase('sending');
    setShots([]);
    try {
      if (batchRef.current) deleteShots(batchRef.current).catch(() => undefined);
      const r = await requestShots(capable.map(s => s.id));
      batchRef.current = r.batch;
      setBatch(r.batch);
      setTarget(r.target);
      setAsked(capable.map(s => s.id));
      setPhase('waiting');
    } catch (err) {
      setPhase('idle');
      toast(errorMessage(err), 'error');
    }
  };

  // Horloge du compte à rebours, puis relève des captures toutes les 2 s.
  useEffect(() => {
    if (phase !== 'waiting' || !batch) return;
    const t = setInterval(async () => {
      const n = Date.now();
      setClock(n);
      if (n < target + 1500) return;
      try {
        const got = await fetchShots(batch);
        setShots(got);
        if (got.length >= asked.length || n > target + COLLECT_MS) setPhase('done');
      } catch (err) {
        const msg = errorMessage(err);
        toast(/screen_shots/.test(msg) ? 'Migration 20261215_screen_shots.sql manquante' : msg, 'error');
        setPhase('done');
      }
    }, 1000);
    return () => clearInterval(t);
  }, [phase, batch, target, asked.length, toast]);

  // Fermeture : les captures sont effacées tout de suite.
  const close = () => {
    const b = batchRef.current;
    batchRef.current = null;
    deleteShots(b).catch(() => undefined);
    setPhase('idle');
    setBatch(null);
    setShots([]);
    setAsked([]);
    setZoom(null);
    onClose();
  };

  // Ménage si la page se ferme sans passer par le bouton.
  useEffect(() => {
    const leave = () => batchRef.current && deleteShots(batchRef.current).catch(() => undefined);
    window.addEventListener('pagehide', leave);
    return () => window.removeEventListener('pagehide', leave);
  }, []);

  // Regroupement par mur, écrans placés comme sur le mur.
  const walls = useMemo(() => {
    const byConfig = new Map<string, AppScreen[]>();
    screens.forEach(s => {
      const k = s.configuration_id || '';
      byConfig.set(k, [...(byConfig.get(k) || []), s]);
    });
    return [...byConfig.entries()]
      .map(([id, list]) => {
        const name = configurations.find(c => c.id === id)?.name || 'Sans mur';
        const cols = Math.max(1, ...list.map(s => s.total_cols || 1));
        const rows = Math.max(1, ...list.map(s => s.total_rows || 1));
        const sorted = [...list].sort((a, b) => a.pos_y - b.pos_y || a.pos_x - b.pos_x || a.id.localeCompare(b.id));
        return { id, name, cols, rows, screens: sorted, isWall: list.length > 1 && cols * rows > 1 };
      })
      .sort((a, b) => a.name.localeCompare(b.name, 'fr'));
  }, [screens, configurations]);

  const shotOf = (id: string) => shots.find(s => s.screen_id === id);

  /** Écart de chaque écran avec le premier écran du mur (celui qui mène la synchro). */
  const gapsOf = (list: AppScreen[]) => {
    const got = list.map(s => shotOf(s.id)).filter((s): s is ScreenShot => !!s && positionAtTarget(s) != null);
    const ref = got.find(s => s.master) || got[0];
    const map = new Map<string, number | 'other'>();
    if (!ref || got.length < 2) return map;
    const refPos = positionAtTarget(ref)!;
    got.forEach(s => {
      if (s === ref) return;
      if (s.item_index !== ref.item_index) map.set(s.screen_id, 'other');
      else map.set(s.screen_id, Math.round(positionAtTarget(s)! - refPos));
    });
    map.set(ref.screen_id, 0);
    return map;
  };

  const remaining = Math.max(0, Math.ceil((target - clock) / 1000));
  const subtitle =
    phase === 'waiting'
      ? remaining > 0
        ? `Capture dans ${remaining} s`
        : `Réception ${shots.length}/${asked.length}`
      : phase === 'done'
        ? `${shots.filter(s => s.image).length}/${asked.length} reçues · effacées à la fermeture`
        : title;

  return (
    <Modal
      open={open}
      onClose={close}
      title="Captures"
      subtitle={subtitle}
      size="lg"
      footer={
        <div className="flex gap-2">
          <Button variant="secondary" block size="lg" onClick={close}>
            Fermer
          </Button>
          <Button block size="lg" loading={phase === 'sending' || phase === 'waiting'} disabled={!capable.length} onClick={start}>
            {phase === 'done' ? 'Recommencer' : 'Capturer'}
          </Button>
        </div>
      }
    >
      <div className="space-y-5">
        {walls.map(w => {
          const gaps = gapsOf(w.screens);
          const nums = [...gaps.values()].filter((g): g is number => typeof g === 'number');
          const spread = nums.length > 1 ? Math.max(...nums) - Math.min(...nums) : null;
          return (
            <section key={w.id || 'none'} className="space-y-2">
              <header className="flex items-baseline gap-2 px-1">
                <h3 className="min-w-0 flex-1 truncate text-[15px] font-extrabold text-ink">{w.name}</h3>
                {w.isWall && spread !== null && (
                  <span className="flex items-center gap-1.5 text-sm tabular-nums text-muted">
                    <span className={cn('h-2 w-2 rounded-full', tone(spread))} />
                    Écart {spread} ms
                  </span>
                )}
                {w.isWall && [...gaps.values()].includes('other') && <span className="text-sm text-amber-700">Médias différents</span>}
              </header>
              <div
                className="grid gap-1 rounded-2xl bg-[#0B0B0D] p-1"
                style={w.isWall ? { gridTemplateColumns: `repeat(${w.cols}, minmax(0, 1fr))` } : { gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))' }}
              >
                {w.screens.map(s => {
                  const shot = shotOf(s.id);
                  const why = reasonOf(s);
                  const gap = gaps.get(s.id);
                  const label = shot?.note
                    ? NOTE[shot.note] || shot.note
                    : why || (phase === 'waiting' ? (remaining > 0 ? 'En attente' : 'Réception') : phase === 'done' && asked.includes(s.id) ? 'Pas de réponse' : '');
                  return (
                    <figure
                      key={s.id}
                      className="min-w-0"
                      style={w.isWall ? { gridColumnStart: (s.pos_x || 0) + 1, gridRowStart: (s.pos_y || 0) + 1 } : undefined}
                    >
                      {shot?.image ? (
                        <button type="button" className="block w-full" onClick={() => setZoom(shot)}>
                          <img src={shot.image} alt={s.id} className="block w-full rounded-lg" />
                        </button>
                      ) : (
                        <div className="flex aspect-video items-center justify-center rounded-lg bg-[#161619] px-2 text-center text-xs text-[#9C9CA3]">{label}</div>
                      )}
                      <figcaption className="flex items-center gap-1.5 px-1 pb-1 pt-1.5 text-xs">
                        <span className="min-w-0 flex-1 truncate font-semibold text-[#F4F4F6]">{s.id}</span>
                        {gap === 'other' && <span className="text-[#FFB224]">Autre média</span>}
                        {typeof gap === 'number' && w.isWall && (
                          <span className="tabular-nums text-[#9C9CA3]">{gap === 0 ? 'Référence' : `${gap > 0 ? '+' : '−'}${Math.abs(gap)} ms`}</span>
                        )}
                        {shot && shot.image && shot.playing === false && <span className="text-[#FFB224]">À l’arrêt</span>}
                      </figcaption>
                    </figure>
                  );
                })}
              </div>
            </section>
          );
        })}
        {phase === 'idle' && (
          <p className="px-1 text-sm text-muted">
            {capable.length
              ? `${capable.length} écran${capable.length > 1 ? 's' : ''} · capture au même instant, sous 1 min`
              : 'Aucun écran disponible'}
          </p>
        )}
      </div>

      {/* Agrandissement d'une capture */}
      <Modal open={!!zoom} onClose={() => setZoom(null)} title={zoom?.screen_id} size="lg" z="z-[60]">
        {zoom?.image && <img src={zoom.image} alt={zoom.screen_id} className="w-full rounded-xl" />}
      </Modal>
    </Modal>
  );
}

const NOTE: Record<string, string> = { veille: 'En veille', 'en retard': 'Reçue trop tard', 'capture impossible': 'Capture impossible' };

/** Écart de synchro : une image (40 ms) passe inaperçue, au-delà de 100 ms ça se voit. */
const tone = (ms: number) => (ms <= 40 ? 'bg-emerald-500' : ms <= 100 ? 'bg-amber-500' : 'bg-red-500');
