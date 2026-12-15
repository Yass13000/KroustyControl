import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import type { User } from '@supabase/supabase-js';
import { AlertCircle, Clapperboard, House, Moon, Rocket, Stethoscope, Eye, EyeOff, Lock, LogOut, Mail, MonitorPlay, RefreshCw, Sparkles, WifiOff, X } from 'lucide-react';
import { sbAuth } from './lib/supabase';
import { clearSharedCaches, refreshLibrary, useFleetData, useNow } from './lib/data';
import { useLayer } from './lib/layers';
import { isImageUrl, isOnline } from './lib/media';
import type { GroupMode } from './lib/types';
import Broadcast from './components/Broadcast';
import Screens from './components/Screens';
import Videos from './components/Videos';
import Dashboard from './components/Dashboard';
import Maintenance from './components/Maintenance';
import { diagnose } from './lib/diagnostics';
import Splash from './components/Splash';
import PairScreen from './components/PairScreen';
import { normalizeCode } from './lib/pairingIds';
import SynkLogo from './components/SynkLogo';
import { Button, FeedbackProvider, IconButton, Input, cn, useFeedback } from './components/ui';

export type { AppScreen } from './lib/types';

type Tab = 'dashboard' | 'accueil' | 'appareils' | 'bibliotheque' | 'maintenance';

/** Raccourci d'une page vers une autre : ce qu'il faut y ouvrir en arrivant. */
interface Focus {
  /** Mur à ouvrir (Diffuser : son réglage ; Écrans : sa fiche). */
  configId?: string;
  /** Écran dont la fiche de suivi s'ouvre. */
  screenId?: string;
  /** Médias : ouvrir directement l'ajout d'un média. */
  upload?: boolean;
}

/**
 * Lien du QR code affiché sur une TV neuve : …/?tv=CODE.
 * Le code est retiré de l'adresse et gardé le temps de la connexion (il survit à l'écran de login).
 */
let pendingPairCode: string | null = (() => {
  const raw = new URLSearchParams(window.location.search).get('tv');
  if (raw === null) return null;
  window.history.replaceState(null, '', window.location.pathname);
  return normalizeCode(raw);
})();

const SPLASH_MIN_MS = 3500;
const SPLASH_FADE_MS = 550;

/**
 * Le téléphone ferme souvent l'app en arrière-plan : au retour, elle repartait de zéro
 * (animation d'ouverture, puis l'accueil). Utilisée il y a moins de 30 min, elle reprend
 * là où on était, sans animation.
 */
const RESUME_MS = 30 * 60_000;
const TABS: Tab[] = ['dashboard', 'accueil', 'appareils', 'bibliotheque', 'maintenance'];
const memory = {
  get: (k: string) => {
    try {
      return localStorage.getItem(`synk.app.${k}`);
    } catch {
      return null;
    }
  },
  set: (k: string, v: string) => {
    try {
      localStorage.setItem(`synk.app.${k}`, v);
    } catch {
      /* stockage indisponible : l'app repart simplement de l'accueil */
    }
  },
};
const resumed = Date.now() - Number(memory.get('seen') || 0) < RESUME_MS;
const savedTab = (() => {
  const t = memory.get('tab') as Tab | null;
  return resumed && t && TABS.includes(t) ? t : 'dashboard';
})();
// Dernière utilisation : notée en continu tant que l'app est à l'écran, et en la quittant.
const markSeen = () => {
  memory.set('seen', String(Date.now()));
  memory.set('scroll', String(Math.round(window.scrollY)));
};
const savedScroll = resumed ? Number(memory.get('scroll')) || 0 : 0;
markSeen();
window.setInterval(() => !document.hidden && markSeen(), 20_000);
document.addEventListener('visibilitychange', markSeen);
window.addEventListener('pagehide', markSeen);

export default function App() {
  return (
    <FeedbackProvider>
      <Root />
    </FeedbackProvider>
  );
}

