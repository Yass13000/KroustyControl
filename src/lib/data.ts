import { useCallback, useEffect, useRef, useState, useMemo } from 'react';
import type { RealtimeChannel, User } from '@supabase/supabase-js';
import { sbClient } from './supabase';
import { analyzeVideo, readCache, writeCache, type VideoAnalysis } from './videoAnalysis';
import { isPairingId, isPairingRow } from './pairingIds';
import { isImageUrl } from './media';
import type { Album, AppScreen, Configuration, Group, Profile, ScreenCommand, ScreenEvent, VideoFile } from './types';

/* ------------------------------ Économie de requêtes ------------------------------ */

const SHARED_TTL_MS = 10 * 60_000;

/**
 * Donnée partagée entre tous les onglets : un seul chargement, gardée 10 min,
 * rechargée à la demande (`load(true)`) ou modifiée localement (`update`).
 */
function createShared<T>(loader: () => Promise<T>, fallback?: T) {
  let value: T | undefined;
  let at = 0;
  let pending: Promise<T | undefined> | null = null;
  const subs = new Set<(v: T | undefined) => void>();
  const emit = () => subs.forEach(f => f(value));
  return {
    get: () => value,
    subscribe(f: (v: T | undefined) => void) {
      subs.add(f);
      return () => {
        subs.delete(f);
      };
    },
    load(force = false): Promise<T | undefined> {
      if (!force && value !== undefined && Date.now() - at < SHARED_TTL_MS) return Promise.resolve(value);
      if (pending) return pending;
      pending = loader()
        .then(v => {
          value = v;
          at = Date.now();
          emit();
          return v;
        })
        .catch(err => {
          // Échec (réseau…) : valeur de repli affichée, nouvel essai au prochain affichage.
          console.error('Chargement :', err);
          if (value === undefined && fallback !== undefined) {
            value = fallback;
            emit();
          }
          return value;
        })
        .finally(() => {
          pending = null;
        });
      return pending;
    },
    update(f: (v: T | undefined) => T | undefined) {
      value = f(value);
      emit();
    },
    clear() {
      value = undefined;
      at = 0;
    },
  };
}
type Shared<T> = ReturnType<typeof createShared<T>>;

function useShared<T>(shared: Shared<T>, enabled: boolean): T | undefined {
  const [value, setValue] = useState<T | undefined>(() => shared.get());
  useEffect(() => {
    if (!enabled) return;
    const unsubscribe = shared.subscribe(setValue);
    shared.load().then(v => setValue(v));
    return unsubscribe;
  }, [shared, enabled]);
  return value;
}

/** Données d'un autre compte : rien n'est gardé après une déconnexion. */
export function clearSharedCaches() {
  libraryCache.clear();
  eventsCache.clear();
  accountsCache.clear();
}

/**
 * Abonnement temps réel actif seulement quand l'app est à l'écran : coupé après 2 min
 * en arrière-plan (onglet oublié = aucun message compté), rétabli au retour avec un
 * seul rechargement pour rattraper ce qui a changé.
 */
