/**
 * Fonction serveur Vercel : « Espace 2 » (stockage Cloudflare R2).
 * Remet à un gérant ou à l'admin connecté une adresse d'envoi signée, valable 1 h, pour un seul fichier.
 * La vidéo part directement du navigateur vers R2 : elle ne passe ni par Vercel ni par Supabase.
 *
 * Variables Vercel : R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_BUCKET,
 * R2_PUBLIC_URL (adresse publique du bucket, ex. https://pub-xxxx.r2.dev), SUPABASE_SERVICE_ROLE_KEY.
 */
import { createHash, createHmac } from 'node:crypto';
import { env, json, requireUploader } from './_shared.js';

const REQUIRED = ['R2_ACCOUNT_ID', 'R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY', 'R2_BUCKET', 'R2_PUBLIC_URL', 'SUPABASE_SERVICE_ROLE_KEY'];

const hmac = (key: Buffer | string, data: string) => createHmac('sha256', key).update(data).digest();
const sha256 = (data: string) => createHash('sha256').update(data).digest('hex');
/** Encodage S3 : tout sauf A-Z a-z 0-9 - _ . ~ (et « / » dans le chemin). */
const enc = (s: string, keepSlash = false) =>
  encodeURIComponent(s)
    .replace(/[!'()*]/g, c => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)
    .replace(keepSlash ? /%2F/g : /$^/, '/');

/** Adresse PUT présignée (Signature V4, région « auto »). */
function presignPut(key: string, expires = 3600) {
  const host = `${env('R2_ACCOUNT_ID')}.r2.cloudflarestorage.com`;
  const now = new Date();
  const amzDate = now.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
  const day = amzDate.slice(0, 8);
  const scope = `${day}/auto/s3/aws4_request`;
  const path = `/${enc(env('R2_BUCKET'))}/${enc(key, true)}`;
  const query = [
    ['X-Amz-Algorithm', 'AWS4-HMAC-SHA256'],
    ['X-Amz-Credential', `${env('R2_ACCESS_KEY_ID')}/${scope}`],
    ['X-Amz-Date', amzDate],
    ['X-Amz-Expires', String(expires)],
    ['X-Amz-SignedHeaders', 'host'],
  ]
    .map(([k, v]) => `${enc(k)}=${enc(v)}`)
    .sort()
    .join('&');
  const canonical = ['PUT', path, query, `host:${host}\n`, 'host', 'UNSIGNED-PAYLOAD'].join('\n');
  const toSign = ['AWS4-HMAC-SHA256', amzDate, scope, sha256(canonical)].join('\n');
  const kSigning = hmac(hmac(hmac(hmac(`AWS4${env('R2_SECRET_ACCESS_KEY')}`, day), 'auto'), 's3'), 'aws4_request');
  const signature = createHmac('sha256', kSigning).update(toSign).digest('hex');
  return `https://${host}${path}?${query}&X-Amz-Signature=${signature}`;
}

/** Nom de fichier sûr (ASCII), unique grâce à l'horodatage. */
const safeName = (name: string) => {
  const base = String(name || '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(-80);
  return `${Date.now()}-${base || 'media.mp4'}`;
};

/** GET : l'Espace 2 est-il configuré ? (rien de secret dans la réponse) */
export async function GET(request: Request): Promise<Response> {
  const denied = await requireUploader(request);
  if (denied) return denied;
  const missing = REQUIRED.filter(k => !env(k));
  return json({ ready: missing.length === 0, missing });
}

/** POST { name } → { uploadUrl, publicUrl } */
export async function POST(request: Request): Promise<Response> {
  const missing = REQUIRED.filter(k => !env(k));
  if (missing.length) return json({ error: 'not_configured', missing }, 503);
  const denied = await requireUploader(request);
  if (denied) return denied;
  const body = (await request.json().catch(() => ({}))) as { name?: string };
  const key = `media/${safeName(body.name || '')}`;
  const publicUrl = `${env('R2_PUBLIC_URL').replace(/\/+$/, '')}/${key}`;
  return json({ uploadUrl: presignPut(key), publicUrl });
}
