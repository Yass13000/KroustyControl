// Moteur de diagnostic du parc : analyse les données et liste les problèmes, classés par gravité.
import { healthLights, healthOf, networkLight, onWallClock, stabilityLight } from './health';
import { isWebPlayer, screenVersionCode } from './playerRelease';
import { IMAGE_SECONDS, ONLINE_THRESHOLD_MS, isGoogleDrive, isImageUrl, isOnline, parseFormat, parsePlaylist, timeAgo, transformStorageUrl } from './media';
import type { AppScreen, Configuration, Group, ScreenEvent, VideoFile } from './types';
import { assess, wallTarget, type VideoAnalysis } from './videoAnalysis';

export type Severity = 'critical' | 'warning' | 'info';

export type IssueKind =
  | 'offline_open'
  | 'offline_closed'
  | 'never_seen'
  | 'out_of_grid'
  | 'duplicate_position'
  | 'format_mismatch'
  | 'group_mismatch'
  | 'no_video'
  | 'media_broken'
  | 'media_drive'
  | 'audio_on_slave'
  | 'player_error'
  | 'outdated_version'
  | 'empty_slots'
  | 'new_device'
  | 'stale_device'
  | 'empty_restaurant'
  | 'unstable'
  | 'command_pending'
  | 'heavy_media'
  | 'schedule_mismatch'
  | 'sleep_while_open'
  | 'awake_while_closed'
  | 'no_wake'
  | 'lit_at_night'
  | 'scheduler_down'
  | 'weak_network'
  | 'device_health'
  | 'wall_sync'
  | 'inactive_screen'
  | 'server_outage'
  | 'choppy_video';

export interface Issue {
  id: string;
  kind: IssueKind;
  severity: Severity;
  title: string;
  detail: string;
  screenId?: string;
  configId?: string;
  groupId?: string;
  /** Correction automatique possible (voir Maintenance.tsx) */
  fixable?: boolean;
  /** Mesures techniques, montrées seulement quand on ouvre l'alerte. */
  more?: string;
}

export type MediaStatus =
  | { state: 'pending' }
  | { state: 'ok'; duration: number; width: number; height: number }
  | { state: 'error' | 'timeout' };

export const SEVERITY_ORDER: Record<Severity, number> = { critical: 0, warning: 1, info: 2 };

/* ------------------------------ Horaires ------------------------------ */

const toMinutes = (t: string | null | undefined) => {
  if (!t) return null;
  const [h, m] = t.split(':').map(Number);
  return Number.isFinite(h) ? h * 60 + (m || 0) : null;
};

/** Le restaurant est-il ouvert à cet instant ? Gère les fermetures après minuit (ex. 10:30 → 01:00). */
export const isOpenAt = (group: Group | undefined, date = new Date()) => {
  const open = toMinutes(group?.open_time);
  const close = toMinutes(group?.close_time);
  if (open === null || close === null) return true;
  const now = date.getHours() * 60 + date.getMinutes();
  return open <= close ? now >= open && now < close : now >= open || now < close;
};

export const hhmm = (t: string | null | undefined) => (t ? t.slice(0, 5) : '—');

/**
 * Temps (ms) d'un intervalle passé pendant les horaires d'ouverture du restaurant (heure locale).
 * Une TV éteinte la nuit, restaurant fermé, n'est pas une panne : seul ce temps-là compte.
 */
export function openOverlapMs(group: Group | undefined, start: number, end: number) {
  if (!(end > start)) return 0;
  const open = toMinutes(group?.open_time);
  const close = toMinutes(group?.close_time);
  if (open === null || close === null) return end - start;
  let total = 0;
  const day = new Date(start);
  day.setHours(0, 0, 0, 0);
  day.setDate(day.getDate() - 1); // ouverture de la veille qui passe minuit
  while (day.getTime() < end) {
    const from = new Date(day);
    from.setHours(0, open, 0, 0);
    const to = new Date(day);
    to.setHours(0, close, 0, 0);
    if (close <= open) to.setDate(to.getDate() + 1);
    total += Math.max(0, Math.min(end, to.getTime()) - Math.max(start, from.getTime()));
    day.setDate(day.getDate() + 1);
  }
  return total;
}

/** Une coupure de moins de 2 min pendant l'ouverture ne compte pas (redémarrage, mise à jour). */
const MIN_OUTAGE_MS = 2 * 60_000;

/** Coupure entièrement hors des horaires : TV éteinte la nuit, pas une panne. */
export const isNightOutage = (e: ScreenEvent, group: Group | undefined) =>
  e.kind === 'outage' && !!e.started_at && openOverlapMs(group, new Date(e.started_at).getTime(), new Date(e.created_at).getTime()) < MIN_OUTAGE_MS;

