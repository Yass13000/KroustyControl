// Page d'essai : découpage d'une vidéo de mur, un fichier par écran (essai local avant intégration).
import React, { useEffect, useRef, useState } from 'react';
import ReactDOM from 'react-dom/client';
import '../index.css';
import { bitrateFor, encodeAllTiles, encodeTile, readSource, tiles, type SourceInfo, type TileResult } from '../lib/split';

const mb = (n: number) => `${(n / 1e6).toFixed(n >= 1e7 ? 0 : 1)} Mo`;
const sec = (n: number) => (n >= 60 ? `${Math.floor(n / 60)} min ${Math.round(n % 60)} s` : `${Math.round(n)} s`);

function Choice({ value, options, onChange }: { value: number; options: number[]; onChange: (v: number) => void }) {
  return (
    <div className="flex gap-1 rounded-full bg-[#202024] p-1">
      {options.map((o) => (
        <button
          key={o}
          onClick={() => onChange(o)}
          className={`h-10 min-w-10 rounded-full px-3 text-[16px] tabular-nums transition ${
            o === value ? 'bg-white text-black' : 'text-[#9C9CA3]'
          }`}
        >
          {o}
        </button>
      ))}
    </div>
  );
}

function App() {
  const [file, setFile] = useState<File | null>(null);
  const [info, setInfo] = useState<SourceInfo | null>(null);
  const [cols, setCols] = useState(2);
  const [rows, setRows] = useState(2);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<number[]>([]);
  const [results, setResults] = useState<TileResult[]>([]);
  // Essai : un seul passage (vidéo lue une fois, écrans en parallèle) ou écran par écran.
  const [onePass, setOnePass] = useState(true);
  const [error, setError] = useState('');
  const [total, setTotal] = useState(0);
  const cancelRef = useRef<{ cancel?: () => Promise<void> }>({});
  const stopRef = useRef(false);
  const videos = useRef<(HTMLVideoElement | null)[]>([]);

  const pick = async (f: File | undefined) => {
    if (!f) return;
    setFile(f);
    setInfo(null);
    setResults([]);
    setError('');
    try {
      setInfo(await readSource(f));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const run = async () => {
    if (!file || !info) return;
    const list = tiles(info, cols, rows);
    setBusy(true);
    setError('');
    setResults([]);
    setProgress(list.map(() => 0));
    stopRef.current = false;
    // L'écran du téléphone ne doit pas s'éteindre pendant le découpage.
    let lock: WakeLockSentinel | null = null;
    try {
      lock = (await navigator.wakeLock?.request('screen')) ?? null;
    } catch {
      /* pas grave */
    }
    const started = performance.now();
    const done: TileResult[] = [];
    try {
      if (onePass) {
        const ctrl = new AbortController();
        cancelRef.current.cancel = async () => ctrl.abort();
        const blobs = await encodeAllTiles(file, info, list, (p) => setProgress(list.map(() => p)), ctrl.signal);
        const secs = (performance.now() - started) / 1000;
        done.push(...list.map((t, i) => ({ ...t, blob: blobs[i], seconds: secs })));
        setResults([...done]);
      }
      // Un morceau après l'autre : un téléphone n'a qu'un nombre limité d'encodeurs vidéo.
      for (const t of onePass ? [] : list) {
        if (stopRef.current) break;
        const r = await encodeTile(
          file,
          info,
          t,
          (p) => setProgress((prev) => prev.map((v, i) => (i === t.index ? p : v))),
          cancelRef.current,
        );
        done.push(r);
        setResults([...done]);
      }
      setTotal((performance.now() - started) / 1000);
    } catch (e) {
      if (!stopRef.current) setError(e instanceof Error ? e.message : String(e));
    } finally {
      lock?.release().catch(() => {});
      setBusy(false);
    }
  };

  const stop = async () => {
    stopRef.current = true;
    await cancelRef.current.cancel?.();
  };

  const playAll = () => {
    const vs = videos.current.filter(Boolean) as HTMLVideoElement[];
    vs.forEach((v) => {
      v.pause();
      v.currentTime = 0;
    });
    vs.forEach((v) => v.play().catch(() => {}));
  };

  // Essai local : ?src=/_essai/video.mp4 charge une vidéo servie par le serveur local.
  useEffect(() => {
    const src = new URLSearchParams(location.search).get('src');
    if (!src) return;
    fetch(src)
      .then((r) => r.blob())
      .then((b) => pick(new File([b], src.split('/').pop() || 'video.mp4', { type: 'video/mp4' })));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const tileList = info ? tiles(info, cols, rows) : [];
  const t0 = tileList[0];
  const ok = results.length === tileList.length && results.length > 0;

  return (
    <div className="min-h-screen bg-[#0B0B0D] px-5 pb-16 pt-10 text-[#F4F4F6]" style={{ fontFamily: 'Helvetica, Arial, sans-serif' }}>
      <div className="mx-auto max-w-[720px]">
        <h1 className="text-[34px] font-extrabold tracking-[-0.025em]">Découpage</h1>

        <div className="mt-6 rounded-[22px] bg-[#161619]">
          <label className="flex min-h-[72px] cursor-pointer items-center justify-between px-5">
            <span className="text-[18px] font-medium">Vidéo</span>
            <span className="truncate pl-4 text-[16px] text-[#9C9CA3]">{file ? file.name : 'Choisir'}</span>
            <input type="file" accept="video/*" className="hidden" disabled={busy} onChange={(e) => pick(e.target.files?.[0])} />
          </label>
          {info && (
            <div className="flex min-h-[72px] items-center justify-between border-t border-white/[0.07] px-5">
              <span className="text-[18px] font-medium">Original</span>
              <span className="text-[16px] tabular-nums text-[#9C9CA3]">
                {info.width} × {info.height} · {info.fps} i/s · {sec(info.duration)}
              </span>
            </div>
          )}
          <div className="flex min-h-[72px] items-center justify-between border-t border-white/[0.07] px-5">
            <span className="text-[18px] font-medium">Colonnes</span>
            <Choice value={cols} options={[1, 2, 3, 4]} onChange={setCols} />
          </div>
          <div className="flex min-h-[72px] items-center justify-between border-t border-white/[0.07] px-5">
            <span className="text-[18px] font-medium">Lignes</span>
            <Choice value={rows} options={[1, 2, 3]} onChange={setRows} />
          </div>
          {t0 && (
            <div className="flex min-h-[72px] items-center justify-between border-t border-white/[0.07] px-5">
              <span className="text-[18px] font-medium">Par écran</span>
              <span className="text-[16px] tabular-nums text-[#9C9CA3]">
                {t0.crop.width} × {t0.crop.height} · {Math.round(bitrateFor(t0.crop.width, t0.crop.height, Math.round(info!.fps)) / 1e6)} Mbit/s
              </span>
            </div>
          )}
          <div className="flex min-h-[72px] items-center justify-between border-t border-white/[0.07] px-5">
            <span className="text-[18px] font-medium">Mode</span>
            <div className="flex gap-2">
              {([['Rapide', true], ['Écran par écran', false]] as const).map(([label, v]) => (
                <button
                  key={label}
                  disabled={busy}
                  onClick={() => setOnePass(v)}
                  className={`h-10 rounded-full px-4 text-[15px] transition active:scale-[0.98] ${onePass === v ? 'bg-white text-black' : 'bg-[#202024] text-[#9C9CA3]'}`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>
        </div>

        <div className="mt-6 flex gap-3">
          {!busy ? (
            <button
              onClick={run}
              disabled={!info || tileList.length < 2}
              className="h-14 flex-1 rounded-full bg-white text-[17px] font-semibold text-black transition active:scale-[0.98] disabled:opacity-30"
            >
              Découper
            </button>
          ) : (
            <button onClick={stop} className="h-14 flex-1 rounded-full bg-[#202024] text-[17px] font-semibold text-[#FF5A5F]">
              Arrêter
            </button>
          )}
        </div>

        {error && <p className="mt-4 text-[16px] text-[#FF5A5F]">{error}</p>}

        {progress.length > 0 && (
          <div className="mt-6 rounded-[22px] bg-[#161619]">
            {tileList.map((t, i) => {
              const r = results.find((x) => x.index === t.index);
              return (
                <div key={i} className={`flex min-h-[72px] items-center justify-between px-5 ${i ? 'border-t border-white/[0.07]' : ''}`}>
                  <span className="text-[18px] font-medium">Écran {t.index + 1}</span>
                  {r ? (
                    <a
                      href={URL.createObjectURL(r.blob)}
                      download={`${(file?.name ?? 'video').replace(/\.[^.]+$/, '')}-ecran-${t.index + 1}.mp4`}
                      className="text-[16px] tabular-nums text-[#2BD67B]"
                    >
                      {mb(r.blob.size)} · {sec(r.seconds)}
                    </a>
                  ) : (
                    <span className="text-[16px] tabular-nums text-[#9C9CA3]">{Math.round((progress[i] ?? 0) * 100)} %</span>
                  )}
                </div>
              );
            })}
          </div>
        )}

        {ok && (
          <>
            <div className="mt-8 flex items-center justify-between">
              <h2 className="text-[22px] font-bold tracking-[-0.015em]">Aperçu du mur</h2>
              <span className="text-[13px] font-medium text-[#64646B]">{sec(total)}</span>
            </div>
            <div
              className="mt-4 grid gap-[3px] overflow-hidden rounded-[12px] bg-black"
              style={{ gridTemplateColumns: `repeat(${cols}, 1fr)` }}
            >
              {results.map((r, i) => (
                <video
                  key={r.index}
                  ref={(el) => (videos.current[i] = el)}
                  src={URL.createObjectURL(r.blob)}
                  muted
                  playsInline
                  loop
                  className="block w-full"
                />
              ))}
            </div>
            <button
              onClick={playAll}
              className="mt-4 h-14 w-full rounded-full bg-[#202024] text-[17px] font-semibold transition active:scale-[0.98]"
            >
              Lire ensemble
            </button>
          </>
        )}
      </div>
    </div>
  );
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