function Root() {
  const [currentUser, setCurrentUser] = useState<User | null>(null);
  const [authLoading, setAuthLoading] = useState(true);
  // Reprise après une fermeture par le téléphone : pas d'animation d'ouverture.
  const [minSplashDone, setMinSplashDone] = useState(resumed);
  const [splashPhase, setSplashPhase] = useState<'visible' | 'leaving' | 'gone'>(resumed ? 'gone' : 'visible');

  // Session utilisateur
  useEffect(() => {
    sbAuth.auth.getSession().then(({ data: { session } }) => {
      setCurrentUser(session?.user ?? null);
      setAuthLoading(false);
    });
    const { data } = sbAuth.auth.onAuthStateChange((_event, session) => {
      setCurrentUser(session?.user ?? null);
    });
    return () => data.subscription.unsubscribe();
  }, []);

  // Splash : durée minimale pour laisser l'animation se jouer, puis fondu.
  useEffect(() => {
    const t = setTimeout(() => setMinSplashDone(true), SPLASH_MIN_MS);
    return () => clearTimeout(t);
  }, []);

  useEffect(() => {
    if (splashPhase === 'visible' && minSplashDone && !authLoading) setSplashPhase('leaving');
  }, [minSplashDone, authLoading, splashPhase]);

  useEffect(() => {
    if (splashPhase !== 'leaving') return;
    const t = setTimeout(() => setSplashPhase('gone'), SPLASH_FADE_MS);
    return () => clearTimeout(t);
  }, [splashPhase]);

  return (
    <>
      {!authLoading && (currentUser ? <Main key={currentUser.id} user={currentUser} /> : <Login onLogged={setCurrentUser} />)}
      {splashPhase !== 'gone' && <Splash leaving={splashPhase === 'leaving'} />}
    </>
  );
}

/* ================================ CONNEXION ================================ */

function Login({ onLogged }: { onLogged: (u: User) => void }) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const handleLogin = async (e: FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setError(null);
    const { data, error } = await sbAuth.auth.signInWithPassword({ email: email.trim(), password });
    if (error) {
      setError(
        error.message === 'Invalid login credentials'
          ? 'Email ou mot de passe incorrect'
          : /fetch|network/i.test(error.message)
            ? 'Pas de connexion internet'
            : error.message,
      );
    } else if (data.user) {
      onLogged(data.user);
    }
    setLoading(false);
  };

  return (
    <div className="flex min-h-[100dvh] flex-col items-center justify-center px-4 py-10">
      <div className="w-full max-w-sm overflow-hidden rounded-[32px] border border-sand bg-white shadow-lift animate-in fade-in slide-in-from-bottom-4 duration-500">
        <div className="relative bg-brand-logo px-8 pb-9 pt-8">
          <SynkLogo variant="onBrand" className="mx-auto w-full max-w-[220px]" />
          <Wave className="absolute inset-x-0 -bottom-px h-4 w-full" fill="#ffffff" />
        </div>

        <form onSubmit={handleLogin} className="space-y-4 px-7 pb-8 pt-5">
          <div>
            <Input
              id="email"
              type="email"
              required
              autoComplete="email"
              inputMode="email"
              value={email}
              onChange={e => setEmail(e.target.value)}
              placeholder="Email"
              aria-label="Email"
              leading={<Mail className="h-4.5 w-4.5" />}
            />
          </div>

          <div>
            <div className="relative">
              <Input
                id="password"
                type={showPassword ? 'text' : 'password'}
                required
                autoComplete="current-password"
                value={password}
                onChange={e => setPassword(e.target.value)}
                placeholder="Mot de passe"
                aria-label="Mot de passe"
                className="pr-12"
                leading={<Lock className="h-4.5 w-4.5" />}
              />
              <IconButton
                label={showPassword ? 'Masquer le mot de passe' : 'Afficher le mot de passe'}
                size="sm"
                className="absolute right-2 top-1/2 -translate-y-1/2"
                onClick={() => setShowPassword(v => !v)}
              >
                {showPassword ? <EyeOff className="h-4.5 w-4.5" /> : <Eye className="h-4.5 w-4.5" />}
              </IconButton>
            </div>
          </div>

          {error && (
            <div className="flex items-center gap-2 rounded-2xl bg-red-50 px-4 py-3 text-sm font-semibold text-red-700 animate-in fade-in" role="alert">
              <AlertCircle className="h-4.5 w-4.5 flex-shrink-0" />
              {error}
            </div>
          )}

          <Button type="submit" size="lg" block loading={loading} className="mt-2">
            Connexion
          </Button>
        </form>
      </div>
    </div>
  );
}