function useLiveChannel(enabled: boolean, subscribe: () => RealtimeChannel, onResume: () => void) {
  const subscribeRef = useRef(subscribe);
  subscribeRef.current = subscribe;
  const resumeRef = useRef(onResume);
  resumeRef.current = onResume;

  useEffect(() => {
    if (!enabled) return;
    let channel: RealtimeChannel | null = document.hidden ? null : subscribeRef.current();
    let pause: ReturnType<typeof setTimeout> | undefined;
    const onVisibility = () => {
      if (document.hidden) {
        pause = setTimeout(() => {
          if (channel) sbClient.removeChannel(channel);
          channel = null;
        }, 2 * 60_000);
      } else {
        clearTimeout(pause);
        if (!channel) {
          resumeRef.current();
          channel = subscribeRef.current();
        }
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      clearTimeout(pause);
      if (channel) sbClient.removeChannel(channel);
    };
  }, [enabled]);
}

/** Supabase ne lève pas d'exception : on transforme `{ error }` en erreur. */
export function must<T extends { error: unknown }>(res: T): T {
  if (res.error) throw res.error;
  return res;
}

/** Exécute plusieurs requêtes et échoue si l'une d'elles a renvoyé une erreur. */
export async function mustAll(queries: PromiseLike<{ error: unknown }>[]) {
  const results = await Promise.all(queries);
  const failed = results.find(r => r.error);
  if (failed) throw failed.error;
  return results;
}

export const errorMessage = (err: unknown) => {
  if (!err) return 'Erreur inconnue';
  if (typeof err === 'string') return err;
  if (typeof err === 'object' && 'message' in err) return String((err as { message: unknown }).message);
  return 'Erreur inconnue';
};

/** Ancien emplacement du rôle (métadonnées) : sert de secours tant que la table profiles n'existe pas. */
const isLegacySuperAdmin = (user: User | null | undefined) =>
  user?.app_metadata?.role === 'super_admin' || user?.user_metadata?.role === 'super_admin';

export type Role = 'admin' | 'user';

/**
 * Rôle du compte, lu dans la table `profiles` (admin = accès à tous les restaurants).
 * Mis à jour en temps réel si un admin change le rôle. `null` tant qu'il n'est pas connu.
 */
export function useRole(user: User | null): Role | null {
  const [role, setRole] = useState<Role | null>(null);
  const userId = user?.id;
  const legacyAdmin = isLegacySuperAdmin(user);

  useEffect(() => {
    if (!userId) {
      setRole(null);
      return;
    }
    let cancelled = false;
    const fallback: Role = legacyAdmin ? 'admin' : 'user';

    sbClient
      .from('profiles')
      .select('role')
      .eq('id', userId)
      .maybeSingle()
      .then(({ data, error }) => {
        if (cancelled) return;
        if (error || !data) {
          if (error) console.warn('Table profiles indisponible, rôle déduit des métadonnées :', error.message);
          setRole(fallback);
        } else {
          setRole(data.role === 'admin' ? 'admin' : 'user');
        }
      });

    const channel = sbClient
      .channel(`profile-${userId}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'profiles', filter: `id=eq.${userId}` }, payload => {
        const next = (payload.new as { role?: string } | null)?.role;
        if (next) setRole(next === 'admin' ? 'admin' : 'user');
      })
      .subscribe();

    return () => {
      cancelled = true;
      sbClient.removeChannel(channel);
    };
  }, [userId, legacyAdmin]);

  return role;
}

/**
 * Données du parc (restaurants, configurations, écrans) chargées UNE seule fois
 * pour toute l'app, puis tenues à jour en temps réel.
 * Les pings des écrans (last_ping) sont appliqués localement sans recharger la base.
 */
export function useFleetData(user: User | null) {
  const [groups, setGroups] = useState<Group[]>([]);
  const [configurations, setConfigurations] = useState<Configuration[]>([]);
  const [screens, setScreens] = useState<AppScreen[]>([]);
  const [loading, setLoading] = useState(true);
  /** Dernier chargement en échec (réseau coupé…) : l'app le dit au lieu d'afficher une liste vide. */
  const [error, setError] = useState<string | null>(null);

  const role = useRole(user);
  const isSuperAdmin = role === 'admin';
  // On attend de connaître le rôle avant de charger, pour ne pas charger deux fois.
  const userId = role ? user?.id : undefined;
  const screensRef = useRef<AppScreen[]>([]);
  screensRef.current = screens;

  const refresh = useCallback(async () => {
    if (!userId) return;
    try {
      let grpQuery = sbClient.from('groups').select('*').order('name', { ascending: true });
      if (!isSuperAdmin) grpQuery = grpQuery.eq('user_id', userId);
      const { data: grp } = must(await grpQuery);
      const loadedGroups = (grp || []) as Group[];

      let loadedConfigs: Configuration[] = [];
      if (isSuperAdmin) {
        const { data } = must(await sbClient.from('configurations').select('*').order('name', { ascending: true }));
        loadedConfigs = (data || []) as Configuration[];
      } else if (loadedGroups.length > 0) {
        const { data } = must(
          await sbClient
            .from('configurations')
            .select('*')
            .in('group_id', loadedGroups.map(g => g.id))
            .order('name', { ascending: true }),
        );
        loadedConfigs = (data || []) as Configuration[];
      }

      // Admin : tous les écrans (y compris non assignés).
      // Compte client : les écrans liés à son compte + ceux de ses restaurants.
      let loadedScreens: AppScreen[] = [];
      if (isSuperAdmin) {
        const { data } = must(await sbClient.from('screens_config').select('*').order('id', { ascending: true }));
        loadedScreens = (data || []) as AppScreen[];
      } else {
        const byId = new Map<string, AppScreen>();
        if (loadedConfigs.length > 0) {
          const { data } = must(
            await sbClient.from('screens_config').select('*').in('configuration_id', loadedConfigs.map(c => c.id)),
          );
          (data || []).forEach(s => byId.set(s.id, s as AppScreen));
        }
        // Colonne user_id absente tant que la migration n'est pas passée : on ignore l'erreur.
        const owned = await sbClient.from('screens_config').select('*').eq('user_id', userId);
        if (!owned.error) (owned.data || []).forEach(s => byId.set(s.id, s as AppScreen));
        loadedScreens = [...byId.values()].sort((a, b) => a.id.localeCompare(b.id));
      }

      setGroups(loadedGroups);
      setConfigurations(loadedConfigs);
      setScreens(loadedScreens);
      setError(null);
    } catch (err) {
      console.error('Chargement des données :', err);
      setError(errorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [userId, isSuperAdmin]);

  useEffect(() => {
    if (!userId) {
      setGroups([]);
      setConfigurations([]);
      setScreens([]);
      return;
    }
    refresh();
    // Réseau revenu (tunnel, Wi-Fi du restaurant…) : on recharge sans attendre un geste.
    window.addEventListener('online', refresh);
    return () => window.removeEventListener('online', refresh);
  }, [userId, refresh]);

  // Temps réel : regroupe les rafales d'événements en un seul rechargement.
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useLiveChannel(
    !!userId,
    () => {
      const scheduleRefresh = () => {
        clearTimeout(timer.current);
        timer.current = setTimeout(refresh, 300);
      };
      return sbClient
        .channel(`fleet-${userId}-${Date.now()}`)
        .on('postgres_changes', { event: '*', schema: 'public', table: 'groups' }, scheduleRefresh)
        .on('postgres_changes', { event: '*', schema: 'public', table: 'configurations' }, scheduleRefresh)
        .on('postgres_changes', { event: '*', schema: 'public', table: 'screens_config' }, payload => {
          if (payload.eventType === 'UPDATE' && payload.new) {
            const next = payload.new as AppScreen;
            const current = screensRef.current.find(s => s.id === next.id);
            // TV en attente de connexion hors de notre périmètre : son signal de vie ne nous concerne pas.
            if (!current && isPairingId(next.id)) return;
            // Écran hors de notre périmètre ou changement d'assignation → rechargement complet.
            if (!current || current.configuration_id !== next.configuration_id) {
              scheduleRefresh();
              return;
            }
            // Fusion, pas remplacement : Supabase n'envoie pas les longues valeurs inchangées
            // (playlist de nombreux médias, voyants) ; l'écran les perdait à chaque signal de vie.
            setScreens(prev => prev.map(s => (s.id === next.id ? { ...s, ...next } : s)));
            return;
          }
          scheduleRefresh();
        })
        .subscribe();
    },
    refresh,
  );

  // Les TV qui attendent d'être connectées (QR code) ne sont pas des écrans : on les sépare.
  const fleetScreens = useMemo(() => screens.filter(s => !isPairingRow(s)), [screens]);
  const waiting = useMemo(() => screens.filter(isPairingRow), [screens]);

  return { groups, configurations, screens: fleetScreens, waiting, loading, error, role, isSuperAdmin, refresh };
}

/** Liste des comptes (admin uniquement) : sert à choisir le propriétaire d'un écran ou d'un restaurant. */
const accountsCache = createShared<Profile[]>(async () => {
  const { data, error } = await sbClient.from('profiles').select('id,email,role').order('email', { ascending: true });
  if (error) {
    console.warn('Lecture des comptes impossible :', error.message);
    return [];
  }
  return (data || []) as Profile[];
});

export function useAccounts(enabled: boolean) {
  const accounts = useShared(accountsCache, enabled);
  return accounts ?? [];
}

/**
 * Journal de maintenance (table screen_events), tenu à jour en temps réel.
 * `available` vaut false tant que la migration 20261110_maintenance.sql n'est pas passée.
 */
const EVENTS_LIMIT = 500;
const eventsCache = createShared<{ events: ScreenEvent[]; available: boolean }>(async () => {
  const { data, error } = await sbClient.from('screen_events').select('*').order('created_at', { ascending: false }).limit(EVENTS_LIMIT);
  if (error) return { events: [], available: false };
  return { events: (data || []) as ScreenEvent[], available: true };
});

export function useScreenEvents(limit = EVENTS_LIMIT) {
  const state = useShared(eventsCache, true);
  // Un seul abonnement par écran affiché ; les nouveaux événements alimentent le cache partagé.
  useLiveChannel(
    state?.available === true,
    () =>
      sbClient
        .channel(`screen-events-${Date.now()}`)
        .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'screen_events' }, payload => {
          eventsCache.update(prev => (prev ? { ...prev, events: [payload.new as ScreenEvent, ...prev.events].slice(0, EVENTS_LIMIT) } : prev));
        })
        .subscribe(),
    () => eventsCache.load(true),
  );
  const events = useMemo(() => (state?.events ?? []).slice(0, limit), [state, limit]);
  return { events, available: state ? state.available : null };
}

/** Identifiant unique (UUID v4) ; `crypto.randomUUID` manque sur les iPhone d'avant iOS 15.4. */
export function uuid(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  const b = new Uint8Array(16);
  if (typeof crypto !== 'undefined' && crypto.getRandomValues) crypto.getRandomValues(b);
  else for (let i = 0; i < 16; i++) b[i] = Math.floor(Math.random() * 256);
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = Array.from(b, x => x.toString(16).padStart(2, '0'));
  return `${h.slice(0, 4).join('')}-${h.slice(4, 6).join('')}-${h.slice(6, 8).join('')}-${h.slice(8, 10).join('')}-${h.slice(10).join('')}`;
}

/** Envoie une commande à un écran : le lecteur l'exécute à son prochain relevé (≤ 1 min, 5 min en veille ; anciens lecteurs : 30 s). */
export async function sendScreenCommand(screenIds: string[], command: ScreenCommand) {
  const at = new Date().toISOString();
  await mustAll(
    screenIds.map(id =>
      sbClient.from('screens_config').update({ command, command_id: uuid(), command_at: at }).eq('id', id),
    ),
  );
}

/**
 * Analyse qualité des vidéos (en-tête MP4 uniquement), 2 à la fois, avec cache local :
 * une vidéo déjà analysée ne génère plus aucune requête.
 */
export function useVideoAnalyses(urls: string[]) {
  const [results, setResults] = useState<Record<string, VideoAnalysis>>(() => readCache());
  const [pending, setPending] = useState<Set<string>>(new Set());
  const queued = useRef(new Set<string>());
  const key = urls.join('|');

  const run = useCallback(async (list: string[], force = false) => {
    const cache0 = readCache();
    const fresh = (u: string) => {
      const c = cache0[u];
      // Analyse réussie : définitive. Échec (lien mort…) : retesté au plus une fois par jour.
      return !!c && (c.ok || (c.checkedAt !== undefined && Date.now() - c.checkedAt < 24 * 3600 * 1000));
    };
    // Les images n'ont pas d'en-tête vidéo à analyser.
    const todo = list.filter(u => u && !isImageUrl(u) && (force || (!fresh(u) && !queued.current.has(u))));
    if (todo.length === 0) return;
    todo.forEach(u => queued.current.add(u));
    setPending(prev => new Set([...prev, ...todo]));
    const queue = [...todo];
    const worker = async () => {
      while (queue.length) {
        const url = queue.shift()!;
        const result = await analyzeVideo(url);
        const cache = readCache();
        cache[url] = result.ok ? result : { ...result, checkedAt: Date.now() };
        writeCache(cache);
        setResults(prev => ({ ...prev, [url]: result }));
        setPending(prev => {
          const next = new Set(prev);
          next.delete(url);
          return next;
        });
        queued.current.delete(url);
      }
    };
    await Promise.all([worker(), worker()]);
  }, []);

  useEffect(() => {
    run(key ? key.split('|') : []);
  }, [key, run]);

  return { results, pending, reanalyze: (url: string) => run([url], true) };
}

/** Médiathèque (dossiers + vidéos). */
const libraryCache = createShared<{ albums: Album[]; videos: VideoFile[] }>(async () => {
  const [a, v] = await Promise.all([
    sbClient.from('albums').select('*').order('created_at', { ascending: true }),
    sbClient.from('videos').select('*').order('created_at', { ascending: true }),
  ]);
  must(a);
  must(v);
  return { albums: (a.data || []) as Album[], videos: (v.data || []) as VideoFile[] };
}, { albums: [], videos: [] });

/** Recharge la médiathèque pour tous les onglets (bouton « Actualiser »). */
export const refreshLibrary = () => libraryCache.load(true);

/**
 * Médiathèque partagée par tous les onglets : chargée une fois, gardée 10 min.
 * `refresh()` (après un ajout, une suppression…) recharge et met à jour tous les onglets.
 */
export function useLibrary() {
  const state = useShared(libraryCache, true);
  const refresh = useCallback(async () => {
    await libraryCache.load(true);
  }, []);
  return { albums: state?.albums ?? [], videos: state?.videos ?? [], loading: state === undefined, refresh };
}

/** Horloge qui se met à jour périodiquement (pour le statut en ligne). */
export function useNow(intervalMs = 15000) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(id);
  }, [intervalMs]);
  return now;
}
