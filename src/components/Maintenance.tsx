import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  Activity,
  AlertOctagon,
  Eraser,
  Power,
  AlertTriangle,
  CheckCircle2,
  ChevronRight,
  ClipboardCopy,
  Copy,
  Cpu,
  ExternalLink,
  Info,
  Loader2,
  MonitorPlay,
  Moon,
  House,
  Store,
  RefreshCw,
  Undo2,
  Unplug,
  Wrench,
  XCircle,
  LayoutGrid,
  Rocket,
  X,
} from 'lucide-react';
import { sbClient } from '../lib/supabase';
import { errorMessage, must, sendScreenCommand, useAccounts, useLibrary, useNow, useScreenEvents, useVideoAnalyses } from '../lib/data';
import { FORMATS, isOnline, parseFormat, parsePlaylist, timeAgo, transformStorageUrl } from '../lib/media';
import {
  ADVICE,
  SEVERITY_ORDER,
  availability,
  eventText,
  friendlyError,
  isNightOutage,
  isStaleError,
  alwaysOn,
  withoutServerOutages,
  commandLabel,
  diagnose,
  formatSpan,
  formatDuration,
  hhmm,
  isOpenAt,
  probeMedia,
  shortUrl,
  type Issue,
  type IssueKind,
  type MediaStatus,
  type Severity,
} from '../lib/diagnostics';
import type { AppScreen, Configuration, Group, ScreenCommand, ScreenEvent } from '../lib/types';
import PlayerUpdates from './PlayerUpdates';
import ScreenShots from './ScreenShots';
import { ControlCenter, HealthTiles, controlTiles } from './ControlCenter';
import { healthLights, healthOf } from '../lib/health';
import { supports } from '../lib/playerRelease';
import { Button, EmptyState, IconButton, Modal, PageTitle, Segmented, StatusDot, cn, useFeedback } from './ui';

const SEVERITY_TEXT: Record<Severity, string> = { critical: 'text-red-600', warning: 'text-amber-700', info: 'text-sky-700' };

interface MaintenanceProps {
  /** Écran dont la fiche s'ouvre en arrivant (raccourci depuis l'accueil ou Écrans). */
  focusScreenId?: string | null;
  groups: Group[];
  configurations: Configuration[];
  screens: AppScreen[];
  onChanged: () => void;
  /** Ouvre le mur dans « Écrans ». */
  onOpenWall: (configId: string) => void;
  /** Ouvre le mur dans « Diffuser ». */
  onBroadcast: (configId: string) => void;
}

const UNASSIGNED = { configuration_id: null, total_cols: 1, total_rows: 1, pos_x: 0, pos_y: 0, video_url: '', audio_url: '' };

interface LogEvent {
  at: number;
  screenId: string;
  kind: 'ping' | 'online' | 'offline' | 'content';
}

