import { useEffect, useRef } from 'react';

/**
 * Fenêtres empilées de l'app (modales, lecteur vidéo, dossier ouvert, onglet ouvert) :
 * - le défilement de la page est bloqué une seule fois, et rendu quand la dernière se ferme
 *   (avant : deux fenêtres fermées dans le désordre laissaient la page figée) ;
 * - Échap et le bouton « Retour » du téléphone ferment seulement celle du dessus
 *   (avant : Échap fermait tout d'un coup, et « Retour » quittait l'app).
 *
 * Chaque fenêtre ouverte = une entrée dans l'historique du navigateur, numérotée (`synk`).
 * L'historique est recalé sur la pile en une seule fois (jamais deux retours lancés à la suite).
 */

interface Layer {
  close: () => void;
  escape: boolean;
}

const stack: Layer[] = [];
/** Entrées d'historique posées par l'app au-dessus de la page de départ. */
let depth = 0;
/** Un retour lancé par l'app est en cours : le prochain `popstate` est le nôtre. */
let rewinding = false;
let syncTimer: number | undefined;

const stateDepth = (state: unknown) => {
  const n = (state as { synk?: unknown } | null)?.synk;
  return typeof n === 'number' && n > 0 ? n : 0;
};

function pushEntry() {
  try {
    window.history.pushState({ synk: depth + 1 }, '');
    depth += 1;
  } catch {
    // Navigateur qui limite l'historique (Safari) : la fenêtre s'ouvre quand même, sans « Retour ».
  }
}

let rewindToken = 0;

function rewind(steps: number) {
  rewinding = true;
  depth -= steps;
  // Filet : si le navigateur ne confirme jamais ce retour-là, on ne reste pas bloqué.
  const token = ++rewindToken;
  window.setTimeout(() => {
    if (rewindToken === token) rewinding = false;
  }, 1500);
  try {
    window.history.go(-steps);
  } catch {
    rewinding = false;
  }
}

/** Retire de l'historique les entrées des fenêtres déjà fermées (une seule fois pour toutes). */
function scheduleSync() {
  if (syncTimer !== undefined) return;
  syncTimer = window.setTimeout(() => {
    syncTimer = undefined;
    if (rewinding) return; // repris à l'arrivée du retour en cours
    if (depth > stack.length) rewind(depth - stack.length);
  }, 0);
}

if (typeof window !== 'undefined') {
  // Page rechargée avec une fenêtre ouverte : on revient à la page de départ.
  const stale = stateDepth(window.history.state);
  if (stale > 0) {
    depth = stale;
    rewind(stale);
  }

  window.addEventListener('popstate', e => {
    const d = stateDepth(e.state);
    depth = d;
    if (rewinding) {
      rewinding = false;
      if (depth > stack.length) scheduleSync();
      return;
    }
    if (d > stack.length) {
      // « Suivant » vers une fenêtre déjà fermée : on reste où l'on est.
      scheduleSync();
      return;
    }
    // « Retour » : on ferme ce qui dépasse, en partant du dessus.
    const closing = stack.slice(d).reverse();
    closing.forEach(layer => layer.close());
    if (closing.length === 0) return;
    // Fenêtre qui refuse de se fermer (envoi en cours…) : on lui rend son entrée d'historique.
    window.setTimeout(() => {
      while (!rewinding && depth < stack.length) {
        const before = depth;
        pushEntry();
        if (depth === before) break;
      }
    }, 400);
  });

  document.addEventListener('keydown', e => {
    if (e.key !== 'Escape' || e.defaultPrevented) return;
    const top = stack[stack.length - 1];
    if (top?.escape) top.close();
  });
}

/** Déclare une fenêtre ouverte ; renvoie la fonction à appeler quand elle se ferme. */
export function pushLayer(close: () => void, escape = true): () => void {
  const layer: Layer = { close, escape };
  stack.push(layer);
  pushEntry();
  return () => {
    const i = stack.indexOf(layer);
    if (i === -1) return;
    stack.splice(i, 1);
    scheduleSync();
  };
}

let locks = 0;
let previousOverflow = '';

export function lockScroll() {
  if (locks === 0) {
    previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
  }
  locks += 1;
}

export function unlockScroll() {
  locks = Math.max(0, locks - 1);
  if (locks === 0) document.body.style.overflow = previousOverflow;
}

/**
 * Fenêtre par-dessus la page : « Retour » et Échap la ferment, la page derrière ne défile plus.
 * `escape: false` pour ce qui n'est pas une fenêtre (onglet ouvert) ; `lock: false` pour ne pas figer la page.
 */
export function useLayer(open: boolean, onClose: () => void, { escape = true, lock = true }: { escape?: boolean; lock?: boolean } = {}) {
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  useEffect(() => {
    if (!open) return;
    const release = pushLayer(() => closeRef.current(), escape);
    if (lock) lockScroll();
    return () => {
      release();
      if (lock) unlockScroll();
    };
  }, [open, escape, lock]);
}
