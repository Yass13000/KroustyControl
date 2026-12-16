// Deux espaces de stockage pour les médias, choisis à l'envoi :
//  - Espace 1 : le stockage historique (lib/dropbox.ts) ;
//  - Espace 2 : Cloudflare R2, via la fonction serveur /api/r2-upload.
// Les noms des services n'apparaissent jamais à l'écran.

import { sbAuth } from './supabase';
import { uploadVideo as uploadToSpace1 } from './dropbox';

export type StorageSpace = 'space1' | 'space2';

export const SPACE_LABEL: Record<StorageSpace, string> = { space1: 'Espace 1', space2: 'Espace 2' };

const PREF = 'synk.storageSpace';
export const preferredSpace = (): StorageSpace => (localStorage.getItem(PREF) === 'space2' ? 'space2' : 'space1');
export const setPreferredSpace = (s: StorageSpace) => localStorage.setItem(PREF, s);

async function authHeaders() {
  const { data } = await sbAuth.auth.getSession();
  const jwt = data.session?.access_token;
  if (!jwt) throw new Error('Session expirée, reconnectez-vous');
  return { Authorization: `Bearer ${jwt}` };
}

/** L'Espace 2 est-il prêt (clés présentes côté serveur) ? */
export async function space2Ready(): Promise<boolean> {
  try {
    const res = await fetch('/api/r2-upload', { headers: await authHeaders() });
    if (!res.ok) return false;
    return !!(await res.json()).ready;
  } catch {
    return false;
  }
}

/** Envoi direct navigateur → Espace 2, avec la progression (0 à 1). */
async function uploadToSpace2(file: File, onProgress: (p: number) => void, signal?: AbortSignal): Promise<string> {
  onProgress(0);
  const res = await fetch('/api/r2-upload', {
    method: 'POST',
    headers: { ...(await authHeaders()), 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: file.name }),
  });
  const body = await res.json().catch(() => ({}));
  if (res.status === 503) throw new Error('Espace 2 pas encore configuré');
  if (res.status === 403) throw new Error('Envoi non autorisé pour ce compte');
  if (!res.ok || !body.uploadUrl) throw new Error(`Espace 2 indisponible (${res.status})`);

  await new Promise<void>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('PUT', body.uploadUrl);
    if (file.type) xhr.setRequestHeader('Content-Type', file.type);
    xhr.upload.onprogress = e => e.lengthComputable && onProgress(e.loaded / e.total);
    xhr.onload = () => (xhr.status >= 200 && xhr.status < 300 ? resolve() : reject(new Error(`Envoi refusé par l’Espace 2 (${xhr.status})`)));
    xhr.onerror = () => reject(new Error('Envoi interrompu : vérifier la connexion'));
    xhr.onabort = () => reject(new Error('Envoi annulé'));
    signal?.addEventListener('abort', () => xhr.abort());
    xhr.send(file);
  });
  onProgress(1);
  return body.publicUrl as string;
}

/** Envoie un fichier dans l'espace choisi et renvoie son lien de lecture directe. */
export const uploadMedia = (space: StorageSpace, file: File, onProgress: (p: number) => void, signal?: AbortSignal) =>
  space === 'space2' ? uploadToSpace2(file, onProgress, signal) : uploadToSpace1(file, onProgress, signal);