/** Erreur du lecteur en clair (le lecteur remonte le message technique d'ExoPlayer). */
export function friendlyError(raw: string | null | undefined) {
  const msg = (raw || '').trim();
  if (!msg) return '';
  if (/DECOD|MediaCodec|RENDERER/i.test(msg)) return 'La TV n’arrive pas à décoder la vidéo (souvent trop lourde pour elle)';
  if (/ERROR_CODE_IO|HTTP|network|Unable to connect|timeout|UnknownHost/i.test(msg)) return 'Média impossible à télécharger';
  if (/PARSING|MALFORMED|UNSUPPORTED|CONTAINER|BEHIND_LIVE/i.test(msg)) return 'Fichier illisible ou abîmé';
  if (/out ?of ?memory|OOM/i.test(msg)) return 'Mémoire de la TV saturée';
  return msg.length > 110 ? `${msg.slice(0, 110)}…` : msg;
}

/** Que faire, en une phrase, pour chaque type de problème. */
export const ADVICE: Record<IssueKind, string> = {
  offline_open: 'Vérifier que la TV est allumée et branchée, et que le Wi-Fi du restaurant fonctionne.',
  offline_closed: 'Normal si la TV est éteinte la nuit. Sinon, vérifier à l’ouverture.',
  never_seen: 'Allumer la TV et ouvrir SYNK.',
  out_of_grid: 'Agrandir le format du mur, ou retirer l’écran.',
  duplicate_position: 'Ouvrir le mur et déplacer l’un des deux écrans.',
  format_mismatch: 'Toucher « Synchroniser ».',
  group_mismatch: 'Toucher « Réaligner ».',
  no_video: 'Choisir une playlist dans Diffuser : sans média, l’écran reste noir.',
  media_broken: 'Le lien ne répond plus : remplacer ce média dans Diffuser.',
  media_drive: 'Préférer un envoi direct depuis Médias (plus fiable que Google Drive).',
  audio_on_slave: 'Toucher « Couper » : seul l’écran principal doit jouer le son.',
  player_error: 'Redémarrer le lecteur. Si l’erreur revient, alléger le média (Médias → contrôle qualité).',
  outdated_version: 'Mettre à jour depuis l’onglet Lecteurs (les anciens lecteurs : par clé USB).',
  empty_slots: 'Connecter une TV à la place vide, ou réduire le format du mur.',
  new_device: 'L’ajouter à un mur depuis Écrans.',
  stale_device: 'Supprimer l’appareil s’il n’est plus utilisé.',
  empty_restaurant: 'Connecter une TV à ce restaurant, ou le supprimer.',
  unstable: 'Rapprocher la box, passer en Wi-Fi 5 GHz ou brancher un câble réseau.',
  command_pending: 'La TV ne l’a pas reçue : vérifier qu’elle est en ligne, ou annuler la commande.',
  heavy_media: 'Ré-exporter la vidéo plus légère (Médias → contrôle qualité → commande conseillée).',
  schedule_mismatch: 'Toucher « Appliquer » pour donner aux écrans les horaires du restaurant.',
  sleep_while_open: 'Vérifier les horaires du restaurant et de l’écran.',
  awake_while_closed: 'Rien à faire : l’écran passera en veille au prochain contrôle.',
  no_wake: 'Allumer la TV à la main. Si ça se répète, signaler l’écran pour un réglage de la nuit.',
  lit_at_night: 'Ouvrir l’écran, toucher « Autoriser » dans « La nuit », puis « Activer » sur la TV.',
  scheduler_down: 'La programmation ne tourne plus : vérifier la tâche pg_cron dans Supabase.',
  weak_network: 'Rapprocher la box, passer en Wi-Fi 5 GHz ou brancher un câble réseau.',
  device_health: 'Vider le cache de la TV, ou l’aérer si elle chauffe.',
  wall_sync: 'Les écrans du mur doivent être sur le même réseau (même box, même Wi-Fi).',
  inactive_screen: 'Rallumer la TV si elle sert encore, sinon la retirer de son mur.',
  choppy_video: 'La TV n’arrive pas à suivre la vidéo : l’exporter en 1080p ou avec un débit plus faible. Une vidéo à 24 images/s s’affiche aussi plus régulièrement en 30 images/s.',
  server_outage: 'Rien à faire sur place : toutes les TV ont perdu le serveur en même temps, puis l’ont retrouvé.',
};

/* ------------------------------ Pannes du serveur ------------------------------ */

/** Écart toléré entre les écrans d'une même panne du serveur (début et fin). */
const SERVER_WINDOW_MS = 5 * 60_000;

/**
 * Coupures dues au serveur, pas aux TV : au moins 3 écrans de 2 restaurants différents qui décrochent
 * et reviennent à la même minute (5 min près). Elles sont retirées du journal et remplacées par
 * une seule ligne « panne du serveur » (screen_id vide, message `server:<nombre d'écrans>`).
 */
