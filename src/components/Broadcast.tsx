import { useEffect, useMemo, useState, type Dispatch, type ReactNode, type SetStateAction } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Check,
  Clock,
  Film,
  Library,
  Link2,
  MonitorPlay,
  Monitor,
  Moon,
  Music2,
  Plus,
  Search,
  Sun,
  Trash2,
  ChevronLeft,
  ExternalLink,
  Image as ImageIcon,
} from 'lucide-react';
import { sbClient } from '../lib/supabase';
import Schedules from './Schedules';
import { albumsForGroups } from '../lib/library';
import { FORMAT_SHORT, SLOT_ORDER, resolveFormat, sameWall, usageFormats, versionFor, type VersionStatus } from '../lib/videoFormat';
import { errorMessage, mustAll, useLibrary, useVideoAnalyses } from '../lib/data';
import { FORMATS, IMAGE_SECONDS, fileNameFromUrl, isImageUrl, isOnline, isSeparateWall, parseFormat, parsePlaylist, playlistHasImages, transformStorageUrl } from '../lib/media';
import { supports, supportsImages } from '../lib/playerRelease';
import type { AppScreen, Configuration, Group, GroupMode } from '../lib/types';
import { Badge, Button, EmptyState, IconButton, Input, Modal, PageTitle, Segmented, Spinner, StatusDot, Switch, cn, useFeedback } from './ui';
import { readTiles, refreshTileMaps } from '../lib/tiles';

interface BroadcastProps {
  /** Mur à ouvrir directement (depuis le tableau de bord) */
  focusConfigId?: string | null;
  groups: Group[];
  configurations: Configuration[];
  screens: AppScreen[];
  isSuperAdmin: boolean;
  loading: boolean;
  now: number;
  onSaved: () => void;
  /** Ouvre le mur dans « Écrans » (grille, positions, semaine). */
  onOpenWall: (configId: string) => void;
  attributionInputs: Record<string, string>;
  setAttributionInputs: Dispatch<SetStateAction<Record<string, string>>>;
  groupModes: Record<string, GroupMode>;
  setGroupModes: Dispatch<SetStateAction<Record<string, GroupMode>>>;
}

type EditKey = 'schedule' | 'audio' | 'video';

const audioKeyOf = (configId: string) => `${configId}-restaurant-audio`;
const globalVideoKeyOf = (configId: string) => `${configId}-global-video`;
const screenVideoKeyOf = (screenId: string) => `${screenId}-video`;
const hhmm = (t: string | null | undefined, fallback: string) => (t ? t.slice(0, 5) : fallback);