/* ============================== APPLICATION ============================== */

export function Main({ user }: { user: User }) {
  const { confirm, toast } = useFeedback();
  const fleet = useFleetData(user);
  const now = useNow(15000);

  // Ouverture : le tableau de bord ; reprise (app fermée par le téléphone) : la page où l'on était.
  const [activeTab, setActiveTab] = useState<Tab>(savedTab);
  useEffect(() => memory.set('tab', activeTab), [activeTab]);
  // Reprise : on retrouve aussi l'endroit de la page, une fois les données arrivées.
  const pendingScroll = useRef(savedScroll);
  useEffect(() => {
    if (fleet.loading || !pendingScroll.current) return;
    const y = pendingScroll.current;
    pendingScroll.current = 0;
    requestAnimationFrame(() => window.scrollTo({ top: y }));
  }, [fleet.loading]);
  // Ce que la page d'arrivée doit ouvrir (raccourcis entre pages) ; vidé à chaque changement d'onglet.
  const [focus, setFocus] = useState<Focus | null>(null);
  const go = (tab: Tab, target: Focus | null = null) => {
    setFocus(target);
    setActiveTab(tab);
  };
  const newVersion = useNewVersion();
  const [refreshing, setRefreshing] = useState(false);
  // Connexion d'une TV : code lu dans le QR code, ou '' pour le saisir ; null = fermé.
  const [pairCode, setPairCode] = useState<string | null>(() => {
    const code = pendingPairCode;
    pendingPairCode = null;
    return code;
  });
  const displayName = (() => {
    const base = (user.email || '').split('@')[0].split(/[._-]/)[0].replace(/\d+$/, '');
    return base ? base.charAt(0).toUpperCase() + base.slice(1) : '';
  })();

  // État conservé entre les onglets (saisies du module de diffusion).
  const [attributionInputs, setAttributionInputs] = useState<Record<string, string>>({});
  const [groupModes, setGroupModes] = useState<Record<string, GroupMode>>({});
  const [playingVideoSrc, setPlayingVideoSrc] = useState<string | null>(null);

  useEffect(() => {
    window.scrollTo({ top: 0 });
  }, [activeTab]);

  // Bouton « Retour » du téléphone : d'un onglet, on revient à l'accueil (au lieu de quitter l'app).
  useLayer(activeTab !== 'dashboard', () => setActiveTab('dashboard'), { escape: false, lock: false });

  const totalScreens = fleet.screens.length;
  // Pastille rouge sur l'onglet Maintenance quand un problème critique est détecté (hors test des vidéos).
  const criticalCount = fleet.isSuperAdmin
    ? diagnose({ screens: fleet.screens, configurations: fleet.configurations, groups: fleet.groups, videos: [], media: {}, now }).filter(i => i.severity === 'critical').length
    : 0;
  // Un compte non admin ne doit jamais rester sur l'onglet Maintenance.
  const tab: Tab = activeTab === 'maintenance' && !fleet.isSuperAdmin ? 'appareils' : activeTab;
  const onlineScreens = fleet.screens.filter(s => isOnline(s.last_ping, now) && s.power_state !== 'sleep').length;
  const sleepingScreens = fleet.screens.filter(s => isOnline(s.last_ping, now) && s.power_state === 'sleep').length;

  const handleLogout = async () => {
    const ok = await confirm({ title: 'Se déconnecter ?', confirmLabel: 'Déconnexion' });
    if (ok) {
      await sbAuth.auth.signOut();
      clearSharedCaches();
    }
  };

  /** Recharge toutes les données sans relancer l'app (écrans, restaurants, médias). */
  const refreshAll = async () => {
    if (refreshing) return;
    setRefreshing(true);
    try {
      await Promise.all([fleet.refresh(), refreshLibrary()]);
      toast('Données à jour');
    } finally {
      setRefreshing(false);
    }
  };

  /** Relance l'app sur sa dernière version (vide aussi les anciens caches). */
  const reloadApp = async () => {
    try {
      if ('serviceWorker' in navigator) {
        const regs = await navigator.serviceWorker.getRegistrations();
        await Promise.all(regs.map(r => r.unregister()));
      }
      if ('caches' in window) {
        const keys = await caches.keys();
        await Promise.all(keys.map(k => caches.delete(k)));
      }
    } finally {
      window.location.reload();
    }
  };

  return (
    <div className="relative flex min-h-[100dvh] flex-col">
      {/* En-tête compact : logo à gauche, état et déconnexion à droite, sur une seule ligne */}
      <header className="relative z-10 flex-shrink-0 bg-brand-logo px-4 pb-3 pt-[max(0.75rem,env(safe-area-inset-top))]">
        <div className="mx-auto flex max-w-md items-center gap-3 md:max-w-4xl xl:max-w-6xl">
          <SynkLogo variant="onBrand" className="w-[104px] flex-shrink-0 md:w-[132px]" />

          <div className="ml-auto inline-flex items-center gap-2.5 rounded-full bg-black/15 px-3 py-1.5 text-[13px] font-bold tabular-nums text-white">
            <span className="inline-flex items-center gap-1.5" title="Écrans en ligne">
              <span className={cn('h-2 w-2 rounded-full', onlineScreens > 0 ? 'bg-emerald-300 pulse-online' : 'bg-white/50')} />
              {onlineScreens + sleepingScreens}/{totalScreens}
              <span className="font-semibold text-white/80">en ligne</span>
            </span>
            {sleepingScreens > 0 && (
              <span className="inline-flex items-center gap-1" title="En veille">
                <Moon className="h-3.5 w-3.5 text-white/85" />
                {sleepingScreens}
              </span>
            )}

          </div>

          <button
            type="button"
            onClick={handleLogout}
            aria-label="Se déconnecter"
            title="Se déconnecter"
            className="inline-flex h-9 w-9 flex-shrink-0 items-center justify-center rounded-full bg-black/15 text-white transition hover:bg-black/25 active:scale-95"
          >
            <LogOut className="h-4 w-4" />
          </button>
        </div>

        <Wave className="pointer-events-none absolute inset-x-0 bottom-0 h-4 w-full translate-y-[99%]" />
      </header>

      <main className="mx-auto w-full max-w-md flex-1 px-4 pb-36 pt-7 md:max-w-4xl xl:max-w-6xl">
        {/* Nouvelle version en ligne : un toucher pour la charger (l'app installée reste sinon sur l'ancienne). */}
        {newVersion && (
          <button
            type="button"
            onClick={reloadApp}
            className="mb-4 flex w-full items-center gap-3 rounded-2xl bg-ink px-4 py-3 text-left text-sm font-bold text-white shadow-lift transition active:scale-[0.99]"
          >
            <Sparkles className="h-5 w-5 flex-shrink-0 text-brand-200" />
            <span className="min-w-0 flex-1">Nouvelle version disponible</span>
            <span className="rounded-full bg-white px-3 py-1 text-xs font-extrabold text-ink">Mettre à jour</span>
          </button>
        )}

        {/* Chargement en échec : on le dit, au lieu d'afficher des listes vides ou figées. */}
        {fleet.error && (
          <div role="alert" className="mb-4 flex items-center gap-3 rounded-2xl border border-red-200 bg-red-50 px-4 py-3 text-sm font-semibold text-red-700">
            <WifiOff className="h-5 w-5 flex-shrink-0" />
            <span className="min-w-0 flex-1">Connexion impossible · les données ne sont pas à jour</span>
            <Button size="sm" variant="secondary" loading={refreshing} onClick={refreshAll}>
              Réessayer
            </Button>
          </div>
        )}

        <div key={activeTab} className="animate-in fade-in slide-in-from-bottom-2 duration-300">
          {tab === 'dashboard' && (
            <Dashboard
              displayName={displayName}
              groups={fleet.groups}
              configurations={fleet.configurations}
              screens={fleet.screens}
              isSuperAdmin={fleet.isSuperAdmin}
              loading={fleet.loading}
              now={now}
              criticalCount={criticalCount}
              onOpenWall={id => go('accueil', { configId: id })}
              onOpenScreen={fleet.isSuperAdmin ? id => go('maintenance', { screenId: id }) : undefined}
              onUpload={() => go('bibliotheque', { upload: true })}
              onPair={() => setPairCode('')}
              onNavigate={t => go(t)}
            />
          )}

          {tab === 'accueil' && (
            <Broadcast
              focusConfigId={focus?.configId ?? null}
              groups={fleet.groups}
              configurations={fleet.configurations}
              screens={fleet.screens}
              isSuperAdmin={fleet.isSuperAdmin}
              loading={fleet.loading}
              now={now}
              onSaved={fleet.refresh}
              onOpenWall={id => go('appareils', { configId: id })}
              attributionInputs={attributionInputs}
              setAttributionInputs={setAttributionInputs}
              groupModes={groupModes}
              setGroupModes={setGroupModes}
            />
          )}

          {tab === 'appareils' && (
            <Screens
              focusConfigId={focus?.configId ?? null}
              groups={fleet.groups}
              configurations={fleet.configurations}
              screens={fleet.screens}
              isSuperAdmin={fleet.isSuperAdmin}
              loading={fleet.loading}
              onChanged={fleet.refresh}
              now={now}
              onPair={() => setPairCode('')}
              onBroadcast={id => go('accueil', { configId: id })}
              onOpenScreen={fleet.isSuperAdmin ? id => go('maintenance', { screenId: id }) : undefined}
              waitingCount={fleet.isSuperAdmin ? fleet.waiting.filter(w => isOnline(w.last_ping, now)).length : 0}
            />
          )}

          {tab === 'bibliotheque' && (
            <Videos
              isSuperAdmin={fleet.isSuperAdmin}
              startUpload={!!focus?.upload}
              onPlayVideo={setPlayingVideoSrc}
              screens={fleet.screens}
              configurations={fleet.configurations}
              groups={fleet.groups}
            />
          )}

          {tab === 'maintenance' && (
            <Maintenance
              focusScreenId={focus?.screenId ?? null}
              groups={fleet.groups}
              configurations={fleet.configurations}
              screens={fleet.screens}
              onChanged={fleet.refresh}
              onOpenWall={id => go('appareils', { configId: id })}
              onBroadcast={id => go('accueil', { configId: id })}
            />
          )}
        </div>

        {pairCode !== null && !fleet.loading && (
          <PairScreen
            initialCode={pairCode}
            groups={fleet.groups}
            configurations={fleet.configurations}
            screens={fleet.screens}
            waiting={fleet.waiting}
            userId={user.id}
            isSuperAdmin={fleet.isSuperAdmin}
            now={now}
            onClose={() => setPairCode(null)}
            onChanged={fleet.refresh}
          />
        )}

        <footer className="pt-10 text-center">
          <button
            type="button"
            onClick={refreshAll}
            disabled={refreshing}
            className="inline-flex h-10 items-center gap-2 rounded-full px-4 text-xs font-bold text-muted/70 transition hover:bg-sand hover:text-muted"
          >
            <RefreshCw className={cn('h-4 w-4', refreshing && 'animate-spin')} />
            Actualiser
          </button>
        </footer>
      </main>

      <nav
        className="fixed bottom-[max(1rem,env(safe-area-inset-bottom))] left-1/2 z-40 flex w-[calc(100%-2rem)] max-w-md -translate-x-1/2 items-center justify-around gap-1 rounded-full border border-line bg-white/90 p-1.5 shadow-lift backdrop-blur-xl"
        aria-label="Navigation principale"
      >
        <NavButton active={tab === 'dashboard'} onClick={() => go('dashboard')} icon={<House className="h-5 w-5" />} label="Accueil" />
        <NavButton active={tab === 'accueil'} onClick={() => go('accueil')} icon={<Rocket className="h-5 w-5" />} label="Diffuser" />
        <NavButton active={tab === 'appareils'} onClick={() => go('appareils')} icon={<MonitorPlay className="h-5 w-5" />} label="Écrans" />
        <NavButton active={tab === 'bibliotheque'} onClick={() => go('bibliotheque')} icon={<Clapperboard className="h-5 w-5" />} label="Médias" />
        {fleet.isSuperAdmin && (
          <NavButton
            active={tab === 'maintenance'}
            onClick={() => go('maintenance')}
            icon={<Stethoscope className="h-5 w-5" />}
            label="Suivi"
            alert={criticalCount > 0}
          />
        )}
      </nav>

      {playingVideoSrc && <VideoPlayer src={playingVideoSrc} onClose={() => setPlayingVideoSrc(null)} />}
    </div>
  );
}