export function withoutServerOutages(events: ScreenEvent[], groupIdOf: (screenId: string) => string | undefined) {
  const outages = events.filter(e => e.kind === 'outage' && e.started_at).sort((a, b) => +new Date(a.created_at) - +new Date(b.created_at));
  const server = new Set<number>();
  const synthetic: ScreenEvent[] = [];
  for (let i = 0; i < outages.length; ) {
    const end0 = +new Date(outages[i].created_at);
    let j = i;
    while (j < outages.length && +new Date(outages[j].created_at) - end0 <= SERVER_WINDOW_MS) j++;
    const cluster = outages.slice(i, j);
    i = j;
    if (cluster.length < 3) continue;
    // Début commun : on garde les écrans partis à la même minute que la majorité.
    const starts = cluster.map(e => +new Date(e.started_at!)).sort((a, b) => a - b);
    const median = starts[Math.floor(starts.length / 2)];
    const same = cluster.filter(e => Math.abs(+new Date(e.started_at!) - median) <= SERVER_WINDOW_MS);
    const restaurants = new Set(same.map(e => groupIdOf(e.screen_id) ?? `?${e.screen_id}`));
    if (same.length < 3 || restaurants.size < 2) continue;
    same.forEach(e => server.add(e.id));
    const first = same.reduce((a, b) => (+new Date(a.created_at) < +new Date(b.created_at) ? a : b));
    synthetic.push({ id: -first.id, screen_id: '', kind: 'outage', message: `server:${same.length}`, started_at: new Date(median).toISOString(), created_at: first.created_at });
  }
  if (server.size === 0) return events;
  return [...events.filter(e => !server.has(e.id)), ...synthetic].sort((a, b) => +new Date(b.created_at) - +new Date(a.created_at));
}

export const isServerOutage = (e: ScreenEvent) => !e.screen_id && !!e.message?.startsWith('server:');

/** Écran réglé sur 24 h/24 : choix volontaire (vitrine, ancien lecteur), pas une erreur d'horaires. */
export const alwaysOn = (s: AppScreen) => hhmm(s.opening_time) === '00:00' && hhmm(s.closing_time) === '23:59';

/** Au-delà, un écran hors ligne n'est plus une urgence : il est rangé dans « Écrans inactifs ». */
const INACTIVE_MS = 7 * 24 * 3600 * 1000;

/* ------------------------------ Analyse ------------------------------ */

interface Input {
  screens: AppScreen[];
  configurations: Configuration[];
  groups: Group[];
  videos: VideoFile[];
  media: Record<string, MediaStatus>;
  now: number;
  events?: ScreenEvent[];
  /** Analyses qualité des vidéos (en-tête MP4), indexées par URL */
  analyses?: Record<string, VideoAnalysis>;
}