export default function Maintenance({ focusScreenId = null, groups, configurations, screens, onChanged, onOpenWall, onBroadcast }: MaintenanceProps) {
  const { toast, confirm } = useFeedback();
  const library = useLibrary();
  const journal = useScreenEvents();
  const playlistUrls = useMemo(() => Array.from(new Set(screens.flatMap(s => parsePlaylist(s.video_url)))), [screens]);
  const analyses = useVideoAnalyses(playlistUrls);
  const [journalFilter, setJournalFilter] = useState<'all' | 'outage' | 'error' | 'command' | 'content'>('all');
  const accounts = useAccounts(true);
  const now = useNow(5000);

  const [media, setMedia] = useState<Record<string, MediaStatus>>({});
  const [testing, setTesting] = useState(false);
  const [historyLimit, setHistoryLimit] = useState(60);
  const [openScreenId, setOpenScreenId] = useState<string | null>(focusScreenId);
  const [tab, setTab] = useState<'issues' | 'screens' | 'players' | 'history'>('issues');
  // Tuile du centre de contrôle sélectionnée : filtre la liste des écrans.
  const [tileFilter, setTileFilter] = useState<string | null>(null);
  // Restaurant sélectionné dans la liste des écrans (null = tous ; '' = non assignés).
  const [groupFilter, setGroupFilter] = useState<string | null>(null);
  // Restaurant dont on prend les captures d'écran (null = fenêtre fermée).
  const [shotGroup, setShotGroup] = useState<string | null>(null);
  const [fixing, setFixing] = useState<string | null>(null);
  // Alerte ouverte (« que faire » et mesures affichés seulement au toucher).
  const [openRow, setOpenRow] = useState<string | null>(null);
  const [log, setLog] = useState<LogEvent[]>([]);

  const configById = useMemo(() => new Map(configurations.map(c => [c.id, c])), [configurations]);
  const groupById = useMemo(() => new Map(groups.map(g => [g.id, g])), [groups]);
  const placeOf = (s: AppScreen) => {
    const c = s.configuration_id ? configById.get(s.configuration_id) : undefined;
    const g = c ? groupById.get(c.group_id) : undefined;
    return { config: c, group: g };
  };

  const groupOfScreen = (id: string) => {
    const sc = screens.find(x => x.id === id);
    return sc ? placeOf(sc).group : undefined;
  };
  // Journal sans les pannes du serveur comptées écran par écran (une seule ligne « panne du serveur »).
  const events = useMemo(
    () => withoutServerOutages(journal.events, id => {
      const sc = screens.find(x => x.id === id);
      return sc?.configuration_id ? configById.get(sc.configuration_id)?.group_id : undefined;
    }),
    [journal.events, screens, configById],
  );

  /* ------------------------------ Test des vidéos ------------------------------ */

  const allUrls = useMemo(
    () => Array.from(new Set(screens.flatMap(s => parsePlaylist(s.video_url)).map(transformStorageUrl))).filter(Boolean),
    [screens],
  );

  const testUrls = useCallback(async (urls: string[]) => {
    if (urls.length === 0) return;
    setTesting(true);
    setMedia(prev => ({ ...prev, ...Object.fromEntries(urls.map(u => [u, { state: 'pending' } as MediaStatus])) }));
    const queue = [...urls];
    const worker = async () => {
      while (queue.length) {
        const url = queue.shift()!;
        const result = await probeMedia(url);
        setMedia(prev => ({ ...prev, [url]: result }));
      }
    };
    await Promise.all([worker(), worker(), worker()]);
    setTesting(false);
  }, []);

  // Test automatique des vidéos encore jamais testées.
  const testedOnce = useRef(new Set<string>());
  useEffect(() => {
    const fresh = allUrls.filter(u => !testedOnce.current.has(u));
    if (fresh.length === 0) return;
    fresh.forEach(u => testedOnce.current.add(u));
    testUrls(fresh);
  }, [allUrls, testUrls]);

  /* ------------------------------ Diagnostic ------------------------------ */

  // Planificateur des playlists (pg_cron) : vérifie qu'il tourne s'il y a des créneaux actifs.
  const [scheduler, setScheduler] = useState<{ slots: number; lastRun: string | null } | null>(null);
  useEffect(() => {
    let cancelled = false;
    const check = async () => {
      const [slots, status] = await Promise.all([
        sbClient.from('playlist_schedules').select('id', { count: 'exact', head: true }).eq('enabled', true),
        sbClient.from('scheduler_status').select('last_run').eq('id', 'playlists').maybeSingle(),
      ]);
      if (cancelled || slots.error) return; // migration non passée : rien à surveiller
      setScheduler({ slots: slots.count || 0, lastRun: (status.data as { last_run: string } | null)?.last_run ?? null });
    };
    check();
    // Plan gratuit : vérification espacée (le programmateur tourne chaque minute côté serveur).
    const id = setInterval(check, 5 * 60_000);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, []);

  const issues = useMemo(() => {
    const list = diagnose({ screens, configurations, groups, videos: library.videos, media, now, events, analyses: analyses.results });
    if (scheduler && scheduler.slots > 0 && (!scheduler.lastRun || now - new Date(scheduler.lastRun).getTime() > 5 * 60 * 1000)) {
      list.unshift({
        id: 'scheduler_down',
        kind: 'scheduler_down',
        severity: 'critical',
        title: 'Programmation à l’arrêt',
        detail: `${scheduler.slots} créneau${scheduler.slots > 1 ? 'x' : ''} · dernière exécution ${timeAgo(scheduler.lastRun, now)} · vérifier pg_cron`,
      });
    }
    return list;
  }, [screens, configurations, groups, library.videos, media, now, events, analyses.results, scheduler]);
  const counts = {
    critical: issues.filter(i => i.severity === 'critical').length,
    warning: issues.filter(i => i.severity === 'warning').length,
    info: issues.filter(i => i.severity === 'info').length,
  };
  // À traiter = urgences + à surveiller, rangées par restaurant ; les simples infos à part.
  const urgent = issues.filter(i => i.severity !== 'info');
  const infos = issues.filter(i => i.severity === 'info');
  const restaurantOfIssue = (i: Issue): string => {
    if (i.groupId) return i.groupId;
    if (i.configId) return configById.get(i.configId)?.group_id ?? '';
    const sc = i.screenId ? screens.find(x => x.id === i.screenId) : undefined;
    return sc ? placeOf(sc).group?.id ?? '' : '';
  };
  type IssueRow = { key: string; title: string; kind: IssueKind; severity: Severity; items: Issue[] };
  /** Même problème sur plusieurs écrans : une seule ligne (sauf s'il a sa propre réparation). */
  const rowsOf = (list: Issue[]): IssueRow[] => {
    const rows: IssueRow[] = [];
    const byKey = new Map<string, IssueRow>();
    for (const i of list) {
      const key = i.fixable || !i.screenId ? i.id : `${i.severity}|${i.title}`;
      const row = byKey.get(key);
      if (row) row.items.push(i);
      else {
        const r: IssueRow = { key, title: i.title, kind: i.kind, severity: i.severity, items: [i] };
        byKey.set(key, r);
        rows.push(r);
      }
    }
    return rows;
  };
  const urgentByRestaurant = [...urgent.reduce((m, i) => m.set(restaurantOfIssue(i), [...(m.get(restaurantOfIssue(i)) || []), i]), new Map<string, Issue[]>())]
    .map(([id, list]) => ({
      id,
      label: id ? groupById.get(id)?.name || 'Restaurant' : 'Général',
      critical: list.filter(i => i.severity === 'critical').length,
      warning: list.filter(i => i.severity === 'warning').length,
      rows: rowsOf(list),
    }))
    .sort((a, b) => b.critical - a.critical || b.warning - a.warning || a.label.localeCompare(b.label, 'fr'));

  /** Bouton qui mène là où l'on règle le problème. */
  const navFor = (i: Issue): { label: string; icon: ReactNode; run: () => void } | null => {
    const configId = i.configId ?? screens.find(x => x.id === i.screenId)?.configuration_id ?? undefined;
    if (configId && ['no_video', 'media_broken', 'heavy_media', 'media_drive'].includes(i.kind)) {
      return { label: 'Diffuser', icon: <Rocket className="h-3.5 w-3.5" />, run: () => onBroadcast(configId) };
    }
    if (configId && ['empty_slots', 'duplicate_position', 'wall_sync', 'out_of_grid'].includes(i.kind)) {
      return { label: 'Voir le mur', icon: <LayoutGrid className="h-3.5 w-3.5" />, run: () => onOpenWall(configId) };
    }
    if (i.kind === 'outdated_version') return { label: 'Lecteurs', icon: <Cpu className="h-3.5 w-3.5" />, run: () => setTab('players') };
    return null;
  };

  const onlineCount = screens.filter(s => isOnline(s.last_ping, now)).length;
  const mediaValues = allUrls.map(u => media[u]).filter(Boolean);
  const mediaOk = mediaValues.filter(m => m.state === 'ok').length;
  const mediaBroken = mediaValues.filter(m => m.state === 'error').length;
  const mediaSlow = mediaValues.filter(m => m.state === 'timeout').length;
  const issuesOf = (screenId: string) => issues.filter(i => i.screenId === screenId);
  const worstOf = (screenId: string): Severity | null => {
    const list = issuesOf(screenId);
    if (list.length === 0) return null;
    return list.reduce((w, i) => (SEVERITY_ORDER[i.severity] < SEVERITY_ORDER[w] ? i.severity : w), 'info' as Severity);
  };

  /* ------------------------------ Activité en direct ------------------------------ */

  const prev = useRef<Map<string, { ping: string | null; online: boolean; video: string | null }>>(new Map());
  useEffect(() => {
    const events: LogEvent[] = [];
    const t = Date.now();
    for (const s of screens) {
      const p = prev.current.get(s.id);
      const on = isOnline(s.last_ping, now);
      if (p) {
        if (p.online !== on) events.push({ at: t, screenId: s.id, kind: on ? 'online' : 'offline' });
        else if (p.ping !== s.last_ping && on) events.push({ at: t, screenId: s.id, kind: 'ping' });
        if (p.video !== s.video_url) events.push({ at: t, screenId: s.id, kind: 'content' });
      }
      prev.current.set(s.id, { ping: s.last_ping, online: on, video: s.video_url });
    }
    if (events.length) setLog(l => [...events, ...l].slice(0, 40));
  }, [screens, now]);

  /* ------------------------------ Corrections ------------------------------ */

  /** Plus petit format standard qui contient tous les écrans d'une configuration. */
  const neededFormat = (configId: string) => {
    const inConfig = screens.filter(s => s.configuration_id === configId);
    const rows = Math.max(1, ...inConfig.map(s => s.pos_y + 1));
    const cols = Math.max(1, ...inConfig.map(s => s.pos_x + 1));
    return FORMATS.find(f => {
      const p = parseFormat(f.value);
      return p.rows >= rows && p.cols >= cols;
    })?.value;
  };

  const fixesFor = (issue: Issue): { label: string; run: () => Promise<unknown>; danger?: boolean; message?: string }[] => {
    const s = screens.find(x => x.id === issue.screenId);
    const config = issue.configId ? configById.get(issue.configId) : undefined;
    const update = (patch: Record<string, unknown>) => async () => must(await sbClient.from('screens_config').update(patch).eq('id', issue.screenId!));
    switch (issue.kind) {
      case 'out_of_grid': {
        const list: { label: string; run: () => Promise<unknown>; danger?: boolean }[] = [];
        const fmt = config && neededFormat(config.id);
        if (config && fmt && fmt !== config.format) {
          const { rows, cols } = parseFormat(fmt);
          list.push({
            label: `Passer en ${fmt}`,
            run: async () => {
              must(await sbClient.from('configurations').update({ format: fmt }).eq('id', config.id));
              must(
                await sbClient
                  .from('screens_config')
                  .update({ total_cols: cols, total_rows: rows })
                  .eq('configuration_id', config.id)
                  .or('total_cols.gt.1,total_rows.gt.1'), // mur « Séparé » : les écrans restent seuls
              );
            },
          });
        }
        list.push({ label: 'Remettre en attente', run: update(UNASSIGNED), danger: true });
        return list;
      }
      case 'format_mismatch': {
        if (!config) return [];
        const { rows, cols } = parseFormat(config.format);
        return [{ label: 'Synchroniser', run: update({ total_cols: cols, total_rows: rows }) }];
      }
      case 'group_mismatch':
        return config ? [{ label: 'Réaligner', run: update({ group_id: config.group_id }) }] : [];
      case 'audio_on_slave':
        return [{ label: 'Couper', run: update({ audio_url: '' }) }];
      case 'schedule_mismatch': {
        const g = issue.groupId ? groupById.get(issue.groupId) : undefined;
        if (!g) return [];
        const configIds = new Set(configurations.filter(c => c.group_id === g.id).map(c => c.id));
        // Les écrans réglés sur 24 h/24 (vitrine, ancien lecteur) gardent leur réglage voulu.
        const ids = screens.filter(x => x.configuration_id && configIds.has(x.configuration_id) && !alwaysOn(x)).map(x => x.id);
        return [
          {
            label: `Appliquer ${hhmm(g.open_time)}–${hhmm(g.close_time)}`,
            danger: true,
            message: 'Avec le lecteur 1.2, les écrans s’éteindront en dehors de ces horaires.',
            run: async () =>
              must(
                await sbClient
                  .from('screens_config')
                  .update({ opening_time: hhmm(g.open_time), closing_time: hhmm(g.close_time) })
                  .in('id', ids),
              ),
          },
        ];
      }
      case 'player_error':
        return s ? [{ label: 'Effacer', run: update({ last_error: '', last_error_at: null }) }] : [];
      default:
        return [];
    }
  };

  const runFix = async (key: string, fix: { label: string; run: () => Promise<unknown>; danger?: boolean; message?: string }, title: string) => {
    if (fix.danger) {
      const ok = await confirm({ title: `${fix.label} ?`, message: fix.message || title, confirmLabel: fix.label, danger: true });
      if (!ok) return;
    }
    setFixing(key);
    try {
      await fix.run();
      toast('Corrigé');
      onChanged();
    } catch (err) {
      toast(errorMessage(err), 'error');
    } finally {
      setFixing(null);
    }
  };

  /* ------------------------------ Commandes à distance ------------------------------ */

  /** Demande immédiate des voyants (sans confirmation : aucune action sur la TV). */
  const refreshHealth = async (s: AppScreen) => {
    try {
      await sendScreenCommand([s.id], 'health');
      toast('Voyants demandés · réponse sous 1 min');
      onChanged();
    } catch (err) {
      toast(errorMessage(err), 'error');
    }
  };

  const sendCommand = async (s: AppScreen, command: ScreenCommand) => {
    const ok = await confirm({
      title: `${commandLabel(command)} ?`,
      message:
        command === 'unpair'
          ? `${s.id} · la TV oublie cet écran et réaffiche son QR code`
          : command === 'power_setup'
            ? `${s.id} · une fenêtre s’ouvre sur la TV : choisir « Activer » avec la télécommande`
            : command === 'home_setup'
              ? `${s.id} · une fenêtre s’ouvre sur la TV : choisir SYNK comme application d’accueil`
              : command === 'home_release'
                ? `${s.id} · la TV retrouve son accueil d’origine ; la diffusion continue, mais SYNK ne démarrera plus tout seul`
          : `${s.id} · exécuté sous 1 min si l’écran est en ligne (5 min en veille)`,
      confirmLabel: 'Envoyer',
      danger: command === 'clear_cache' || command === 'unpair',
    });
    if (!ok) return;
    try {
      await sendScreenCommand([s.id], command);
      toast('Commande envoyée');
      onChanged();
    } catch (err) {
      const msg = errorMessage(err);
      toast(msg.includes('command') ? 'Migration 20261110_maintenance.sql manquante' : msg, 'error');
    }
  };

  /** Commande restée en attente (TV éteinte, débranchée…) : on la retire pour débloquer les boutons. */
  const cancelCommand = async (s: AppScreen) => {
    try {
      must(await sbClient.from('screens_config').update({ command: null, command_id: null, command_at: null }).eq('id', s.id));
      toast('Commande annulée');
      onChanged();
    } catch (err) {
      toast(errorMessage(err), 'error');
    }
  };

  /* ------------------------------ Rapports ------------------------------ */

  const stamp = () => new Date().toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' });

  const screenReport = (s: AppScreen) => {
    const { config, group } = placeOf(s);
    const lines = [
      `Écran ${s.id}`,
      `${isOnline(s.last_ping, now) ? 'En ligne' : 'Hors ligne'} · dernier signal ${timeAgo(s.last_ping, now)}${s.last_ping ? ` (${new Date(s.last_ping).toLocaleString('fr-FR')})` : ''}`,
      group ? `${group.name} · ${config?.name} · ${config?.format} · position ${s.pos_x + 1},${s.pos_y + 1}` : 'Non assigné',
      group ? `Horaires ${hhmm(group.open_time)}–${hhmm(group.close_time)} (${isOpenAt(group) ? 'ouvert' : 'fermé'})` : '',
      `Lecteur ${s.player_version || `v${s.latest_version_code ?? '?'}`}${s.device_model ? ` · ${s.device_model}` : ''}${s.last_error ? ` · erreur : ${friendlyError(s.last_error)}` : ''}`,
      journal.available ? `Disponibilité 7 j (ouverture) : ${availability(s, events, now, group).percent.toFixed(1)} % (${availability(s, events, now, group).outages} coupure(s))` : '',
      ...parsePlaylist(s.video_url).map((u, i) => {
        const st = media[transformStorageUrl(u)];
        const name = library.videos.find(v => v.url === u)?.name || shortUrl(u);
        return `  ${i + 1}. ${name} — ${st?.state === 'ok' ? 'OK' : st?.state === 'pending' ? 'test…' : st?.state === 'timeout' ? 'LENTE' : st ? 'INACCESSIBLE' : 'non testée'}`;
      }),
      ...(healthOf(s) ? healthLights(healthOf(s)!).map(l => `  ${l.label} : ${l.value}`) : []),
      ...issuesOf(s.id).map(i => `⚠ ${i.title} — ${i.detail}`),
    ];
    return lines.filter(Boolean).join('\n');
  };

  const globalReport = () =>
    [
      `SYNK · rapport du ${stamp()}`,
      `${onlineCount}/${screens.length} écrans en ligne · vidéos OK ${mediaOk}/${allUrls.length}`,
      `${counts.critical} critique(s) · ${counts.warning} à surveiller · ${counts.info} info(s)`,
      '',
      ...issues.map(i => `[${i.severity === 'critical' ? 'CRITIQUE' : i.severity === 'warning' ? 'ATTENTION' : 'INFO'}] ${i.screenId ? `${i.screenId} · ` : ''}${i.title} — ${i.detail}`),
    ].join('\n');

  const copy = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      toast('Rapport copié');
    } catch {
      toast('Copie impossible', 'error');
    }
  };

  /* ------------------------------ Rendu ------------------------------ */

  const healthy = counts.critical === 0 && counts.warning === 0;
  const tiles = controlTiles({ screens, configurations, issues, now, media: { ok: mediaOk, broken: mediaBroken, slow: mediaSlow, total: allUrls.length, testing } });
  const activeTile = tiles.find(t => t.key === tileFilter) || null;
  const openScreen = screens.find(s => s.id === openScreenId) || null;
  const sortedScreens = [...screens].sort((a, b) => {
    const wa = worstOf(a.id);
    const wb = worstOf(b.id);
    const ra = wa ? SEVERITY_ORDER[wa] : 3;
    const rb = wb ? SEVERITY_ORDER[wb] : 3;
    return ra - rb || a.id.localeCompare(b.id, 'fr');
  });
  // Écrans affichés : filtre de tuile, puis de restaurant ; regroupés par restaurant.
  const groupIdOf = (scr: AppScreen) => placeOf(scr).group?.id ?? '';
  const tileScreens = sortedScreens.filter(scr => !activeTile || activeTile.match(scr));
  const visibleScreens = tileScreens.filter(scr => groupFilter === null || groupIdOf(scr) === groupFilter);
  const sectionOf = (id: string) => ({
    id,
    label: id ? groupById.get(id)?.name || 'Restaurant' : 'Non assignés',
    screens: visibleScreens.filter(scr => groupIdOf(scr) === id),
  });
  const screenSections = [...new Set(visibleScreens.map(groupIdOf))]
    .map(sectionOf)
    .sort((x, y) => (x.id === '' ? 1 : y.id === '' ? -1 : x.label.localeCompare(y.label, 'fr')));
  const worstTone = (list: AppScreen[]) => {
    const sev = list.map(scr => worstOf(scr.id)).filter(Boolean) as Severity[];
    return sev.includes('critical') ? 'bg-red-500' : sev.includes('warning') ? 'bg-amber-500' : 'bg-emerald-500';
  };
  const restaurantChips: { id: string | null; label: string; count: number; tone?: string }[] = [
    { id: null, label: 'Tous', count: tileScreens.length },
    ...[...new Set(tileScreens.map(groupIdOf))]
      .map(id => {
        const list = tileScreens.filter(scr => groupIdOf(scr) === id);
        return { id, label: id ? groupById.get(id)?.name || 'Restaurant' : 'Non assignés', count: list.length, tone: worstTone(list) };
      })
      .sort((x, y) => (x.id === '' ? 1 : y.id === '' ? -1 : x.label.localeCompare(y.label, 'fr'))),
  ];

  return (
    <div className="space-y-5">
      <PageTitle
        title="Suivi"
        subtitle={
          healthy
            ? `Tout fonctionne · ${screens.length} écran${screens.length > 1 ? 's' : ''}`
            : [counts.critical ? `${counts.critical} urgent${counts.critical > 1 ? 's' : ''}` : '', counts.warning ? `${counts.warning} à surveiller` : '', `${urgentByRestaurant.length} restaurant${urgentByRestaurant.length > 1 ? 's' : ''}`]
                .filter(Boolean)
                .join(' · ')
        }
        actions={
          <div className="flex gap-2">
            <IconButton label="Retester les vidéos" variant="secondary" disabled={testing} onClick={() => testUrls(allUrls)}>
              <RefreshCw className={cn('h-5 w-5', testing && 'animate-spin')} />
            </IconButton>
            <IconButton label="Copier le rapport" variant="secondary" onClick={() => copy(globalReport())}>
              <ClipboardCopy className="h-5 w-5" />
            </IconButton>
          </div>
        }
      />

      {/* --- Centre de contrôle --- */}
      <ControlCenter
        tiles={tiles}
        active={tab === 'screens' ? tileFilter : null}
        onSelect={key => {
          if (key === 'players') {
            setTileFilter(null);
            setTab('players');
            return;
          }
          setTileFilter(prev => (prev === key && tab === 'screens' ? null : key));
          setTab('screens');
        }}
      />

      {/* --- Onglets --- */}
      <nav className="sticky top-0 z-10 -mx-4 grid grid-cols-4 border-b border-line bg-cream/90 px-2 backdrop-blur sm:mx-0 sm:px-0" role="tablist">
        {(
          [
            { id: 'issues', label: 'À traiter', icon: <AlertTriangle className="h-4 w-4" />, count: counts.critical + counts.warning },
            { id: 'screens', label: 'Écrans', icon: <MonitorPlay className="h-4 w-4" />, count: 0 },
            { id: 'players', label: 'Lecteurs', icon: <Cpu className="h-4 w-4" />, count: 0 },
            { id: 'history', label: 'Historique', icon: <Activity className="h-4 w-4" />, count: 0 },
          ] as const
        ).map(t => (
          <button
            key={t.id}
            type="button"
            role="tab"
            aria-selected={tab === t.id}
            onClick={() => setTab(t.id)}
            className={cn(
              'relative flex h-14 min-w-0 flex-col items-center justify-center gap-0.5 text-xs font-bold transition-colors sm:h-12 sm:flex-row sm:gap-1.5 sm:text-sm',
              tab === t.id ? 'text-brand-800' : 'text-muted hover:text-ink',
            )}
          >
            <span className="relative">
              {t.icon}
              {t.count > 0 && (
                <span
                  className={cn(
                    'absolute -right-4 -top-2 inline-flex h-4 min-w-4 items-center justify-center rounded-full px-1 text-[10px] font-black tabular-nums sm:hidden',
                    t.id === 'issues' ? (counts.critical ? 'bg-red-500 text-white' : 'bg-amber-500 text-white') : 'bg-sand text-ink',
                  )}
                >
                  {t.count}
                </span>
              )}
            </span>
            <span className="max-w-full truncate">{t.label}</span>
            {t.count > 0 && (
              <span
                className={cn(
                  'hidden h-5 min-w-5 items-center justify-center rounded-full px-1.5 text-[11px] font-black tabular-nums sm:inline-flex',
                  t.id === 'issues' ? (counts.critical ? 'bg-red-100 text-red-700' : 'bg-amber-100 text-amber-700') : 'bg-sand text-ink',
                )}
              >
                {t.count}
              </span>
            )}
            {tab === t.id && <span className="absolute inset-x-2 -bottom-px h-[3px] rounded-full bg-brand" />}
          </button>
        ))}
      </nav>

      {/* --- À traiter : par restaurant, avec « Que faire » --- */}
      {tab === 'issues' && (
        <section className="space-y-4">
          {urgentByRestaurant.length === 0 ? (
            <EmptyState icon={<CheckCircle2 className="h-6 w-6" />} title="Rien à traiter" text="Tous les écrans fonctionnent normalement." />
          ) : (
            urgentByRestaurant.map(r => (
              <section key={r.id || 'general'} className="card overflow-hidden">
                <header className="flex flex-wrap items-center gap-2 border-b border-sand bg-cream/60 px-4 py-3">
                  <Store className="h-4.5 w-4.5 flex-shrink-0 text-brand" />
                  <h3 className="min-w-0 flex-1 break-words text-[15px] font-extrabold leading-tight text-ink">{r.label}</h3>
                  {r.critical > 0 && <span className="flex-shrink-0 rounded-full bg-red-100 px-2 py-0.5 text-xs font-black text-red-700">{r.critical} urgent{r.critical > 1 ? 's' : ''}</span>}
                  {r.warning > 0 && <span className="flex-shrink-0 rounded-full bg-amber-100 px-2 py-0.5 text-xs font-black text-amber-700">{r.warning} à surveiller</span>}
                </header>
                <ul className="divide-y divide-sand">{r.rows.map(renderIssueRow)}</ul>
              </section>
            ))
          )}

          {infos.length > 0 && (
            <details className="card group overflow-hidden">
              <summary className="flex cursor-pointer list-none items-center gap-2 px-4 py-3.5 text-sm font-bold text-ink [&::-webkit-details-marker]:hidden">
                <Info className="h-4.5 w-4.5 text-sky-600" />
                Informations
                <span className="text-muted">· {infos.length}</span>
                <span className="ml-auto text-xs font-semibold text-muted">rien d’urgent</span>
                <ChevronRight className="h-4 w-4 text-muted transition group-open:rotate-90" />
              </summary>
              <ul className="divide-y divide-sand border-t border-sand">{rowsOf(infos).map(renderIssueRow)}</ul>
            </details>
          )}
        </section>
      )}

      {/* --- Tous les écrans --- */}
      {tab === 'screens' && (
        <div className="space-y-3">
          {/* Restaurants : pastille de couleur = pire problème du restaurant */}
          <div className="no-scrollbar -mx-4 flex gap-2 overflow-x-auto px-4 sm:mx-0 sm:flex-wrap sm:px-0">
            {restaurantChips.map(c => (
              <button
                key={c.id ?? 'all'}
                type="button"
                aria-pressed={groupFilter === c.id}
                onClick={() => setGroupFilter(c.id)}
                className={cn(
                  'inline-flex h-10 flex-shrink-0 items-center gap-2 rounded-full border px-3.5 text-sm font-bold transition active:scale-[0.97]',
                  groupFilter === c.id ? 'border-ink bg-ink text-white' : 'border-line bg-white text-ink hover:border-brand/50',
                )}
              >
                {c.tone && <span className={cn('h-2.5 w-2.5 rounded-full', c.tone)} />}
                {c.label}
                <span className={cn('tabular-nums', groupFilter === c.id ? 'text-white/60' : 'text-muted')}>{c.count}</span>
              </button>
            ))}
          </div>

          {activeTile && (
            <div className="flex items-center gap-2 px-1">
              <span className="inline-flex items-center gap-1.5 rounded-full bg-brand px-3 py-1.5 text-sm font-bold text-white">
                {activeTile.label}
                <span className="text-white/70">· {visibleScreens.length}</span>
              </span>
              <button type="button" onClick={() => setTileFilter(null)} className="text-sm font-semibold text-muted hover:text-ink">
                Tout afficher
              </button>
            </div>
          )}

          {visibleScreens.length === 0 ? (
            <EmptyState
              icon={<CheckCircle2 className="h-6 w-6" />}
              title={activeTile || groupFilter !== null ? 'Aucun écran dans ce filtre' : 'Aucun écran'}
              action={
                (activeTile || groupFilter !== null) && (
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() => {
                      setTileFilter(null);
                      setGroupFilter(null);
                    }}
                  >
                    Tout afficher
                  </Button>
                )
              }
            />
          ) : (
            screenSections.map(section => (
              <section key={section.id ?? 'none'} className="space-y-2">
                <div className="flex items-center gap-2 px-1 pt-1">
                  {groupFilter === null && (
                    <h3 className="flex min-w-0 flex-1 items-center gap-2 text-sm font-extrabold text-ink">
                      <Store className="h-4 w-4 flex-shrink-0 text-brand" />
                      <span className="truncate">{section.label}</span>
                      <span className="font-semibold text-muted">· {section.screens.length}</span>
                    </h3>
                  )}
                  {section.id && (
                    <Button size="sm" variant="secondary" className="ml-auto" onClick={() => setShotGroup(section.id)}>
                      Captures
                    </Button>
                  )}
                </div>
                {(() => {
                  // Écrans à problème d'abord ; ceux qui vont bien sont repliés (sauf avec un filtre de tuile).
                  const alerting = activeTile ? section.screens : section.screens.filter(x => ['critical', 'warning'].includes(worstOf(x.id) ?? ''));
                  const fine = activeTile ? [] : section.screens.filter(x => !alerting.includes(x));
                  return (
                    <>
                      {alerting.length > 0 && (
                        <ul className="card grid overflow-hidden lg:grid-cols-2 [&>li]:border-b [&>li]:border-sand lg:[&>li:nth-child(odd)]:border-r">
                          {alerting.map(renderScreenRow)}
                        </ul>
                      )}
                      {fine.length > 0 && (
                        <details className="card group overflow-hidden">
                          <summary className="flex cursor-pointer list-none items-center gap-2 px-4 py-3 text-sm font-bold text-ink [&::-webkit-details-marker]:hidden">
                            <span className="h-2.5 w-2.5 rounded-full bg-emerald-500" />
                            {fine.length} écran{fine.length > 1 ? 's' : ''} sans problème
                            <ChevronRight className="ml-auto h-4 w-4 text-muted transition group-open:rotate-90" />
                          </summary>
                          <ul className="grid border-t border-sand lg:grid-cols-2 [&>li]:border-b [&>li]:border-sand lg:[&>li:nth-child(odd)]:border-r">{fine.map(renderScreenRow)}</ul>
                        </details>
                      )}
                    </>
                  );
                })()}
              </section>
            ))
          )}
        </div>
      )}

      {/* --- Captures d'écran simultanées d'un restaurant (effacées à la fermeture) --- */}
      <ScreenShots
        open={shotGroup !== null}
        onClose={() => setShotGroup(null)}
        title={shotGroup ? groupById.get(shotGroup)?.name || 'Restaurant' : ''}
        screens={shotGroup ? screens.filter(scr => groupIdOf(scr) === shotGroup) : []}
        configurations={configurations}
        now={now}
      />

      {/* --- Mises à jour des lecteurs --- */}
      {tab === 'players' && <PlayerUpdates screens={screens} groups={groups} configurations={configurations} now={now} onChanged={onChanged} />}

      {/* --- Historique : par jour, en clair ; les nuits (restaurant fermé) ne sont pas des coupures --- */}
      {tab === 'history' && (
        <section className="space-y-3">
          {journal.available ? (
            (() => {
              const list = events.filter(e => {
                if (journalFilter === 'all') return true;
                if (journalFilter === 'outage') return e.kind === 'outage' && !isNightOutage(e, groupOfScreen(e.screen_id));
                if (journalFilter === 'content') return e.kind === 'content' || e.kind === 'assign';
                return e.kind === journalFilter;
              });
              return (
                <>
                  <div className="no-scrollbar -mx-1 overflow-x-auto px-1">
                    <Segmented
                      size="sm"
                      value={journalFilter}
                      onChange={v => {
                        setJournalFilter(v);
                        setHistoryLimit(60);
                      }}
                      options={[
                        { value: 'all', label: 'Tout' },
                        { value: 'outage', label: 'Coupures' },
                        { value: 'error', label: 'Erreurs' },
                        { value: 'command', label: 'Commandes' },
                        { value: 'content', label: 'Contenu' },
                      ]}
                    />
                  </div>
                  <EventList events={list.slice(0, historyLimit)} onOpen={setOpenScreenId} groupOf={groupOfScreen} />
                  {list.length > historyLimit && (
                    <Button block variant="secondary" onClick={() => setHistoryLimit(n => n + 60)}>
                      Voir plus
                    </Button>
                  )}
                </>
              );
            })()
          ) : log.length === 0 ? (
            <p className="card px-4 py-5 text-center text-sm text-muted">En attente du prochain signal…</p>
          ) : (
            <ul className="card divide-y divide-sand">
              {log.map((e, i) => (
                <li key={`${e.at}-${e.screenId}-${i}`} className="flex items-center gap-3 px-4 py-2.5 text-sm">
                  <span className="w-12 flex-shrink-0 tabular-nums text-muted">{new Date(e.at).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}</span>
                  <span className={cn('h-2 w-2 flex-shrink-0 rounded-full', e.kind === 'offline' ? 'bg-red-500' : e.kind === 'content' ? 'bg-brand' : 'bg-online')} />
                  <span className="min-w-0 flex-1 truncate">
                    <span className="font-bold text-ink">{e.screenId}</span>{' '}
                    <span className="text-muted">
                      {e.kind === 'ping' ? 'signal' : e.kind === 'online' ? 'reconnecté' : e.kind === 'offline' ? 'perdu' : 'contenu modifié'}
                    </span>
                  </span>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      {/* --- Fiche diagnostic d'un écran --- */}
      <Modal
        open={!!openScreen}
        onClose={() => setOpenScreenId(null)}
        size="lg"
        title={openScreen?.id}
        subtitle={openScreen ? (placeOf(openScreen).group ? `${placeOf(openScreen).group!.name} · ${placeOf(openScreen).config?.name}` : 'En attente') : undefined}
        leading={openScreen ? <StatusDot online={isOnline(openScreen.last_ping, now)} sleeping={openScreen.power_state === 'sleep'} className="ml-1" /> : undefined}
        footer={
          openScreen && (
            <div className="flex flex-wrap gap-2">
              <Button variant="secondary" size="sm" icon={<ClipboardCopy className="h-4 w-4" />} onClick={() => copy(screenReport(openScreen))}>
                Rapport
              </Button>
              <Button
                variant="secondary"
                size="sm"
                icon={<RefreshCw className="h-4 w-4" />}
                onClick={() => testUrls(parsePlaylist(openScreen.video_url).map(transformStorageUrl))}
              >
                Tester
              </Button>
              {openScreen.configuration_id && (
                <Button
                  variant="dangerSoft"
                  size="sm"
                  icon={<Undo2 className="h-4 w-4" />}
                  className="ml-auto"
                  onClick={() =>
                    runFix(
                      `sheet:${openScreen.id}`,
                      {
                        label: 'Retirer du mur',
                        danger: true,
                        message: `${openScreen.id} quitte son mur et repasse en attente : il n’affichera plus rien.`,
                        run: async () => must(await sbClient.from('screens_config').update(UNASSIGNED).eq('id', openScreen.id)),
                      },
                      openScreen.id,
                    )
                  }
                >
                  Retirer du mur
                </Button>
              )}
            </div>
          )
        }
      >
        {openScreen && renderScreenSheet(openScreen)}
      </Modal>
    </div>
  );

  /** Détail sans le nom du restaurant (déjà en titre de la carte). */
  const shortDetail = (i: Issue) => {
    const g = groups.find(x => i.detail.startsWith(`${x.name} · `) || i.detail === x.name);
    return g ? i.detail.slice(g.name.length).replace(/^ · /, '') : i.detail;
  };

  /** Une ligne « à traiter » : quoi et où ; au toucher, que faire et les mesures. Les boutons restent visibles. */
  function renderIssueRow(row: IssueRow) {
    const single = row.items.length === 1 ? row.items[0] : null;
    const fixes = single?.fixable ? fixesFor(single) : [];
    const nav = navFor(row.items[0]);
    const screensInRow = row.items.filter(i => i.screenId);
    const open = openRow === row.key;
    const detail = single ? shortDetail(single) : '';
    const more = [...new Set(row.items.map(i => i.more).filter(Boolean))].join(' · ');
    return (
      <li key={row.key} className="px-4 py-3">
        <button type="button" onClick={() => setOpenRow(open ? null : row.key)} aria-expanded={open} className="flex w-full items-start gap-3 text-left">
          <span className={cn('mt-[7px] h-2.5 w-2.5 flex-shrink-0 rounded-full', row.severity === 'critical' ? 'bg-red-500' : row.severity === 'warning' ? 'bg-amber-500' : 'bg-sky-500')} />
          <span className="min-w-0 flex-1">
            <span className="block text-[15px] font-bold leading-snug text-ink">
              {row.title}
              {row.items.length > 1 && <span className="ml-1.5 font-semibold text-muted">· {row.items.length}</span>}
            </span>
            {detail && <span className="block break-words text-sm text-muted">{detail}</span>}
          </span>
          <ChevronRight className={cn('mt-0.5 h-4.5 w-4.5 flex-shrink-0 text-muted transition', open && 'rotate-90')} />
        </button>
        <div className="space-y-2 pl-[22px]">
          {open && (
            <div className="mt-2 space-y-1 rounded-xl bg-cream/70 px-3 py-2 text-[13px] leading-snug text-ink/80">
              <p>{ADVICE[row.kind]}</p>
              {more && <p className="text-muted">{more}</p>}
            </div>
          )}
          {screensInRow.length > 0 && !(single && screensInRow.length === 1 && !open && detail.includes(single.screenId!)) && (
            <div className="mt-2 flex flex-wrap gap-1.5">
              {screensInRow.map(i => (
                <button
                  key={i.id}
                  type="button"
                  onClick={() => setOpenScreenId(i.screenId!)}
                  title={i.detail}
                  className="inline-flex min-h-8 max-w-full items-center gap-1 rounded-lg bg-sand px-2 py-1 text-xs font-extrabold text-ink transition hover:bg-brand-50 hover:text-brand-800"
                >
                  <span className="truncate">{i.screenId}</span>
                  <ChevronRight className="h-3.5 w-3.5 flex-shrink-0 text-muted" />
                </button>
              ))}
            </div>
          )}
          {(fixes.length > 0 || nav) && (
            <div className="flex flex-wrap gap-1.5 pt-0.5">
              {fixes.map(f => (
                <Button
                  key={f.label}
                  size="sm"
                  variant={f.danger ? 'dangerSoft' : 'soft'}
                  icon={<Wrench className="h-3.5 w-3.5" />}
                  loading={fixing === `${single!.id}:${f.label}`}
                  onClick={() => runFix(`${single!.id}:${f.label}`, f, `${single!.screenId ?? ''} ${single!.title}`.trim())}
                >
                  {f.label}
                </Button>
              ))}
              {nav && (
                <Button size="sm" variant="secondary" icon={nav.icon} onClick={nav.run}>
                  {nav.label}
                </Button>
              )}
            </div>
          )}
        </div>
      </li>
    );
  }

  /** Une ligne de la liste des écrans : nom, problème principal (ou mur), dernier signal. */
  function renderScreenRow(s: AppScreen) {
    const { config, group } = placeOf(s);
    const worst = worstOf(s.id);
    const list = issuesOf(s.id).filter(i => i.severity !== 'info');
    const top = [...list].sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity])[0];
    return (
      <li key={s.id}>
        <button type="button" onClick={() => setOpenScreenId(s.id)} className="flex w-full items-center gap-3 px-4 py-3 text-left transition hover:bg-cream/70">
          <StatusDot online={isOnline(s.last_ping, now)} sleeping={s.power_state === 'sleep'} />
          <span className="min-w-0 flex-1">
            <span className="block truncate text-[15px] font-bold text-ink">{s.id}</span>
            <span className={cn('block truncate text-xs', top ? cn('font-semibold', SEVERITY_TEXT[top.severity]) : 'text-muted')}>
              {top ? `${top.title}${list.length > 1 ? ` · +${list.length - 1}` : ''}` : group ? config?.name : 'En attente'}
            </span>
          </span>
          <span className="hidden text-xs tabular-nums text-muted sm:block">{timeAgo(s.last_ping, now)}</span>
          {worst && worst !== 'info' && <span className={cn('h-2.5 w-2.5 flex-shrink-0 rounded-full', worst === 'critical' ? 'bg-red-500' : 'bg-amber-500')} />}
          <ChevronRight className="h-4.5 w-4.5 flex-shrink-0 text-muted" />
        </button>
      </li>
    );
  }

  function renderScreenSheet(s: AppScreen) {
    const { config, group } = placeOf(s);
    const on = isOnline(s.last_ping, now);
    const playlist = parsePlaylist(s.video_url);
    const owner = s.user_id ? accounts.find(a => a.id === s.user_id)?.email || 'Compte inconnu' : '—';
    const list = [...issuesOf(s.id)].sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity]);
    const toFix = list.filter(i => i.severity !== 'info');
    const avail = availability(s, events, now, group);
    const pending = !!s.command_id && s.command_id !== s.command_ack;
    const screenEvents = events.filter(e => e.screen_id === s.id).slice(0, 12);
    const open = group ? isOpenAt(group) : true;
    const hoursDiffer = !!group && (hhmm(s.opening_time) !== hhmm(group.open_time) || hhmm(s.closing_time) !== hhmm(group.close_time));

    // Bandeau d'état : la réponse à « est-ce que ça marche ? », en une ligne.
    const status: { tone: 'ok' | 'warn' | 'bad' | 'off'; title: string; text?: string } = !on
      ? open && config
        ? { tone: 'bad', title: 'Hors ligne', text: `Dernier signal ${timeAgo(s.last_ping, now)} · le restaurant est ouvert` }
        : { tone: 'off', title: config ? 'Éteinte · restaurant fermé' : 'Hors ligne', text: `Dernier signal ${timeAgo(s.last_ping, now)}` }
      : s.power_state === 'sleep'
        ? { tone: 'off', title: 'En veille', text: `Rallumage à ${hhmm(s.opening_time)}` }
        : toFix.length
          ? {
              tone: toFix[0].severity === 'critical' ? 'bad' : 'warn',
              title: toFix.length > 1 ? `${toFix.length} problèmes` : toFix[0].title,
              text: toFix.length > 1 ? toFix.map(i => i.title).join(' · ') : toFix[0].detail,
            }
          : { tone: 'ok', title: 'Fonctionne normalement', text: playlist.length ? `${playlist.length} média${playlist.length > 1 ? 's' : ''} en diffusion` : undefined };
    const STATUS_UI = {
      ok: { box: 'bg-emerald-50 text-emerald-800', icon: <CheckCircle2 className="h-5 w-5" /> },
      warn: { box: 'bg-amber-50 text-amber-800', icon: <AlertTriangle className="h-5 w-5" /> },
      bad: { box: 'bg-red-50 text-red-700', icon: <AlertOctagon className="h-5 w-5" /> },
      off: { box: 'bg-indigo-50 text-indigo-800', icon: <Moon className="h-5 w-5" /> },
    }[status.tone];

    return (
      <div className="space-y-5">
        <div className={cn('rounded-2xl p-4', STATUS_UI.box)}>
          <p className="flex items-center gap-2 text-base font-extrabold">
            {STATUS_UI.icon}
            {status.title}
          </p>
          {status.text && <p className="mt-0.5 break-words text-sm opacity-90">{status.text}</p>}
        </div>

        {/* Problèmes de cet écran : que faire, et le bouton pour le faire */}
        {toFix.length > 0 && (
          <ul className="divide-y divide-sand rounded-2xl border border-sand">
            {toFix.map(i => {
              const fixes = i.fixable ? fixesFor(i) : [];
              const nav = navFor(i);
              return (
                <li key={i.id} className="space-y-1.5 p-3.5">
                  <p className={cn('flex items-center gap-1.5 text-sm font-bold', SEVERITY_TEXT[i.severity])}>
                    {i.severity === 'critical' ? <AlertOctagon className="h-4 w-4" /> : <AlertTriangle className="h-4 w-4" />}
                    {i.title}
                  </p>
                  <p className="text-[13px] leading-snug text-ink/80">
                    <span className="font-bold text-brand-800">Que faire · </span>
                    {ADVICE[i.kind]}
                  </p>
                  {(fixes.length > 0 || (nav && nav.label !== 'Voir le mur' && nav.label !== 'Diffuser')) && (
                    <div className="flex flex-wrap gap-1.5">
                      {fixes.map(f => (
                        <Button
                          key={f.label}
                          size="sm"
                          variant={f.danger ? 'dangerSoft' : 'soft'}
                          icon={<Wrench className="h-3.5 w-3.5" />}
                          loading={fixing === `${i.id}:${f.label}`}
                          onClick={() => runFix(`${i.id}:${f.label}`, f, `${s.id} ${i.title}`)}
                        >
                          {f.label}
                        </Button>
                      ))}
                      {nav && nav.label !== 'Voir le mur' && nav.label !== 'Diffuser' && (
                        <Button size="sm" variant="secondary" icon={nav.icon} onClick={nav.run}>
                          {nav.label}
                        </Button>
                      )}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}

        {config && (
          <div className="grid grid-cols-2 gap-2">
            <Button variant="soft" size="sm" icon={<Rocket className="h-4 w-4" />} onClick={() => onBroadcast(config.id)}>
              Diffuser
            </Button>
            <Button variant="secondary" size="sm" icon={<LayoutGrid className="h-4 w-4" />} onClick={() => onOpenWall(config.id)}>
              Voir le mur
            </Button>
          </div>
        )}

        {/* Ce qui est diffusé */}
        <div className="space-y-2">
          <p className="px-1 text-sm font-bold text-ink">En diffusion</p>
          {playlist.length === 0 ? (
            <p className="rounded-2xl bg-red-50 px-4 py-3 text-sm font-semibold text-red-700">Aucun média · écran noir</p>
          ) : (
            <ol className="divide-y divide-sand rounded-2xl border border-sand">
              {playlist.map((url, i) => {
                const direct = transformStorageUrl(url);
                const st = media[direct];
                const name = library.videos.find(v => v.url === url)?.name;
                return (
                  <li key={`${url}-${i}`} className="flex items-center gap-3 px-3 py-2.5">
                    <span className="w-5 text-center text-xs font-black text-muted">{i + 1}</span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-bold text-ink">{name || shortUrl(url)}</span>
                      <span className="block text-xs text-muted">
                        {!st ? 'Non testé' : st.state === 'pending' ? 'Test…' : st.state === 'ok' ? `${formatDuration(st.duration)} · ${st.width}×${st.height}` : st.state === 'timeout' ? 'Chargement lent' : 'Inaccessible'}
                        {!name && ' · lien externe'}
                      </span>
                    </span>
                    {!st || st.state === 'pending' ? (
                      <Loader2 className={cn('h-4.5 w-4.5 text-muted', st && 'animate-spin')} />
                    ) : st.state === 'ok' ? (
                      <CheckCircle2 className="h-5 w-5 text-emerald-600" />
                    ) : (
                      <XCircle className="h-5 w-5 text-red-600" />
                    )}
                    <a href={direct} target="_blank" rel="noreferrer" className="flex h-8 w-8 items-center justify-center rounded-xl text-muted hover:bg-sand" aria-label="Ouvrir le média" title="Ouvrir">
                      <ExternalLink className="h-4 w-4" />
                    </a>
                  </li>
                );
              })}
            </ol>
          )}
        </div>

        {/* Commandes à distance */}
        <div className="space-y-2">
          <p className="px-1 text-sm font-bold text-ink">Commandes</p>
          <div className="grid grid-cols-2 gap-2">
            <Button variant="secondary" icon={<Power className="h-4 w-4" />} disabled={pending} onClick={() => sendCommand(s, 'reload')}>
              Redémarrer
            </Button>
            <Button variant="secondary" icon={<Eraser className="h-4 w-4" />} disabled={pending} onClick={() => sendCommand(s, 'clear_cache')}>
              Vider le cache
            </Button>
            {/* Lecteur 1.12+ : SYNK comme application d'accueil de la TV */}
            {supports(s, 'home') && healthOf(s)?.home === false && healthOf(s)?.boot !== true && (
              <div className="col-span-2 flex items-center gap-3 rounded-2xl border border-line bg-white p-3">
                <House className="h-5 w-5 flex-shrink-0 text-brand" />
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-bold text-ink">Écran d’accueil</span>
                  <span className="block text-xs font-semibold text-amber-700">SYNK ne démarre pas encore tout seul</span>
                </span>
                <Button size="sm" variant="soft" disabled={pending} onClick={() => sendCommand(s, 'home_setup')}>
                  Proposer
                </Button>
              </div>
            )}
            {/* Lecteur 1.13+ : rendre l'écran d'accueil à la TV, à distance (personne n'est enfermé) */}
            {supports(s, 'homeRelease') && healthOf(s)?.home === true && (
              <div className="col-span-2 flex items-center gap-3 rounded-2xl border border-line bg-white p-3">
                <House className="h-5 w-5 flex-shrink-0 text-brand" />
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-bold text-ink">Écran d’accueil</span>
                  <span className="block text-xs font-semibold text-emerald-700">La TV démarre sur SYNK</span>
                </span>
                <Button size="sm" variant="secondary" disabled={pending} onClick={() => sendCommand(s, 'home_release')}>
                  Rendre
                </Button>
              </div>
            )}
            {/* Lecteur 1.7+ : extinction réelle de l'écran hors horaires */}
            {supports(s, 'power') && (
              <div className="col-span-2 flex items-center gap-3 rounded-2xl border border-line bg-white p-3">
                <Moon className="h-5 w-5 flex-shrink-0 text-brand" />
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-bold text-ink">La nuit</span>
                  <span className={cn('block text-xs font-semibold', s.screen_off ? 'text-emerald-700' : 'text-amber-700')}>
                    {s.screen_off ? 'L’écran s’éteint vraiment' : 'Écran noir mais encore éclairé'}
                  </span>
                </span>
                {!s.screen_off && (
                  <Button size="sm" variant="soft" disabled={pending} onClick={() => sendCommand(s, 'power_setup')}>
                    Autoriser
                  </Button>
                )}
              </div>
            )}
            {/* Lecteur 1.4+ : la TV revient à l'écran QR code */}
            {supports(s, 'unpair') && (
              <Button variant="dangerSoft" className="col-span-2" icon={<Unplug className="h-4 w-4" />} disabled={pending} onClick={() => sendCommand(s, 'unpair')}>
                Déconnecter la TV
              </Button>
            )}
          </div>
          {pending && (
            <div className="flex items-center gap-2 rounded-2xl bg-amber-50 py-1.5 pl-3 pr-1.5 text-sm font-semibold text-amber-700">
              <Loader2 className="h-4 w-4 flex-shrink-0 animate-spin" />
              <span className="min-w-0 flex-1">
                {commandLabel(s.command)} · en attente{s.command_at ? ` depuis ${timeAgo(s.command_at, now).replace('il y a ', '')}` : ''}
                {!on && ' · écran hors ligne'}
              </span>
              <Button size="sm" variant="ghost" icon={<X className="h-4 w-4" />} onClick={() => cancelCommand(s)}>
                Annuler
              </Button>
            </div>
          )}
          {!pending && s.command_ack_at && (
            <p className="px-1 text-xs text-muted">
              Dernière : {commandLabel(s.command)} · exécutée {timeAgo(s.command_ack_at, now)}
            </p>
          )}
        </div>

        {/* Voyants essentiels ; le reste dans « Détails techniques » */}
        <HealthGrid
          s={s}
          online={on}
          now={now}
          essentials
          refreshing={pending && s.command === 'health'}
          onRefresh={supports(s, 'health') && on ? () => refreshHealth(s) : undefined}
        />

        <details className="group rounded-2xl border border-sand">
          <summary className="flex cursor-pointer list-none items-center gap-2 px-3.5 py-3 text-sm font-bold text-ink [&::-webkit-details-marker]:hidden">
            <Cpu className="h-4 w-4 text-muted" />
            Détails techniques
            <ChevronRight className="ml-auto h-4 w-4 text-muted transition group-open:rotate-90" />
          </summary>
          <div className="space-y-3 border-t border-sand p-3">
            {healthOf(s) && <HealthTiles lights={healthLights(healthOf(s)!)} dim={!on} />}
            <dl className="divide-y divide-sand rounded-2xl border border-sand">
              <Row label="Dernier signal" value={s.last_ping ? `${timeAgo(s.last_ping, now)} · ${new Date(s.last_ping).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'medium' })}` : 'jamais'} />
              {config && <Row label="Position" value={`${s.pos_x + 1},${s.pos_y + 1} sur ${config.format}`} />}
              {group && <Row label="Horaires du restaurant" value={`${hhmm(group.open_time)} – ${hhmm(group.close_time)} · ${open ? 'ouvert' : 'fermé'}`} />}
              <Row label="Horaires de l’écran" value={`${hhmm(s.opening_time)} – ${hhmm(s.closing_time)}${hoursDiffer ? ' · différents du restaurant' : ''}`} danger={hoursDiffer} />
              {journal.available && (
                <Row
                  label="Disponibilité 7 j"
                  value={`${avail.percent.toFixed(1)} % pendant l’ouverture${avail.outages ? ` · ${avail.outages} coupure${avail.outages > 1 ? 's' : ''} · ${formatSpan(avail.downMs)}` : ''}`}
                  danger={avail.percent < 95}
                />
              )}
              <Row label="Lecteur" value={`${s.player_version || 'ancien lecteur'}${s.rotation ? ` · image tournée de ${s.rotation}°` : ''}`} />
              {s.device_model && <Row label="Appareil" value={s.device_model} />}
              {s.booted_at && <Row label="Démarré" value={timeAgo(s.booted_at, now)} />}
              <Row label="Compte" value={owner} />
              <Row label="Musique" value={s.audio_url ? shortUrl(s.audio_url) : '—'} />
              {s.last_error && (
                <Row
                  label={isStaleError(s, now) ? 'Ancienne erreur' : 'Erreur'}
                  value={`${friendlyError(s.last_error)}${s.last_error_at ? ` · ${timeAgo(s.last_error_at, now)}` : ''}`}
                  danger={!isStaleError(s, now)}
                />
              )}
            </dl>
            <button type="button" onClick={() => copy(s.id)} className="inline-flex items-center gap-1.5 rounded-full px-2 py-1 text-xs font-semibold text-muted hover:bg-sand">
              <Copy className="h-3.5 w-3.5" /> Copier l’identifiant
            </button>
          </div>
        </details>

        {screenEvents.length > 0 && (
          <div className="space-y-2">
            <p className="px-1 text-sm font-bold text-ink">Historique</p>
            <EventList events={screenEvents} compact groupOf={() => group} />
          </div>
        )}
      </div>
    );
  }
}

function Row({ label, value, danger }: { label: string; value: string; danger?: boolean }) {
  return (
    <div className="flex items-start justify-between gap-4 px-3.5 py-2.5 text-sm">
      <dt className="flex-shrink-0 text-muted">{label}</dt>
      <dd className={cn('min-w-0 break-words text-right font-semibold', danger ? 'text-red-600' : 'text-ink')}>{value}</dd>
    </div>
  );
}

const EVENT_DOT: Record<ScreenEvent['kind'], string> = {
  outage: 'bg-red-500',
  boot: 'bg-sky-500',
  error: 'bg-amber-500',
  command: 'bg-violet-500',
  content: 'bg-brand',
  assign: 'bg-muted',
  power: 'bg-indigo-400',
};

/** « Aujourd'hui », « Hier », sinon « lundi 28 novembre ». */
const dayLabel = (d: Date) => {
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const day = new Date(d);
  day.setHours(0, 0, 0, 0);
  const diff = Math.round((today.getTime() - day.getTime()) / 86_400_000);
  if (diff === 0) return 'Aujourd’hui';
  if (diff === 1) return 'Hier';
  return d.toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long' });
};

/** Journal groupé par jour, en clair ; les extinctions de nuit sont grisées (ce ne sont pas des pannes). */
function EventList({
  events,
  onOpen,
  compact,
  groupOf,
}: {
  events: ScreenEvent[];
  onOpen?: (id: string) => void;
  compact?: boolean;
  groupOf: (screenId: string) => Group | undefined;
}) {
  if (events.length === 0) return <p className="card px-4 py-5 text-center text-sm text-muted">Aucun événement</p>;
  const days: { label: string; items: ScreenEvent[] }[] = [];
  for (const e of events) {
    const label = dayLabel(new Date(e.created_at));
    const last = days[days.length - 1];
    if (last && last.label === label) last.items.push(e);
    else days.push({ label, items: [e] });
  }
  return (
    <div className={cn('overflow-hidden', compact ? 'rounded-2xl border border-sand' : 'card')}>
      {days.map(day => (
        <div key={day.label}>
          <p className="border-b border-sand bg-cream/70 px-4 py-1.5 text-xs font-extrabold capitalize text-muted">{day.label}</p>
          <ul className="divide-y divide-sand">
            {day.items.map(e => {
              const night = isNightOutage(e, groupOf(e.screen_id));
              const when = new Date(e.created_at).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
              return (
                <li key={e.id}>
                  <button
                    type="button"
                    disabled={!onOpen || !e.screen_id}
                    onClick={() => onOpen?.(e.screen_id)}
                    className={cn('flex w-full items-start gap-3 px-4 py-2.5 text-left text-sm transition enabled:hover:bg-cream/70', night && 'opacity-60')}
                  >
                    <span className="w-11 flex-shrink-0 pt-px text-xs tabular-nums text-muted">{when}</span>
                    <span className={cn('mt-1.5 h-2 w-2 flex-shrink-0 rounded-full', night ? 'bg-indigo-300' : EVENT_DOT[e.kind])} />
                    <span className="min-w-0 flex-1">
                      {!compact && <span className="font-bold text-ink">{e.screen_id || 'Serveur'} </span>}
                      <span className={cn(compact ? 'text-ink' : 'text-muted')}>{eventText(e, groupOf(e.screen_id))}</span>
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      ))}
    </div>
  );
}

/** Voyants d'un écran (lecteur 1.8+), mesurés toutes les 30 min ou à la demande. `essentials` : l'essentiel et ce qui ne va pas. */
function HealthGrid({
  s,
  online,
  now,
  refreshing,
  onRefresh,
  essentials,
}: {
  s: AppScreen;
  online: boolean;
  now: number;
  refreshing: boolean;
  onRefresh?: () => void;
  essentials?: boolean;
}) {
  const h = healthOf(s);
  if (!h) {
    return <p className="rounded-2xl bg-cream px-4 py-3 text-sm text-muted">Voyants détaillés : lecteur 1.8 ou plus récent requis.</p>;
  }
  const all = healthLights(h);
  const lights = essentials ? all.filter(l => ['net', 'play', 'sync'].includes(l.key) || l.tone === 'bad' || l.tone === 'warn') : all;
  return (
    <HealthTiles
      lights={lights}
      dim={!online}
      header={
        <div className="flex items-center justify-between gap-2 px-1">
          <p className="text-sm font-bold text-ink">
            Voyants
            <span className="ml-1.5 text-xs font-semibold text-muted">
              {!online ? '· avant la coupure' : h.at ? `· mesurés ${timeAgo(h.at, now)}` : ''}
            </span>
          </p>
          {onRefresh && (
            <Button size="sm" variant="ghost" icon={<RefreshCw className={cn('h-4 w-4', refreshing && 'animate-spin')} />} disabled={refreshing} onClick={onRefresh}>
              Actualiser
            </Button>
          )}
        </div>
      }
    />
  );
}