export default function Broadcast({
  focusConfigId = null,
  groups,
  configurations,
  screens,
  isSuperAdmin,
  loading,
  now,
  onSaved,
  onOpenWall,
  attributionInputs,
  setAttributionInputs,
  groupModes,
  setGroupModes,
}: BroadcastProps) {
  const { toast, confirm } = useFeedback();
  const library = useLibrary();

  const [scheduleInputs, setScheduleInputs] = useState<Record<string, { open: string; close: string }>>({});
  const [selectedConfigs, setSelectedConfigs] = useState<Record<string, boolean>>(() => (focusConfigId ? { [focusConfigId]: true } : {}));
  const [isSaving, setIsSaving] = useState(false);
  const [formatFilter, setFormatFilter] = useState('');
  const [restaurantSearch, setRestaurantSearch] = useState('');
  const [activeEdits, setActiveEdits] = useState<Record<EditKey, boolean>>({ schedule: false, audio: false, video: false });
  const [videoModes, setVideoModes] = useState<Record<string, 'library' | 'manual'>>({});
  const [manualInputs, setManualInputs] = useState<Record<string, string>>({});
  const [videoPickerTarget, setVideoPickerTarget] = useState<string | null>(null);
  const [openedAlbumId, setOpenedAlbumId] = useState<string | null>(null);
  const [justAdded, setJustAdded] = useState<string | null>(null);
  const [addedCampaign, setAddedCampaign] = useState(false);

  const groupById = useMemo(() => new Map(groups.map(g => [g.id, g])), [groups]);

  // Champs = ce que diffusent réellement les écrans, tant qu'on ne modifie pas la section :
  // une programmation qui change la playlist à 11 h, ou une autre personne qui valide, s'affiche aussitôt.
  // (Avant : les champs gardaient l'ancienne valeur et l'app montrait une playlist qui n'était plus diffusée.)
  useEffect(() => {
    setScheduleInputs(prev => {
      let changed = false;
      const next = { ...prev };
      configurations.forEach(c => {
        const g = groupById.get(c.group_id);
        const live = { open: hhmm(g?.open_time, '08:00'), close: hhmm(g?.close_time, '22:00') };
        if (!next[c.id] || (!activeEdits.schedule && (next[c.id].open !== live.open || next[c.id].close !== live.close))) {
          next[c.id] = live;
          changed = true;
        }
      });
      return changed ? next : prev;
    });

    setAttributionInputs(prev => {
      let changed = false;
      const next = { ...prev };
      const fill = (key: string, value: string | null | undefined, editing: boolean) => {
        const v = value || '';
        if (next[key] === undefined || (!editing && next[key] !== v)) {
          next[key] = v;
          changed = true;
        }
      };
      configurations.forEach(c => {
        const inConfig = screens.filter(s => s.configuration_id === c.id);
        if (inConfig.length === 0) return;
        const master = inConfig.find(s => s.pos_x === 0 && s.pos_y === 0) || inConfig[0];
        fill(audioKeyOf(c.id), master?.audio_url, activeEdits.audio);
        fill(globalVideoKeyOf(c.id), master?.video_url, activeEdits.video);
        inConfig.forEach(s => fill(screenVideoKeyOf(s.id), s.video_url, activeEdits.video));
      });
      return changed ? next : prev;
    });
  }, [configurations, screens, groupById, setAttributionInputs, activeEdits]);

  // Mur ouvert depuis le tableau de bord : on fait défiler jusqu'à son réglage.
  useEffect(() => {
    if (!focusConfigId) return;
    const t = setTimeout(() => document.getElementById('broadcast-workspace')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 350);
    return () => clearTimeout(t);
  }, [focusConfigId]);

  // Client avec une seule configuration : pré-sélection automatique.
  useEffect(() => {
    if (!isSuperAdmin && configurations.length === 1) {
      setSelectedConfigs(prev => (Object.keys(prev).length === 0 ? { [configurations[0].id]: true } : prev));
    }
  }, [isSuperAdmin, configurations]);

  /**
   * Mode du mur : choisi à la main, sinon déduit de ce que diffusent ses écrans
   * (playlists différentes = « Séparé »). Avant : toujours « Unique » par défaut, et valider
   * la playlist d'un mur « Séparé » donnait à tous ses écrans la même playlist.
   */
  /** Mode enregistré sur les écrans : « Séparé » = écrans réglés en écrans seuls (voir isSeparateWall). */
  const storedModeOf = (configId: string): GroupMode => {
    const config = configurations.find(c => c.id === configId);
    const wall = screens.filter(s => s.configuration_id === configId);
    if (config && isSeparateWall(config.format, wall)) return 'per-screen';
    // Anciens murs « Séparé » (enregistrés avant la correction) : reconnus à leurs playlists différentes.
    return new Set(wall.map(s => parsePlaylist(s.video_url).join(','))).size > 1 ? 'per-screen' : 'global';
  };
  const modeOf = (configId: string): GroupMode => groupModes[configId] || storedModeOf(configId);

  /* ------------------------------ Sélection ------------------------------ */

  // Recherche sur le restaurant et sur le nom du mur.
  const matchesSearch = (c: Configuration) => {
    const q = restaurantSearch.trim().toLowerCase();
    return !q || `${groupById.get(c.group_id)?.name || ''} ${c.name}`.toLowerCase().includes(q);
  };

  const filteredConfigs = configurations.filter(c => (!formatFilter || c.format === formatFilter) && matchesSearch(c));
  const targetConfigIds = Object.keys(selectedConfigs).filter(id => selectedConfigs[id]);
  const selectedCount = targetConfigIds.length;

  // Un seul format à la fois : le premier mur coché le fixe, les autres formats sont bloqués.
  const selectedFormat = configurations.find(c => c.id === targetConfigIds[0])?.format;
  const sameFormatConfigs = filteredConfigs.filter(c => c.format === (selectedFormat || filteredConfigs[0].format));
  const canSelectAll = !!selectedFormat || sameFormatConfigs.length === filteredConfigs.length;

  const allSelected = sameFormatConfigs.length > 0 && sameFormatConfigs.every(c => selectedConfigs[c.id]);

  const wallName = (c: Configuration) => [groupById.get(c.group_id)?.name, c.name].filter(Boolean).join(' · ');

  const selectAllFiltered = async () => {
    const added = sameFormatConfigs.filter(c => !selectedConfigs[c.id]);
    if (selectedCount + added.length > 1) {
      const ok = await confirm({
        title: `Cocher ${selectedCount + added.length} murs ?`,
        message: 'Ils recevront tous les mêmes réglages.',
        confirmLabel: 'Cocher',
      });
      if (!ok) return;
    }
    setSelectedConfigs(prev => ({ ...prev, ...Object.fromEntries(added.map(c => [c.id, true])) }));
  };

  const toggleConfig = async (config: Configuration) => {
    if (selectedConfigs[config.id]) {
      // Clé retirée (et non mise à faux) : un mur recoché repasse en dernier, le premier coché reste la référence.
      setSelectedConfigs(prev => Object.fromEntries(Object.entries(prev).filter(([id]) => id !== config.id)));
      return;
    }
    if (selectedFormat && config.format !== selectedFormat) {
      toast(`Format différent : ${FORMAT_SHORT[selectedFormat] || selectedFormat} seulement`, 'error');
      return;
    }
    if (selectedCount > 0) {
      const ok = await confirm({
        title: `Ajouter « ${wallName(config)} » ?`,
        message: `${selectedCount + 1} murs recevront les mêmes réglages.`,
        confirmLabel: 'Ajouter',
      });
      if (!ok) return;
    }
    setSelectedConfigs(prev => ({ ...prev, [config.id]: true }));
  };

  /* ------------------------------ Saisies ------------------------------ */

  const setEdit = (key: EditKey, value: boolean) => setActiveEdits(prev => ({ ...prev, [key]: value }));

  const updateAttribution = (key: string, value: string) => {
    setAttributionInputs(prev => ({ ...prev, [key]: value }));
    if (key.includes('video')) setEdit('video', true);
    else if (key.includes('audio')) setEdit('audio', true);
  };

  const updateSchedule = (configId: string, type: 'open' | 'close', value: string) => {
    setScheduleInputs(prev => ({ ...prev, [configId]: { ...prev[configId], [type]: value } }));
    setEdit('schedule', true);
  };

  const changeConfigMode = (configId: string, value: GroupMode) => {
    setGroupModes(prev => ({ ...prev, [configId]: value }));
    setEdit('video', true);
  };

  /* ------------------------------ Playlist ------------------------------ */

  const videoNameByUrl = (url: string) => library.videos.find(v => v.url === url.trim())?.name || fileNameFromUrl(url) || 'Média externe';
  const getPlaylist = (key: string) => parsePlaylist(attributionInputs[key]);
  const setPlaylist = (key: string, list: string[]) => updateAttribution(key, list.join(','));

  const addToPlaylist = (key: string, url: string) => {
    const clean = url.trim();
    if (clean) setPlaylist(key, [...getPlaylist(key), clean]);
  };
  const removeFromPlaylist = (key: string, index: number) => setPlaylist(key, getPlaylist(key).filter((_, i) => i !== index));
  const moveInPlaylist = (key: string, index: number, dir: -1 | 1) => {
    const list = getPlaylist(key);
    const target = index + dir;
    if (target < 0 || target >= list.length) return;
    [list[index], list[target]] = [list[target], list[index]];
    setPlaylist(key, list);
  };

  /* ------------------------------ Campagnes : une version par format de mur ------------------------------ */

  const usageByFormat = usageFormats(screens, configurations);
  const formatOfVideo = (v: (typeof library.videos)[number]) =>
    resolveFormat(v, { usage: usageByFormat, albumName: library.albums.find(a => a.id === v.album_id)?.name }).format;

  /**
   * Playlist réellement envoyée à un mur. Plusieurs murs cochés : chacun reçoit la version
   * de son format dans la même campagne (« Hot · 2×2 » pour le carré, « Hot · 1 écran » pour la vitrine).
   * Un seul mur : la playlist telle qu'elle a été composée.
   */
  const versionsFor = (configId: string): { url: string; status: VersionStatus }[] => {
    const list = getPlaylist(globalVideoKeyOf(targetConfigIds[0]));
    const format = configurations.find(c => c.id === configId)?.format;
    if (selectedCount < 2 || !format) return list.map(url => ({ url, status: 'same' as const }));
    return list.map(url => versionFor(url, format, library.videos, formatOfVideo));
  };
  const playlistForConfig = (configId: string) => transformStorageUrl(versionsFor(configId).map(x => x.url).join(','));

  /* ------------------------------ Déploiement ------------------------------ */

  const hasEdits = activeEdits.schedule || activeEdits.audio || activeEdits.video;

  /**
   * Ce qui changerait réellement sur les écrans (comparé à ce qui est enregistré) :
   * le bouton « Valider » ne s'allume que dans ce cas, et dit quoi.
   */
  const pendingChanges = (() => {
    const changes: string[] = [];
    if (selectedCount === 0) return changes;
    const src = targetConfigIds[0];
    const targets = targetConfigIds.map(id => configurations.find(c => c.id === id)).filter((c): c is Configuration => !!c);
    const screensOf = (c: Configuration) => screens.filter(s => s.configuration_id === c.id);

    if (activeEdits.schedule) {
      const sch = scheduleInputs[src];
      const groupIds = new Set(targets.map(c => c.group_id));
      const differs =
        !!sch &&
        ([...groupIds].some(gid => {
          const g = groupById.get(gid);
          return hhmm(g?.open_time, '08:00') !== sch.open || hhmm(g?.close_time, '22:00') !== sch.close;
        }) ||
          screens.some(s => {
            const c = s.configuration_id ? configurations.find(x => x.id === s.configuration_id) : undefined;
            return !!c && groupIds.has(c.group_id) && (hhmm(s.opening_time, '') !== sch.open || hhmm(s.closing_time, '') !== sch.close);
          }));
      if (differs) changes.push('Horaires');
    }

    if (activeEdits.audio) {
      const audio = transformStorageUrl((attributionInputs[audioKeyOf(src)] || '').trim());
      const differs = targets.some(c => {
        const master = screensOf(c).find(s => s.pos_x === 0 && s.pos_y === 0);
        return !!master && (master.audio_url || '') !== audio;
      });
      if (differs) changes.push('Musique');
    }

    if (activeEdits.video) {
      // Mode du mur : comparé à ce que les écrans ont vraiment (écran seul ou morceau du mur).
      const geometryDiffers = targets.some(c => {
        const separate = selectedCount === 1 && modeOf(c.id) === 'per-screen';
        const { rows, cols } = parseFormat(c.format);
        return screensOf(c).some(s => (separate ? s.total_cols * s.total_rows > 1 : s.total_cols !== cols || s.total_rows !== rows));
      });
      if (geometryDiffers) changes.push('Mode');
      const differs = targets.some(c => {
        const globalUrl = playlistForConfig(c.id);
        const perScreen = selectedCount === 1 && modeOf(c.id) === 'per-screen';
        return screensOf(c).some(s => {
          const target = perScreen ? transformStorageUrl((attributionInputs[screenVideoKeyOf(s.id)] || '').trim()) : globalUrl;
          return (s.video_url || '') !== target;
        });
      });
      if (differs) changes.push('Playlist');
    }
    return changes;
  })();
  const canValidate = pendingChanges.length > 0;

  /** Écrans qui recevraient une playlist avec des images alors que leur lecteur ne sait pas les afficher. */
  const screensBlockedByImages = () => {
    if (!activeEdits.video) return [];
    const blocked: string[] = [];
    for (const configId of targetConfigIds) {
      const config = configurations.find(c => c.id === configId);
      if (!config) continue;
      const perScreen = selectedCount === 1 && modeOf(config.id) === 'per-screen';
      for (const s of screens.filter(scr => scr.configuration_id === config.id)) {
        const playlist = perScreen ? attributionInputs[screenVideoKeyOf(s.id)] : playlistForConfig(config.id);
        if (playlistHasImages(playlist) && !supportsImages(s)) blocked.push(s.id);
      }
    }
    return blocked;
  };

  const applyConfig = async () => {
    if (isSaving || selectedCount === 0 || !hasEdits || !canValidate) return;
    // Un ancien lecteur ne sait pas afficher une image : il resterait bloqué en erreur.
    const blocked = screensBlockedByImages();
    if (blocked.length > 0) {
      toast(`Images : lecteur 1.6 requis sur ${blocked.length > 2 ? `${blocked.length} écrans` : blocked.join(', ')}`, 'error');
      return;
    }
    // « Séparé » : avant la 1.14, un écran hors de la place 1 resterait figé → bloqué.
    // Avant la 1.15, il joue mais sans se caler sur les autres → on prévient et on demande.
    if (activeEdits.video && selectedCount === 1 && modeOf(targetConfigIds[0]) === 'per-screen') {
      const wall = screens.filter(s => s.configuration_id === targetConfigIds[0]);
      const names = (list: AppScreen[]) => (list.length > 2 ? `${list.length} écrans` : list.map(s => s.id).join(', '));
      const frozen = wall.filter(s => !(s.pos_x === 0 && s.pos_y === 0) && !supports(s, 'separate'));
      if (frozen.length > 0) {
        toast(`Séparé : lecteur 1.15 requis sur ${names(frozen)} (Suivi → Lecteurs)`, 'error');
        return;
      }
      const unsynced = wall.filter(s => !supports(s, 'separateSync'));
      if (unsynced.length > 0) {
        const ok = await confirm({
          title: 'Écrans pas synchronisés',
          message: `${names(unsynced)} : lecteur 1.15 requis pour démarrer et boucler ensemble. Sans mise à jour, chaque écran joue à son rythme.`,
          confirmLabel: 'Valider quand même',
        });
        if (!ok) return;
      }
    }
    // Plusieurs murs : un média sans version au format d'un mur y serait étiré.
    if (activeEdits.video && selectedCount > 1) {
      const missing = targetConfigIds.flatMap(id => versionsFor(id).filter(x => x.status === 'missing').map(() => id));
      if (missing.length > 0) {
        const formats = [...new Set(missing.map(id => configurations.find(c => c.id === id)?.format).filter(Boolean))] as string[];
        const ok = await confirm({
          title: 'Version manquante',
          message: `Pas de version ${formats.map(f => FORMAT_SHORT[f] || f).join(', ')} pour ${missing.length} média${missing.length > 1 ? 's' : ''} : ${missing.length > 1 ? 'ils seront étirés' : 'il sera étiré'} sur ces murs.`,
          confirmLabel: 'Valider quand même',
        });
        if (!ok) return;
      }
    }
    // Playlist vide = écran noir : on demande confirmation au lieu de le découvrir au restaurant.
    if (activeEdits.video) {
      const empty = targetConfigIds.flatMap(id => {
        const perScreen = selectedCount === 1 && modeOf(id) === 'per-screen';
        return screens
          .filter(s => s.configuration_id === id)
          .filter(s => parsePlaylist(attributionInputs[perScreen ? screenVideoKeyOf(s.id) : globalVideoKeyOf(targetConfigIds[0])]).length === 0)
          .map(s => s.id);
      });
      if (empty.length > 0) {
        const ok = await confirm({
          title: 'Écran noir ?',
          message: `Aucun média pour ${empty.length > 2 ? `${empty.length} écrans` : empty.join(', ')} : ${empty.length > 1 ? 'ils n’afficheront' : 'il n’affichera'} plus rien.`,
          confirmLabel: 'Valider quand même',
          danger: true,
        });
        if (!ok) return;
      }
    }
    // Plusieurs murs : dernier rappel de ce qui change, et où.
    if (selectedCount > 1) {
      const names = targetConfigIds.map(id => configurations.find(c => c.id === id)).filter((c): c is Configuration => !!c).map(wallName);
      const ok = await confirm({
        title: `Valider sur ${selectedCount} murs ?`,
        message: `${pendingChanges.join(', ')} : ${names.join(', ')}`,
        confirmLabel: 'Valider',
      });
      if (!ok) return;
    }
    setIsSaving(true);
    try {
      const queries: PromiseLike<{ error: unknown }>[] = [];
      const sourceConfigId = targetConfigIds[0];

      if (activeEdits.schedule) {
        const schedule = scheduleInputs[sourceConfigId] || { open: '08:00', close: '22:00' };
        const groupIds = Array.from(
          new Set(targetConfigIds.map(cid => configurations.find(c => c.id === cid)?.group_id).filter((g): g is string => !!g)),
        );
        if (groupIds.length > 0) {
          queries.push(sbClient.from('groups').update({ open_time: schedule.open, close_time: schedule.close }).in('id', groupIds));
          // Le lecteur des TV lit les horaires sur l'écran lui-même : on les applique à tous les écrans de ces restaurants.
          const configIdsOfGroups = configurations.filter(c => groupIds.includes(c.group_id)).map(c => c.id);
          if (configIdsOfGroups.length > 0) {
            queries.push(
              sbClient
                .from('screens_config')
                .update({ opening_time: schedule.open.slice(0, 5), closing_time: schedule.close.slice(0, 5) })
                .in('configuration_id', configIdsOfGroups),
            );
          }
        }
      }

      if (activeEdits.video || activeEdits.audio) {
        const restaurantAudioUrl = transformStorageUrl((attributionInputs[audioKeyOf(sourceConfigId)] || '').trim());
        for (const configId of targetConfigIds) {
          const config = configurations.find(c => c.id === configId);
          if (!config) continue;
          const globalVideoUrl = playlistForConfig(config.id);

          const mode = modeOf(config.id);
          const inConfig = screens.filter(s => s.configuration_id === config.id);
          const { rows, cols } = parseFormat(config.format);

          if (selectedCount === 1 && mode === 'per-screen') {
            inConfig.forEach(s => {
              const isMaster = s.pos_x === 0 && s.pos_y === 0;
              // Écran seul (1x1) : vidéo entière, sans découpe ni attente de synchro ; sa place reste celle du mur.
              const payload: Record<string, unknown> = { total_cols: 1, total_rows: 1, pos_x: s.pos_x, pos_y: s.pos_y };
              if (activeEdits.video) payload.video_url = transformStorageUrl((attributionInputs[screenVideoKeyOf(s.id)] || '').trim());
              if (activeEdits.audio) payload.audio_url = isMaster ? restaurantAudioUrl : '';
              queries.push(sbClient.from('screens_config').update(payload).eq('id', s.id));
            });
          } else {
            const masterIds = inConfig.filter(s => s.pos_x === 0 && s.pos_y === 0).map(s => s.id);
            const slaveIds = inConfig.filter(s => !(s.pos_x === 0 && s.pos_y === 0)).map(s => s.id);

            if (masterIds.length > 0) {
              const payload: Record<string, unknown> = { total_cols: cols, total_rows: rows, pos_x: 0, pos_y: 0 };
              if (activeEdits.video) payload.video_url = globalVideoUrl;
              if (activeEdits.audio) payload.audio_url = restaurantAudioUrl;
              queries.push(sbClient.from('screens_config').update(payload).in('id', masterIds));
            }
            if (slaveIds.length > 0) {
              const payload: Record<string, unknown> = { total_cols: cols, total_rows: rows };
              if (activeEdits.video) payload.video_url = globalVideoUrl;
              if (activeEdits.audio) payload.audio_url = '';
              queries.push(sbClient.from('screens_config').update(payload).in('id', slaveIds));
            }
          }
        }
      }

      await mustAll(queries);

      // Mémorise la playlist « normale » de chaque mur (rétablie hors créneaux programmés).
      // Sans incidence si la migration des programmations n'est pas encore passée.
      if (activeEdits.video) {
        const globalIds = targetConfigIds.filter(id => selectedCount > 1 || modeOf(id) === 'global');
        // Une valeur par mur : chacun garde la version de son format.
        const byUrl = new Map<string, string[]>();
        globalIds.forEach(id => byUrl.set(playlistForConfig(id), [...(byUrl.get(playlistForConfig(id)) || []), id]));
        for (const [url, ids] of byUrl) {
          await sbClient.from('configurations').update({ default_video_url: url }).in('id', ids);
        }
      }

      // Morceaux par écran : chaque TV du mur reçoit sa table « vidéo → son morceau ».
      if (activeEdits.video) void refreshTileMaps();
      toast(`Validé · ${pendingChanges.join(', ')}`);
      // Tout est enregistré : plus rien à valider.
      setActiveEdits({ schedule: false, audio: false, video: false });
      onSaved();
    } catch (err) {
      console.error(err);
      toast(`Échec du déploiement : ${errorMessage(err)}`, 'error');
    } finally {
      setIsSaving(false);
    }
  };

  /* ------------------------------ Séparé : mêmes durées ? ------------------------------ */

  // Mur « Séparé » ouvert : durée de chaque média (en-tête des vidéos, mise en cache ; image = 20 s).
  const separateConfig = selectedCount === 1 && modeOf(targetConfigIds[0]) === 'per-screen' ? targetConfigIds[0] : null;
  const separateScreens = separateConfig ? screens.filter(s => s.configuration_id === separateConfig) : [];
  const separateUrls = separateScreens.flatMap(s => parsePlaylist(attributionInputs[screenVideoKeyOf(s.id)]).map(transformStorageUrl));
  const durations = useVideoAnalyses(separateUrls.filter(u => !isImageUrl(u)));
  const durationOf = (url: string): number | undefined => {
    const direct = transformStorageUrl(url);
    if (isImageUrl(direct)) return IMAGE_SECONDS;
    const a = durations.results[direct];
    return a?.ok ? a.duration : undefined;
  };
  const fmtSec = (sec: number) => (sec >= 60 ? `${Math.floor(sec / 60)} min ${String(Math.round(sec % 60)).padStart(2, '0')}` : `${Math.round(sec)} s`);
  /**
   * Les écrans d'un mur « Séparé » se calent média par média : même nombre de médias,
   * et même durée à chaque rang (à 1 s près). Sinon chacun boucle à son rythme.
   */
  const separateWarning = (() => {
    const lists = separateScreens.map(s => ({ id: s.id, urls: parsePlaylist(attributionInputs[screenVideoKeyOf(s.id)]) })).filter(l => l.urls.length > 0);
    if (lists.length < 2) return null;
    if (new Set(lists.map(l => l.urls.length)).size > 1) {
      return `Pas le même nombre de médias (${lists.map(l => `${l.id} : ${l.urls.length}`).join(', ')}) : les écrans ne pourront pas démarrer et finir ensemble.`;
    }
    for (let i = 0; i < lists[0].urls.length; i++) {
      const known = lists.map(l => ({ id: l.id, d: durationOf(l.urls[i]) })).filter((x): x is { id: string; d: number } => x.d !== undefined);
      if (known.length < 2) continue;
      const min = Math.min(...known.map(x => x.d));
      const max = Math.max(...known.map(x => x.d));
      if (max - min > 1) {
        return `Durées différentes${lists[0].urls.length > 1 ? ` (média ${i + 1})` : ''} : ${known.map(x => `${x.id} ${fmtSec(x.d)}`).join(', ')}. Chaque écran bouclera à son rythme, sans finir en même temps.`;
      }
    }
    return null;
  })();

  /* ------------------------------ Rendus ------------------------------ */

  const renderPlaylist = (key: string, label: string) => {
    const playlist = getPlaylist(key);
    const mode = videoModes[key] || 'library';
    const manual = manualInputs[key] || '';

    return (
      <div className="space-y-3 rounded-2xl border border-line bg-white p-3">
        {label && (
          <p className="flex items-center gap-1.5 px-1 text-sm font-bold text-ink">
            <MonitorPlay className="h-4 w-4 text-brand" />
            {label}
          </p>
        )}

        {playlist.length > 0 ? (
          <ol className="max-h-64 space-y-1.5 overflow-y-auto">
            {playlist.map((url, idx) => (
              <li key={`${url}-${idx}`} className="flex items-center gap-2 rounded-xl border border-sand bg-cream/70 py-1.5 pl-2 pr-1">
                <span className="flex h-7 w-7 flex-shrink-0 items-center justify-center rounded-lg bg-brand text-xs font-black text-white">{idx + 1}</span>
                <span className="min-w-0 flex-1 truncate text-sm font-semibold text-ink">
                  {videoNameByUrl(url)}
                </span>
                <IconButton label="Monter" size="sm" disabled={idx === 0} onClick={() => moveInPlaylist(key, idx, -1)}>
                  <ArrowUp className="h-4 w-4" />
                </IconButton>
                <IconButton label="Descendre" size="sm" disabled={idx === playlist.length - 1} onClick={() => moveInPlaylist(key, idx, 1)}>
                  <ArrowDown className="h-4 w-4" />
                </IconButton>
                <IconButton label="Retirer de la séquence" size="sm" variant="danger" onClick={() => removeFromPlaylist(key, idx)}>
                  <Trash2 className="h-4 w-4" />
                </IconButton>
              </li>
            ))}
          </ol>
        ) : (
          <p className="rounded-xl border border-dashed border-line bg-cream/50 px-4 py-3 text-center text-sm text-muted">Aucune vidéo</p>
        )}

        <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
          <Segmented
            size="sm"
            value={mode}
            onChange={v => setVideoModes(prev => ({ ...prev, [key]: v }))}
            options={[
              { value: 'library', label: '', title: 'Bibliothèque', icon: <Library className="h-4 w-4" /> },
              { value: 'manual', label: '', title: 'Lien', icon: <Link2 className="h-4 w-4" /> },
            ]}
          />
          {mode === 'manual' ? (
            <form
              className="flex flex-1 gap-2"
              onSubmit={e => {
                e.preventDefault();
                addToPlaylist(key, manual);
                setManualInputs(prev => ({ ...prev, [key]: '' }));
              }}
            >
              <Input
                value={manual}
                disabled={isSaving}
                onChange={e => setManualInputs(prev => ({ ...prev, [key]: e.target.value }))}
                placeholder="Lien de la vidéo"
                className="h-11"
              />
              <Button type="submit" disabled={!manual.trim() || isSaving} icon={<Plus className="h-5 w-5" />} className="h-11 w-11 px-0" aria-label="Ajouter" />
            </form>
          ) : (
            <Button
              variant="soft"
              className="flex-1"
              disabled={isSaving}
              icon={<Plus className="h-4 w-4" />}
              onClick={() => {
                setVideoPickerTarget(key);
                setOpenedAlbumId(null);
              }}
            >
              Ajouter
            </Button>
          )}
        </div>
      </div>
    );
  };

  const scheduleSection = (configId: string, title: string) => (
    <EditSection
      icon={<Clock className="h-4.5 w-4.5" />}
      title={title}
      enabled={activeEdits.schedule}
      changed={pendingChanges.includes('Horaires')}
      onToggle={v => setEdit('schedule', v)}
    >
      <div className="grid grid-cols-2 gap-3">
        <TimeField
          label="Allumage"
          icon={<Sun className="h-4 w-4 text-amber-500" />}
          value={scheduleInputs[configId]?.open || '08:00'}
          disabled={isSaving}
          onChange={v => updateSchedule(configId, 'open', v)}
        />
        <TimeField
          label="Extinction"
          icon={<Moon className="h-4 w-4 text-indigo-400" />}
          value={scheduleInputs[configId]?.close || '22:00'}
          disabled={isSaving}
          onChange={v => updateSchedule(configId, 'close', v)}
        />
      </div>
    </EditSection>
  );

  const audioSection = (configId: string, title: string) => (
    <EditSection
      icon={<Music2 className="h-4.5 w-4.5" />}
      title={title}
      enabled={activeEdits.audio}
      changed={pendingChanges.includes('Musique')}
      onToggle={v => setEdit('audio', v)}
    >
      <Input
        value={attributionInputs[audioKeyOf(configId)] || ''}
        disabled={isSaving}
        onChange={e => updateAttribution(audioKeyOf(configId), e.target.value)}
        placeholder="Lien du flux"
      />
    </EditSection>
  );

  let workspace: ReactNode = null;

  if (selectedCount === 1) {
    const config = configurations.find(c => c.id === targetConfigIds[0]);
    if (config) {
      const group = groupById.get(config.group_id);
      const { rows, cols } = parseFormat(config.format);
      const inConfig = screens.filter(s => s.configuration_id === config.id);
      const mode = modeOf(config.id);

      const slots: ReactNode[] = [];
      const perScreen: ReactNode[] = [];
      for (let y = 0; y < rows; y++) {
        for (let x = 0; x < cols; x++) {
          const s = inConfig.find(scr => scr.pos_x === x && scr.pos_y === y);
          slots.push(
            <div
              key={`slot-${y}-${x}`}
              className={cn(
                'flex h-20 flex-col items-center justify-center rounded-2xl border p-2 text-center',
                s ? 'border-brand/25 bg-brand-50' : 'border-dashed border-line bg-cream/60',
              )}
            >
              {s ? (
                <span className="flex max-w-full items-center gap-1.5 text-sm font-extrabold text-brand-800">
                  <StatusDot online={isOnline(s.last_ping, now)} sleeping={s.power_state === 'sleep'} className="h-2 w-2" />
                  <span className="truncate">{s.id}</span>
                </span>
              ) : (
                <span className="text-sm font-bold text-muted/40">—</span>
              )}
            </div>,
          );
          if (s) {
            perScreen.push(<div key={s.id}>{renderPlaylist(screenVideoKeyOf(s.id), s.id)}</div>);
          }
        }
      }

      workspace = (
        <section id="broadcast-workspace" className="scroll-mt-4 card space-y-5 p-5 animate-in fade-in slide-in-from-bottom-2 duration-300">
          <div className="flex flex-wrap items-start justify-between gap-3 border-b border-sand pb-4">
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-semibold text-muted">{group?.name}</p>
              <h2 className="truncate text-xl font-extrabold text-ink">{config.name}</h2>
            </div>
            <Badge tone="neutral">{config.format}</Badge>
            <IconButton label="Voir le mur (écrans, semaine)" variant="secondary" onClick={() => onOpenWall(config.id)}>
              <ExternalLink className="h-4.5 w-4.5" />
            </IconButton>
          </div>

          <div className="grid gap-2.5" style={{ gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))` }}>
            {slots}
          </div>

          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            {scheduleSection(config.id, 'Horaires')}
            {audioSection(config.id, 'Musique')}
          </div>

          <EditSection
            icon={<Film className="h-4.5 w-4.5" />}
            title="Playlist"
            enabled={activeEdits.video}
            changed={pendingChanges.includes('Playlist')}
            onToggle={v => setEdit('video', v)}
            extra={
              <Segmented
                size="sm"
                value={mode}
                disabled={isSaving}
                onChange={v => changeConfigMode(config.id, v)}
                options={[
                  { value: 'global', label: 'Unique' },
                  { value: 'per-screen', label: 'Séparé' },
                ]}
              />
            }
          >
            <p className="-mt-1 px-1 text-xs text-muted">
              {mode === 'global'
                ? 'Une seule playlist étalée sur tout le mur, écrans synchronisés.'
                : 'Chaque écran affiche sa propre playlist, en entier. Les écrans démarrent et bouclent ensemble si leurs médias ont la même durée.'}
            </p>
            {mode === 'per-screen' && separateWarning && (
              <p className="rounded-xl bg-amber-50 px-3 py-2.5 text-xs font-semibold text-amber-800">{separateWarning}</p>
            )}
            {mode === 'global' ? (
              renderPlaylist(globalVideoKeyOf(config.id), '')
            ) : perScreen.length > 0 ? (
              <div className="space-y-3">{perScreen}</div>
            ) : (
              <p className="text-sm text-muted">Aucun écran</p>
            )}
          </EditSection>

          <Schedules configId={config.id} screens={screens.filter(s => s.configuration_id === config.id)} videos={library.videos} albums={albumsForGroups(library.albums, new Set([config.group_id]))} perScreen={mode === 'per-screen'} />
        </section>
      );
    }
  } else if (selectedCount > 1) {
    const baseId = targetConfigIds[0];
    const base = configurations.find(c => c.id === baseId);
    // Ce que reçoit chaque format de mur coché : la version de son format, ou « manque ».
    const formats = SLOT_ORDER.filter(f => targetConfigIds.some(id => configurations.find(c => c.id === id)?.format === f));
    const versionSummary =
      getPlaylist(globalVideoKeyOf(baseId)).length > 0 && formats.length > 0 ? (
        <div className="space-y-1.5 rounded-2xl border border-line bg-white p-3">
          {formats.map(f => {
            const ids = targetConfigIds.filter(id => configurations.find(c => c.id === id)?.format === f);
            const items = versionsFor(ids[0]);
            return (
              <div key={f} className="flex items-start gap-2 py-1">
                <span className="mt-px flex-shrink-0 rounded-md bg-sand px-1.5 py-0.5 text-[11px] font-black text-ink">{FORMAT_SHORT[f]}</span>
                <span className="w-14 flex-shrink-0 pt-0.5 text-xs tabular-nums text-muted">
                  {ids.length} mur{ids.length > 1 ? 's' : ''}
                </span>
                <span className="min-w-0 flex-1 space-y-0.5 text-sm">
                  {items.map((it, i) => (
                    <span key={`${it.url}-${i}`} className={cn('block truncate', it.status === 'missing' ? 'font-semibold text-amber-700' : 'text-ink')}>
                      {it.status === 'missing' ? `Manque · ${videoNameByUrl(it.url)}` : videoNameByUrl(it.url)}
                    </span>
                  ))}
                </span>
              </div>
            );
          })}
        </div>
      ) : null;
    if (base) {
      workspace = (
        <section className="card space-y-5 border-2 border-dashed border-brand/30 p-5 animate-in fade-in slide-in-from-bottom-2 duration-300">
          <h2 className="border-b border-sand pb-4 text-xl font-extrabold text-ink">{selectedCount} configurations</h2>

          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            {scheduleSection(baseId, 'Horaires')}
            {audioSection(baseId, 'Musique')}
          </div>

          <EditSection
            icon={<Film className="h-4.5 w-4.5" />}
            title="Playlist"
            enabled={activeEdits.video}
            changed={pendingChanges.includes('Playlist')}
            onToggle={v => setEdit('video', v)}
          >
            {renderPlaylist(globalVideoKeyOf(baseId), '')}
            {versionSummary}
          </EditSection>
        </section>
      );
    }
  }

  /* ------------------------------ Page ------------------------------ */

  if (loading && groups.length === 0) {
    return (
      <div className="flex justify-center py-16">
        <Spinner />
      </div>
    );
  }

  // Format du mur visé : les vidéos de ce format passent en tête de liste.
  const wallFormat = configurations.find(c => c.id === targetConfigIds[0])?.format;
  const pickerVideos = (openedAlbumId ? library.videos.filter(v => v.album_id === openedAlbumId) : [])
    .map(v => ({ v, f: formatOfVideo(v) }))
    .sort((x, y) => Number(!!wallFormat && y.f === wallFormat) - Number(!!wallFormat && x.f === wallFormat))
    .map(x => x.v);
  // Seuls les dossiers des restaurants concernés (+ la bibliothèque commune) sont proposés.
  const targetGroupIds = new Set(targetConfigIds.map(cid => configurations.find(c => c.id === cid)?.group_id).filter((g): g is string => !!g));
  const pickerAlbums = albumsForGroups(library.albums, targetGroupIds).sort((a, b) => a.name.localeCompare(b.name, 'fr'));
  const openedAlbum = library.albums.find(a => a.id === openedAlbumId);
  // « Ajouter » d'un toucher : les médias de la campagne au format du mur (sinon la plus grande case présente).
  const campaignMedia = openedAlbumId ? library.videos.filter(v => v.album_id === openedAlbumId) : [];
  const campaignFormat =
    (wallFormat && campaignMedia.some(v => sameWall(formatOfVideo(v), wallFormat)) ? wallFormat : null) ||
    SLOT_ORDER.find(f => campaignMedia.some(v => formatOfVideo(v) === f)) ||
    null;
  const campaignPick = campaignFormat ? campaignMedia.filter(v => sameWall(formatOfVideo(v), campaignFormat)) : [];

  return (
    <div className="space-y-5">
      <PageTitle title="Diffusion" />

      {groups.length === 0 ? (
        <EmptyState icon={<Monitor className="h-6 w-6" />} title="Aucun restaurant" />
      ) : (
        <>
          <section className="card space-y-4 p-5">
            {groups.length > 1 && (
              <div className="space-y-2.5">
                <Input
                  value={restaurantSearch}
                  onChange={e => {
                    setRestaurantSearch(e.target.value);
                    setSelectedConfigs({});
                  }}
                  placeholder="Rechercher"
                  leading={<Search className="h-4.5 w-4.5" />}
                  aria-label="Rechercher un restaurant"
                />
                <div className="flex flex-wrap items-center justify-end gap-x-2 gap-y-1">
                  <div className="no-scrollbar w-full min-w-0 overflow-x-auto sm:w-auto sm:flex-1">
                    <Segmented
                      size="sm"
                      value={formatFilter}
                      onChange={v => {
                        setFormatFilter(v);
                        setSelectedConfigs({});
                      }}
                      options={[{ value: '', label: 'Tous' }, ...FORMATS.map(f => ({ value: f.value as string, label: f.value }))]}
                    />
                  </div>
                  {filteredConfigs.length > 0 && canSelectAll && (
                    <Button size="sm" variant="ghost" onClick={allSelected ? () => setSelectedConfigs({}) : selectAllFiltered}>
                      {allSelected ? 'Tout décocher' : 'Tout cocher'}
                    </Button>
                  )}
                </div>
              </div>
            )}

            <>
                {filteredConfigs.length === 0 ? (
                  <p className="rounded-2xl bg-cream px-4 py-6 text-center text-sm text-muted">Aucun résultat</p>
                ) : (
                  <div className="grid grid-cols-1 gap-2 sm:max-h-[45vh] sm:grid-cols-2 sm:overflow-y-auto sm:pr-1 md:grid-cols-3">
                    {filteredConfigs.map(config => {
                      const checked = !!selectedConfigs[config.id];
                      const blocked = !checked && !!selectedFormat && config.format !== selectedFormat;
                      const inConfig = screens.filter(s => s.configuration_id === config.id);
                      const online = inConfig.filter(s => isOnline(s.last_ping, now)).length;
                      return (
                        <button
                          key={config.id}
                          type="button"
                          role="checkbox"
                          aria-checked={checked}
                          aria-disabled={blocked}
                          onClick={() => toggleConfig(config)}
                          className={cn(
                            'flex items-center gap-3 rounded-2xl border p-3 text-left transition-all active:scale-[0.98]',
                            checked ? 'border-brand bg-brand-50 ring-2 ring-brand/15' : blocked ? 'cursor-not-allowed border-line bg-white opacity-40' : 'border-line bg-white hover:border-brand/40',
                          )}
                        >
                          <span
                            className={cn(
                              'flex h-6 w-6 flex-shrink-0 items-center justify-center rounded-lg border-2 transition-colors',
                              checked ? 'border-brand bg-brand text-white' : 'border-line bg-white',
                            )}
                          >
                            {checked && <Check className="h-4 w-4" strokeWidth={3} />}
                          </span>
                          <span className="min-w-0 flex-1">
                            <span className="block truncate text-sm font-bold text-ink">{groupById.get(config.group_id)?.name}</span>
                            <span className="flex min-w-0 items-center gap-1.5 text-xs text-muted">
                              <span className="flex-shrink-0 rounded-md bg-sand px-1.5 py-px text-[11px] font-black text-ink">{config.format}</span>
                              <span className="truncate">{config.name}</span>
                            </span>
                          </span>
                          <span
                            className={cn(
                              'flex flex-shrink-0 items-center gap-1.5 text-sm font-bold tabular-nums',
                              inConfig.length === 0 ? 'text-muted' : online === inConfig.length ? 'text-emerald-700' : online === 0 ? 'text-red-600' : 'text-amber-700',
                            )}
                            title={`${online} écran${online > 1 ? 's' : ''} en ligne sur ${inConfig.length}`}
                          >
                            <StatusDot online={online > 0} className="h-2 w-2" />
                            {online}/{inConfig.length}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                )}
            </>
          </section>

          {workspace}

          {selectedCount > 0 && (
            <div className={cn('z-30 pt-2', canValidate && 'sticky bottom-28')}>
              <Button
                size="lg"
                block
                onClick={applyConfig}
                loading={isSaving}
                disabled={!canValidate}
                icon={canValidate ? <Check className="h-5 w-5" strokeWidth={3} /> : undefined}
                className={cn('transition-all', canValidate ? 'shadow-lift' : '!bg-none !bg-sand !text-muted !opacity-100 !shadow-none')}
              >
                {canValidate ? `Valider · ${pendingChanges.join(', ')}` : 'Aucune modification'}
              </Button>
            </div>
          )}
        </>
      )}

      <Modal
        open={videoPickerTarget !== null}
        onClose={() => {
          setVideoPickerTarget(null);
          setOpenedAlbumId(null);
        }}
        title={openedAlbum ? openedAlbum.name : 'Campagnes'}
        leading={
          openedAlbum ? (
            <IconButton label="Retour aux campagnes" variant="secondary" onClick={() => setOpenedAlbumId(null)}>
              <ChevronLeft className="h-5 w-5" />
            </IconButton>
          ) : undefined
        }
        footer={
          <Button
            block
            size="lg"
            onClick={() => {
              setVideoPickerTarget(null);
              setOpenedAlbumId(null);
            }}
          >
            OK
          </Button>
        }
      >
        {library.loading ? (
          <div className="flex justify-center py-10">
            <Spinner />
          </div>
        ) : !openedAlbumId ? (
          pickerAlbums.length === 0 ? (
            <p className="py-8 text-center text-sm text-muted">Aucune campagne</p>
          ) : (
            <div className="space-y-2">
              {pickerAlbums.map(album => {
                const media = library.videos.filter(v => v.album_id === album.id);
                const present = SLOT_ORDER.filter(f => media.some(v => formatOfVideo(v) === f));
                return (
                  <button
                    key={album.id}
                    type="button"
                    onClick={() => setOpenedAlbumId(album.id)}
                    className="flex w-full items-center gap-3 rounded-2xl border border-line bg-white p-3.5 text-left transition hover:border-brand/40 hover:bg-brand-50/40 active:scale-[0.99]"
                  >
                    <span className="min-w-0 flex-1 truncate text-[15px] font-bold text-ink">{album.name}</span>
                    <span className="flex flex-shrink-0 gap-1">
                      {present.map(f => (
                        <span
                          key={f}
                          className={cn(
                            'rounded-md px-1.5 py-0.5 text-[11px] font-bold',
                            wallFormat && sameWall(f, wallFormat) ? 'bg-emerald-100 text-emerald-800' : 'bg-sand text-muted',
                          )}
                        >
                          {FORMAT_SHORT[f]}
                        </span>
                      ))}
                    </span>
                    <Badge>{media.length}</Badge>
                  </button>
                );
              })}
            </div>
          )
        ) : pickerVideos.length === 0 ? (
          <p className="py-8 text-center text-sm text-muted">Campagne vide</p>
        ) : (
          <div className="space-y-2">
            {campaignPick.length > 0 && (
              <Button
                block
                icon={addedCampaign ? <Check className="h-5 w-5" strokeWidth={3} /> : <Plus className="h-5 w-5" />}
                onClick={() => {
                  if (!videoPickerTarget) return;
                  setPlaylist(videoPickerTarget, [...getPlaylist(videoPickerTarget), ...campaignPick.map(v => v.url)]);
                  setAddedCampaign(true);
                  setTimeout(() => setAddedCampaign(false), 900);
                }}
              >
                {`Ajouter · ${FORMAT_SHORT[campaignFormat!]}${campaignPick.length > 1 ? ` · ${campaignPick.length}` : ''}`}
              </Button>
            )}
            {wallFormat && campaignPick.length > 0 && campaignFormat !== wallFormat && selectedCount === 1 && (
              <p className="px-1 text-xs font-semibold text-amber-700">Pas de version {FORMAT_SHORT[wallFormat]}</p>
            )}
            {pickerVideos.map(video => (
              <button
                key={video.id}
                type="button"
                onClick={() => {
                  if (videoPickerTarget) addToPlaylist(videoPickerTarget, video.url);
                  setJustAdded(video.id);
                  setTimeout(() => setJustAdded(cur => (cur === video.id ? null : cur)), 900);
                }}
                className={cn(
                  'flex w-full items-center gap-3 rounded-2xl border p-3 text-left transition active:scale-[0.99]',
                  justAdded === video.id ? 'border-emerald-300 bg-emerald-50' : 'border-line bg-white hover:border-brand/40',
                )}
              >
                <span className="relative flex h-10 w-14 flex-shrink-0 items-center justify-center overflow-hidden rounded-xl bg-cream text-brand">
                  {video.thumbnail || isImageUrl(video.url) ? (
                    <img src={video.thumbnail || video.url} alt="" loading="lazy" className="h-full w-full object-cover" />
                  ) : (
                    <Film className="h-5 w-5" />
                  )}
                  {isImageUrl(video.url) && (
                    <span className="absolute bottom-0.5 right-0.5 rounded bg-black/55 p-0.5 text-white">
                      <ImageIcon className="h-3 w-3" />
                    </span>
                  )}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-bold text-ink">{video.name}</span>
                  {readTiles(video.tiles) && <span className="block text-[11px] font-semibold text-muted">{readTiles(video.tiles)!.urls.length} morceaux</span>}
                </span>
                {(() => {
                  const f = formatOfVideo(video);
                  if (!f) return null;
                  return (
                    <span
                      className={cn('flex-shrink-0 rounded-md px-1.5 py-0.5 text-[11px] font-bold', f === wallFormat ? 'bg-emerald-100 text-emerald-800' : 'bg-sand text-muted')}
                      title={f === wallFormat ? 'Format du mur' : 'Autre format'}
                    >
                      {FORMAT_SHORT[f]}
                    </span>
                  );
                })()}
                {justAdded === video.id ? (
                  <Check className="h-5 w-5 text-emerald-600" aria-label="Ajoutée" />
                ) : (
                  <Plus className="h-5 w-5 text-brand" aria-hidden />
                )}
              </button>
            ))}
          </div>
        )}
      </Modal>
    </div>
  );
}

/* ================================ Sous-composants ================================ */

function EditSection({
  icon,
  title,
  description,
  enabled,
  changed,
  onToggle,
  extra,
  children,
}: {
  icon: ReactNode;
  title: string;
  description?: string;
  enabled: boolean;
  /** La valeur diffère vraiment de ce qui est enregistré sur les écrans. */
  changed?: boolean;
  onToggle: (v: boolean) => void;
  extra?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className={cn('space-y-3 rounded-2xl border p-4 transition-colors', enabled ? 'border-brand/30 bg-brand-50/40' : 'border-sand bg-cream/50')}>
      <div className="flex items-center gap-3">
        <span className={cn('flex h-9 w-9 flex-shrink-0 items-center justify-center rounded-xl', enabled ? 'bg-brand text-white' : 'bg-white text-muted')}>{icon}</span>
        <div className="min-w-0 flex-1">
          <p className="text-[15px] font-bold text-ink">{title}</p>
          {description && <p className="text-xs text-muted">{description}</p>}
        </div>
        <span className={cn('text-xs font-bold', changed ? 'text-brand-800' : 'text-muted')}>{changed ? 'Modifié' : 'Modifier'}</span>
        <Switch checked={enabled} onChange={onToggle} label={`Modifier : ${title}`} />
      </div>
      {extra && <div>{extra}</div>}
      <div className="relative">
        {/* Désactivé : valeurs lisibles ; un toucher active la modification. */}
        <div className={cn('transition-opacity', !enabled && 'opacity-70')} aria-disabled={!enabled}>
          {children}
        </div>
        {!enabled && <button type="button" className="absolute inset-0 rounded-2xl" aria-label={`Modifier : ${title}`} onClick={() => onToggle(true)} />}
      </div>
    </div>
  );
}

function TimeField({ label, icon, value, onChange, disabled }: { label: string; icon: ReactNode; value: string; onChange: (v: string) => void; disabled?: boolean }) {
  return (
    <label className="relative block" title={label}>
      <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2">{icon}</span>
      <span className="sr-only">{label}</span>
      <input
        type="time"
        value={value}
        disabled={disabled}
        onChange={e => onChange(e.target.value)}
        className="h-12 w-full min-w-0 cursor-pointer rounded-2xl border border-line bg-white pl-9 pr-1.5 text-[15px] font-bold tabular-nums text-ink outline-none transition focus:border-brand focus:ring-4 focus:ring-brand/15 [&::-webkit-calendar-picker-indicator]:ml-0.5 [&::-webkit-calendar-picker-indicator]:opacity-50"
      />
    </label>
  );
}