export function diagnose({ screens, configurations, groups, videos, media, now, events = [], analyses = {} }: Input): Issue[] {
  const issues: Issue[] = [];
  const configById = new Map(configurations.map(c => [c.id, c]));
  const groupById = new Map(groups.map(g => [g.id, g]));
  // Dernière version installée sur le parc (lecteurs Android).
  const android = screens.filter(s => !isWebPlayer(s));
  const maxVersion = Math.max(0, ...android.map(s => screenVersionCode(s) ?? 0));
  const maxName = android.find(s => screenVersionCode(s) === maxVersion)?.player_version?.replace(/\s*\(\d+\)/, '') || `v${maxVersion}`;
  const date = new Date(now);
  const add = (i: Omit<Issue, 'id'>) => issues.push({ ...i, id: `${i.kind}:${i.screenId || i.configId || i.groupId}:${issues.length}` });

  // Panne récente du serveur (toutes les TV décrochent ensemble) : une seule information, pas une alerte par écran.
  const lastServer = events.find(e => isServerOutage(e) && now - new Date(e.created_at).getTime() < 24 * 3600 * 1000);
  if (lastServer) {
    add({
      kind: 'server_outage',
      severity: 'info',
      title: 'Panne du serveur',
      detail: `${lastServer.message!.slice(7)} écrans · ${formatSpan(new Date(lastServer.created_at).getTime() - new Date(lastServer.started_at!).getTime())} · ${timeAgo(lastServer.created_at, now)}`,
    });
  }
  // Échanges ratés sur la plupart des TV de plusieurs restaurants à la fois : c'est le serveur, pas leur Wi-Fi.
  const shaky = screens.filter(s => {
    const h = isOnline(s.last_ping, now) ? healthOf(s) : null;
    return h && stabilityLight(h).tone !== 'ok';
  });
  const measuredCount = screens.filter(s => isOnline(s.last_ping, now) && healthOf(s)).length;
  const shakyGroups = new Set(shaky.map(s => configById.get(s.configuration_id ?? '')?.group_id ?? s.id));
  const serverHiccup = shaky.length >= 3 && shakyGroups.size >= 2 && shaky.length >= measuredCount / 2;

  for (const s of screens) {
    const config = s.configuration_id ? configById.get(s.configuration_id) : undefined;
    const group = config ? groupById.get(config.group_id) : undefined;
    const online = isOnline(s.last_ping, now);
    const where = group ? `${group.name}${config ? ` · ${config.name}` : ''}` : 'Non assigné';

    // --- Connexion ---
    if (!s.last_ping) {
      add({ kind: 'never_seen', severity: 'warning', screenId: s.id, title: 'Jamais connecté', detail: where });
    } else if (!online) {
      const since = now - new Date(s.last_ping).getTime();
      if (!config) {
        if (since > 7 * 24 * 3600 * 1000) {
          add({ kind: 'stale_device', severity: 'info', screenId: s.id, title: 'Appareil inactif', detail: `En attente, dernier signal ${timeAgo(s.last_ping, now)}` });
        }
      } else if (since > INACTIVE_MS) {
        add({ kind: 'inactive_screen', severity: 'info', screenId: s.id, title: 'Écran inactif', detail: `${where} · hors ligne depuis ${timeAgo(s.last_ping, now).replace(/^il y a /, '')}` });
      } else if (isOpenAt(group, date) && s.power_state === 'sleep') {
        // Endormie la nuit et jamais revenue : la TV ne s'est pas rallumée à l'ouverture.
        add({
          kind: 'no_wake',
          severity: 'critical',
          screenId: s.id,
          title: 'Pas rallumé à l’ouverture',
          detail: `${where} · ${timeAgo(s.last_ping, now)}`,
        });
      } else if (isOpenAt(group, date)) {
        add({
          kind: 'offline_open',
          severity: 'critical',
          screenId: s.id,
          title: 'Hors ligne pendant l’ouverture',
          detail: `${where} · ${timeAgo(s.last_ping, now)}`,
        });
      } else {
        add({
          kind: 'offline_closed',
          severity: since > ONLINE_THRESHOLD_MS * 120 ? 'warning' : 'info',
          screenId: s.id,
          title: 'Hors ligne · restaurant fermé',
          detail: `${where} · ${timeAgo(s.last_ping, now)}`,
        });
      }
    }

    if (!config) {
      if (s.configuration_id) {
        add({ kind: 'out_of_grid', severity: 'critical', screenId: s.id, title: 'Configuration introuvable', detail: 'L’écran pointe vers une configuration supprimée', fixable: true });
      } else if (online) {
        add({ kind: 'new_device', severity: 'info', screenId: s.id, title: 'Nouvel écran à assigner', detail: 'Connecté et en attente' });
      }
      continue;
    }

    // --- Placement dans la grille ---
    const { rows, cols } = parseFormat(config.format);
    if (s.pos_x >= cols || s.pos_y >= rows) {
      add({
        kind: 'out_of_grid',
        severity: 'critical',
        screenId: s.id,
        configId: config.id,
        title: 'Hors de la grille',
        detail: `${where} est en ${config.format}, l’écran est en position ${s.pos_x + 1},${s.pos_y + 1}`,
        fixable: true,
      });
    } else if ((s.total_cols !== cols || s.total_rows !== rows) && s.total_cols * s.total_rows > 1) {
      add({
        kind: 'format_mismatch',
        severity: 'warning',
        screenId: s.id,
        configId: config.id,
        title: 'Format désynchronisé',
        detail: `L’écran se croit en ${s.total_rows}x${s.total_cols}, la configuration est en ${config.format}`,
        fixable: true,
      });
    }

    if (s.group_id && s.group_id !== config.group_id) {
      add({
        kind: 'group_mismatch',
        severity: 'warning',
        screenId: s.id,
        configId: config.id,
        title: 'Restaurant incohérent',
        detail: 'L’écran peut lire les horaires d’un autre restaurant',
        fixable: true,
      });
    }

    // --- Contenu ---
    const playlist = parsePlaylist(s.video_url);
    if (playlist.length === 0) {
      add({ kind: 'no_video', severity: 'critical', screenId: s.id, configId: config.id, title: 'Aucune vidéo', detail: `${where} · écran noir` });
    }
    for (const url of playlist) {
      const status = media[transformStorageUrl(url)];
      if (status && (status.state === 'error' || status.state === 'timeout')) {
        const name = videos.find(v => v.url === url)?.name || shortUrl(url);
        add({
          kind: 'media_broken',
          // Un simple délai dépassé peut venir du réseau du poste de contrôle : on ne crie pas au loup.
          severity: status.state === 'timeout' ? 'warning' : 'critical',
          screenId: s.id,
          configId: config.id,
          title: status.state === 'timeout' ? 'Chargement lent' : 'Vidéo inaccessible',
          detail: name,
        });
      }
      if (isGoogleDrive(url)) {
        add({ kind: 'media_drive', severity: 'info', screenId: s.id, title: 'Lien Google Drive', detail: 'Peu fiable pour les gros fichiers' });
      }
    }

    const isMaster = s.pos_x === 0 && s.pos_y === 0;
    if (!isMaster && s.audio_url) {
      add({ kind: 'audio_on_slave', severity: 'info', screenId: s.id, title: 'Musique sur un écran secondaire', detail: 'Seul l’écran principal doit jouer le son', fixable: true });
    }

    // --- Veille (lecteur 1.2+ : power_state renseigné) ---
    if (online && s.power_state) {
      const open = isOpenAt(group, date);
      if (s.power_state === 'sleep' && open) {
        add({ kind: 'sleep_while_open', severity: 'critical', screenId: s.id, title: 'En veille pendant l’ouverture', detail: `${where} · vérifier les horaires de l’écran` });
      } else if (s.power_state === 'on' && !open && hhmm(s.opening_time) === hhmm(group?.open_time) && hhmm(s.closing_time) === hhmm(group?.close_time)) {
        add({ kind: 'awake_while_closed', severity: 'info', screenId: s.id, title: 'Allumé hors horaires', detail: `${where} · mise en veille au prochain contrôle` });
      }
    }

    // « Reste éclairé la nuit » n'est plus signalé : sans l'autorisation, la plupart des TV s'éteignent
    // quand même d'elles-mêmes. Le vrai problème, une TV qui ne se rallume pas, reste signalé (no_wake).

    // --- Lecteur ---
    if (s.last_error && s.last_error.trim() && !isStaleError(s, now)) {
      add({
        kind: 'player_error',
        severity: 'warning',
        screenId: s.id,
        title: 'Erreur de lecture',
        detail: `${friendlyError(s.last_error)}${s.last_error_at ? ` · ${timeAgo(s.last_error_at, now)}` : ''}`,
        fixable: true,
      });
    }
    // Coupures pendant l'ouverture seulement : les nuits (TV éteinte, restaurant fermé) ne comptent pas.
    const outages24h = events.filter(
      e =>
        e.screen_id === s.id &&
        e.kind === 'outage' &&
        now - new Date(e.created_at).getTime() < 24 * 3600 * 1000 &&
        (!e.started_at || openOverlapMs(group, new Date(e.started_at).getTime(), new Date(e.created_at).getTime()) >= MIN_OUTAGE_MS),
    ).length;
    if (outages24h >= 3) {
      add({ kind: 'unstable', severity: 'warning', screenId: s.id, title: 'Connexion instable', detail: `${outages24h} coupures pendant l’ouverture (24 h) · ${where}` });
    }

    // --- Voyants envoyés par la TV (lecteur 1.8+), seulement si elle est en ligne ---
    const h = online ? healthOf(s) : null;
    if (h) {
      const net = networkLight(h);
      const measuredStab = stabilityLight(h);
      // TV mise en veille la nuit (dernières 24 h) : la veille coupe le Wi-Fi, ces pertes ne sont pas
      // un mauvais réseau. On ne juge alors que les échanges réussis, et les pertes au-delà de 10.
      const dayAgo = now - 24 * 3600 * 1000;
      const slept = events.some(
        e =>
          e.screen_id === s.id &&
          new Date(e.created_at).getTime() > dayAgo &&
          ((e.kind === 'power' && e.message !== 'Réveil') || (e.kind === 'outage' && isNightOutage(e, group))),
      );
      const okTone = h.ok === undefined ? 'ok' : h.ok < 90 ? 'bad' : h.ok < 98 ? 'warn' : 'ok';
      const dropTone = (h.drops ?? 0) >= 20 ? 'bad' : (h.drops ?? 0) >= 10 ? 'warn' : 'ok';
      const nightTone = okTone === 'bad' || dropTone === 'bad' ? 'bad' : okTone === 'warn' || dropTone === 'warn' ? 'warn' : 'ok';
      const stab = serverHiccup ? { ...measuredStab, tone: 'ok' as const } : slept ? { ...measuredStab, tone: nightTone } : measuredStab;
      if (net.tone !== 'ok' || stab.tone !== 'ok') {
        const bad = net.tone === 'bad' || stab.tone === 'bad';
        add({
          kind: 'weak_network',
          severity: bad ? 'critical' : 'warning',
          screenId: s.id,
          title: net.tone !== 'ok' ? (h.net === 'wifi' ? 'Wi-Fi faible' : 'Pas d’accès internet') : 'Connexion instable',
          detail: where,
          more: [net.tone !== 'ok' ? net.value : '', stab.tone !== 'ok' ? stab.value : ''].filter(Boolean).join(' · '),
        });
      }
      const device = healthLights(h).filter(l => ['disk', 'heat', 'play'].includes(l.key) && l.tone !== 'ok' && l.tone !== 'off');
      // Lecture en chargement / téléchargement : normal quelques minutes, on ne signale que l'erreur.
      const real = device.filter(l => l.key !== 'play' || h.play === 'error');
      if (real.length > 0) {
        add({
          kind: 'device_health',
          severity: real.some(l => l.tone === 'bad') ? 'critical' : 'warning',
          screenId: s.id,
          title: real.map(l => (l.key === 'disk' ? 'Stockage presque plein' : l.key === 'heat' ? 'TV trop chaude' : 'Erreur de lecture')).join(' · '),
          detail: `${real.map(l => `${l.label} : ${l.value}`).join(' · ')} · ${where}`,
        });
      }
      // Lecteur 1.23 : images sautées par le décodeur ou cadence affichée trop basse.
      if (h.fps != null && h.play !== 'sleep') {
        const low = h.vfps ? h.fps < h.vfps * 0.9 : false;
        const dropped = (h.fdrop ?? 0) >= 30;
        if (low || dropped) {
          add({
            kind: 'choppy_video',
            severity: h.vfps && h.fps < h.vfps * 0.75 ? 'critical' : 'warning',
            screenId: s.id,
            title: 'Vidéo saccadée',
            detail: where,
            more: [h.vfps ? `${h.fps} images/s sur ${h.vfps}` : `${h.fps} images/s`, h.fdrop ? `${h.fdrop} images sautées` : ''].filter(Boolean).join(' · '),
          });
        }
      }
      if (h.sync === 's' && h.play !== 'sleep' && h.fb && (h.drift ?? 0) <= 300) {
        // Lecteur 1.22 : les TV ne se voient pas, mais restent calées sur l'heure internet.
        add({
          kind: 'wall_sync',
          severity: 'info',
          screenId: s.id,
          title: 'Mur calé par internet',
          detail: `Les TV ne se voient pas sur le Wi-Fi · ${where}`,
        });
      } else if (h.sync === 's' && h.play !== 'sleep' && onWallClock(h)) {
        // Lecteur 1.25, horloge commune : chaque TV suit l'horaire du mur ; « cal » et « drift » n'ont plus cours.
        if (Math.abs(h.werr ?? 0) > 300) {
          add({ kind: 'wall_sync', severity: 'warning', screenId: s.id, title: 'Mur décalé', detail: `Écart ${Math.abs(h.werr ?? 0)} ms · ${where}` });
        }
      } else if (h.sync === 's' && h.play !== 'sleep' && (!h.cal || (h.drift ?? 0) > 300)) {
        add({
          kind: 'wall_sync',
          severity: 'warning',
          screenId: s.id,
          title: !h.cal ? 'Mur désynchronisé' : 'Mur décalé',
          detail: `${!h.cal ? 'Pas de contact avec l’écran maître (même réseau ?)' : `Écart ${h.drift} ms`} · ${where}`,
        });
      }
    }
    if (s.command_id && s.command_id !== s.command_ack && s.command_at && now - new Date(s.command_at).getTime() > 2 * 60 * 1000) {
      add({
        kind: 'command_pending',
        severity: 'warning',
        screenId: s.id,
        title: 'Commande non exécutée',
        detail: `${commandLabel(s.command)} · envoyée ${timeAgo(s.command_at, now)}${s.player_version ? '' : ' · lecteur à mettre à jour'}`,
      });
    }
    if (maxVersion > 0 && !isWebPlayer(s) && (screenVersionCode(s) ?? 0) < maxVersion) {
      const installed = s.player_version ? s.player_version.replace(/\s*\(\d+\)/, '') : 'ancien lecteur';
      add({ kind: 'outdated_version', severity: 'info', screenId: s.id, title: 'Lecteur pas à jour', detail: `${installed} · dernière ${maxName}` });
    }
  }

  // --- Doublons de position ---
  const seen = new Map<string, string>();
  for (const s of screens) {
    if (!s.configuration_id) continue;
    const key = `${s.configuration_id}:${s.pos_x}:${s.pos_y}`;
    const other = seen.get(key);
    if (other) {
      add({ kind: 'duplicate_position', severity: 'critical', screenId: s.id, configId: s.configuration_id, title: 'Deux écrans au même endroit', detail: `${other} et ${s.id}` });
    } else seen.set(key, s.id);
  }

  // Places vides dans un mur : souvent voulu (ex. 2 écrans sur une grille de 4), ce n'est pas une alerte.

  // --- Horaires : le lecteur (1.2+) applique ceux de l'écran ; ils doivent suivre ceux du restaurant ---
  for (const g of groups) {
    if (!g.open_time || !g.close_time) continue;
    const configIds = new Set(configurations.filter(c => c.group_id === g.id).map(c => c.id));
    const off = screens.filter(
      s =>
        s.configuration_id &&
        configIds.has(s.configuration_id) &&
        !alwaysOn(s) &&
        (hhmm(s.opening_time) !== hhmm(g.open_time) || hhmm(s.closing_time) !== hhmm(g.close_time)),
    );
    if (off.length === 0) continue;
    add({
      kind: 'schedule_mismatch',
      severity: 'warning',
      groupId: g.id,
      title: 'Horaires non appliqués aux écrans',
      detail: `${g.name} · ${off.length} écran${off.length > 1 ? 's' : ''} en ${hhmm(off[0].opening_time)}–${hhmm(off[0].closing_time)} au lieu de ${hhmm(g.open_time)}–${hhmm(g.close_time)}`,
      fixable: true,
    });
  }

  // --- Vidéos trop lourdes pour le mur qui les diffuse (une alerte par mur et par vidéo) ---
  for (const c of configurations) {
    const inConfig = screens.filter(s => s.configuration_id === c.id);
    if (inConfig.length === 0) continue;
    const { rows, cols } = parseFormat(c.format);
    const target = wallTarget(cols, rows);
    const master = inConfig.find(s => s.pos_x === 0 && s.pos_y === 0) || inConfig[0];
    const urls = new Set(inConfig.flatMap(s => parsePlaylist(s.video_url)));
    for (const url of urls) {
      const a = analyses[url];
      if (!a?.ok) continue; // un lien illisible est déjà signalé par le test de lecture
      const verdict = assess(a, target);
      if (verdict.verdict === 'light') continue;
      // Écran seul (pas de mur, pas de synchronisation) : une vidéo lourde n'est pas un problème.
      // Seule une vidéo illisible par la TV reste signalée.
      if (inConfig.length < 2 && verdict.verdict === 'heavy') continue;
      const name = videos.find(v => v.url === url)?.name || shortUrl(url);
      const g = groupById.get(c.group_id);
      add({
        kind: 'heavy_media',
        severity: verdict.verdict === 'incompatible' ? 'critical' : 'warning',
        screenId: master.id,
        configId: c.id,
        title: verdict.verdict === 'incompatible' ? 'Vidéo incompatible' : 'Vidéo à optimiser',
        detail: `${name} · ${g?.name || ''} ${c.format} · ${verdict.reasons.join(' · ')}`,
      });
    }
  }

  // --- Restaurants sans écran ---
  for (const g of groups) {
    const configIds = new Set(configurations.filter(c => c.group_id === g.id).map(c => c.id));
    if (!screens.some(s => s.configuration_id && configIds.has(s.configuration_id))) {
      add({ kind: 'empty_restaurant', severity: 'info', groupId: g.id, title: 'Restaurant sans écran', detail: g.name });
    }
  }

  return issues.sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity]);
}