/**
 * Nouvelle version mise en ligne ? L'app installée sur un téléphone reste ouverte des jours :
 * au retour à l'écran (au plus toutes les 15 min), on compare le fichier de l'app avec celui du site.
 */
function useNewVersion() {
  const [available, setAvailable] = useState(false);
  useEffect(() => {
    const current = document.querySelector<HTMLScriptElement>('script[type="module"][src*="/assets/"]')?.getAttribute('src');
    if (!current) return; // développement local : rien à comparer
    let last = Date.now();
    let stopped = false;
    const check = async () => {
      if (document.hidden || Date.now() - last < 15 * 60_000) return;
      last = Date.now();
      try {
        const html = await (await fetch('/', { cache: 'no-store' })).text();
        const live = html.match(/src="(\/assets\/[^"]+\.js)"/)?.[1];
        if (!stopped && live && live !== current) setAvailable(true);
      } catch {
        // hors connexion : nouvel essai au prochain retour
      }
    };
    document.addEventListener('visibilitychange', check);
    const id = window.setInterval(check, 5 * 60_000);
    return () => {
      stopped = true;
      document.removeEventListener('visibilitychange', check);
      window.clearInterval(id);
    };
  }, []);
  return available;
}

function NavButton({ active, onClick, icon, label, alert }: { active: boolean; onClick: () => void; icon: ReactNode; label: string; alert?: boolean }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-current={active ? 'page' : undefined}
      className={cn(
        'relative flex min-w-0 flex-1 flex-col items-center justify-center gap-0.5 rounded-full py-2 transition-all duration-200 active:scale-95',
        active ? 'bg-brand text-white shadow-brand' : 'text-muted hover:bg-sand hover:text-ink',
      )}
    >
      <span className="relative">
        {icon}
        {alert && <span className="absolute -right-1.5 -top-1 h-2.5 w-2.5 rounded-full bg-red-500 ring-2 ring-white" aria-label="Problèmes critiques" />}
      </span>
      <span className="max-w-full truncate px-1 text-[11px] font-extrabold tracking-wide">{label}</span>
    </button>
  );
}