export const shortUrl = (url: string) => {
  try {
    const u = new URL(url);
    // Nom du fichier seulement : le service de stockage n'apparaît pas à l'écran.
    return decodeURIComponent(u.pathname.split('/').pop() || '').replace(/^\d{10,}-/, '').slice(-40) || 'Média';
  } catch {
    return url.slice(0, 40);
  }
};

/* ------------------------------ Test des vidéos ------------------------------ */

/** Charge uniquement les métadonnées d'une vidéo pour vérifier qu'elle est lisible. */
export const probeMedia = (url: string, timeoutMs = 25000): Promise<MediaStatus> =>
  isImageUrl(url) ? probeImage(url, timeoutMs) : probeVideo(url, timeoutMs);

/** Image : chargée en entier (quelques centaines de Ko). */
const probeImage = (url: string, timeoutMs: number): Promise<MediaStatus> =>
  new Promise(resolve => {
    const img = new Image();
    const timer = setTimeout(() => {
      img.src = '';
      resolve({ state: 'timeout' });
    }, timeoutMs);
    img.onload = () => {
      clearTimeout(timer);
      resolve({ state: 'ok', duration: IMAGE_SECONDS, width: img.naturalWidth, height: img.naturalHeight });
    };
    img.onerror = () => {
      clearTimeout(timer);
      resolve({ state: 'error' });
    };
    img.src = url;
  });

const probeVideo = (url: string, timeoutMs: number): Promise<MediaStatus> =>
  new Promise(resolve => {
    const v = document.createElement('video');
    let done = false;
    const finish = (r: MediaStatus) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      v.removeAttribute('src');
      v.load();
      resolve(r);
    };
    const timer = setTimeout(() => finish({ state: 'timeout' }), timeoutMs);
    v.preload = 'metadata';
    v.muted = true;
    v.onloadedmetadata = () => finish({ state: 'ok', duration: v.duration, width: v.videoWidth, height: v.videoHeight });
    v.onerror = () => finish({ state: 'error' });
    v.src = url;
  });

export const formatDuration = (sec: number) => {
  if (!Number.isFinite(sec)) return '—';
  const m = Math.floor(sec / 60);
  const s = Math.round(sec % 60);
  return `${m}:${String(s).padStart(2, '0')}`;
};

/* ------------------------------ Historique ------------------------------ */

export const commandLabel = (c: string | null | undefined) =>
  c === 'reload' ? 'Redémarrer le lecteur' : c === 'clear_cache' ? 'Vider le cache vidéo' : c === 'unpair' ? 'Déconnecter la TV' : c === 'identify' ? 'Identifier l’écran' : c === 'power_setup' ? 'Autoriser l’extinction' : c === 'health' ? 'Actualiser les voyants' : c === 'home_setup' ? 'SYNK en écran d’accueil' : c === 'home_release' ? 'Rendre l’accueil à la TV' : c || 'Commande';