function VideoPlayer({ src, onClose }: { src: string; onClose: () => void }) {
  useLayer(true, onClose);

  return (
    <div className="fixed inset-0 z-[60] flex flex-col items-center justify-center bg-black/95 p-4 backdrop-blur-md animate-in fade-in duration-200" role="dialog" aria-modal="true">
      <button
        type="button"
        onClick={onClose}
        className="absolute right-4 top-[max(1rem,env(safe-area-inset-top))] z-10 inline-flex h-11 items-center gap-2 rounded-full border border-white/15 bg-white/10 px-5 text-sm font-bold text-white backdrop-blur transition hover:bg-white/20 active:scale-95"
      >
        <X className="h-4.5 w-4.5" />
        Fermer
      </button>
      {isImageUrl(src) ? (
        <img className="max-h-[85dvh] w-full max-w-5xl rounded-2xl object-contain shadow-2xl" src={src} alt="" />
      ) : (
        <video className="max-h-[85dvh] w-full max-w-5xl rounded-2xl object-contain shadow-2xl outline-none" src={src} controls autoPlay playsInline />
      )}
    </div>
  );
}

function Wave({ className, fill }: { className?: string; fill?: string }) {
  return (
    <svg viewBox="0 0 1200 120" preserveAspectRatio="none" className={className} aria-hidden>
      {fill ? (
        <path d="M0,120 L0,60 C300,0 900,120 1200,50 L1200,120 Z" fill={fill} />
      ) : (
        <>
          <polygon points="0,0 1200,0 1200,95 0,120" fill="#b74b1b" />
          <polygon points="0,0 1200,0 1200,75 0,105" fill="#f97933" />
        </>
      )}
    </svg>
  );
}