export const formatSpan = (ms: number) => {
  const m = Math.max(1, Math.round(ms / 60000));
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  if (h < 48) return `${h} h ${String(m % 60).padStart(2, '0')}`;
  return `${Math.round(h / 24)} j`;
};

/**
 * Disponibilité d'un écran sur 7 jours, pendant les horaires d'ouverture seulement
 * (coupures du journal + coupure en cours). Une TV éteinte la nuit reste à 100 %.
 */
export function availability(screen: AppScreen, events: ScreenEvent[], now: number, group?: Group, windowMs = 7 * 24 * 3600 * 1000) {
  const from = now - windowMs;
  const openTotal = openOverlapMs(group, from, now);
  let down = 0;
  let count = 0;
  for (const e of events) {
    if (e.screen_id !== screen.id || e.kind !== 'outage' || !e.started_at) continue;
    const start = Math.max(new Date(e.started_at).getTime(), from);
    const end = new Date(e.created_at).getTime();
    if (end <= from) continue;
    const lost = openOverlapMs(group, start, end);
    if (lost >= MIN_OUTAGE_MS) {
      down += lost;
      count++;
    }
  }
  if (screen.last_ping && !isOnline(screen.last_ping, now)) {
    const lost = openOverlapMs(group, Math.max(new Date(screen.last_ping).getTime(), from), now);
    if (lost >= MIN_OUTAGE_MS) {
      down += lost;
      count++;
    }
  }
  return { percent: openTotal > 0 ? Math.max(0, 100 - (down / openTotal) * 100) : 100, downMs: down, outages: count };
}

/** Erreur périmée : la TV a redémarré depuis, ou lit normalement depuis plus de 30 min. */
export function isStaleError(s: AppScreen, now: number) {
  const errAt = s.last_error_at ? new Date(s.last_error_at).getTime() : 0;
  if (!errAt) return false;
  const bootAt = s.booted_at ? new Date(s.booted_at).getTime() : 0;
  if (bootAt && errAt < bootAt) return true;
  const h = isOnline(s.last_ping, now) ? healthOf(s) : null;
  return h?.play === 'playing' && now - errAt > 30 * 60_000;
}

/* ------------------------------ Journal en clair ------------------------------ */

/** Événement du journal en clair (le journal stocke des messages techniques). */
export function eventText(e: ScreenEvent, group?: Group) {
  const msg = e.message || '';
  switch (e.kind) {
    case 'outage': {
      if (!e.started_at) return 'coupure';
      if (isServerOutage(e)) return `panne du serveur · ${e.message!.slice(7)} écrans déconnectés ${formatSpan(new Date(e.created_at).getTime() - new Date(e.started_at).getTime())}`;
      const start = new Date(e.started_at).getTime();
      const end = new Date(e.created_at).getTime();
      const span = formatSpan(end - start);
      if (isNightOutage(e, group)) return `éteinte · restaurant fermé (${span})`;
      // Coupure en partie la nuit : on montre ce qui a vraiment manqué pendant l'ouverture.
      const lost = openOverlapMs(group, start, end);
      return lost < end - start - 60_000 ? `hors ligne ${formatSpan(lost)} pendant l’ouverture (${span} en tout)` : `coupure de ${span}`;
    }
    case 'boot': {
      // « 1.6 (7) · IIYAMA LH3260HS-B1AG » → « a démarré · lecteur 1.6 »
      const version = msg.match(/^(\d+(?:\.\d+)+)/)?.[1];
      return version ? `a démarré · lecteur ${version}` : 'a démarré';
    }
    case 'command': {
      const [state, cmd] = msg.split(' : ');
      const label = commandLabel(cmd).toLowerCase();
      return state === 'Exécutée' ? `${label} · fait` : `${label} · envoyé`;
    }
    case 'power':
      return msg === 'Réveil' ? 'réveil' : 'mise en veille';
    case 'error':
      return `erreur · ${friendlyError(msg).toLowerCase()}`;
    case 'content':
      return msg ? `contenu · ${msg.toLowerCase()}` : 'contenu modifié';
    default:
      return msg.toLowerCase() || e.kind;
  }
}
