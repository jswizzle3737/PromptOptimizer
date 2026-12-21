/**
 * Zero-dependency Firebase ID token verifier (RS256) using Google's Secure Token
 * X.509 certificates and Node's built-in node:crypto. Works without firebase-admin
 * or IAM credentials on both Starter Tier and Cloud Run deployments.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const GOOGLE_CERTS_URL =
  'https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

let cachedProjectId: string | null = null;
let certCache: { certs: Record<string, string>; expiresAt: number } | null = null;
let lastForcedCertRefreshAt = 0;
const CERT_REFRESH_COOLDOWN_MS = 30_000;

export function getFirebaseProjectId(env: NodeJS.ProcessEnv = process.env): string {
  const fromEnv = (env.FIREBASE_PROJECT_ID || '').trim();
  if (fromEnv) return fromEnv;
  if (cachedProjectId !== null) return cachedProjectId;
  try {
    const raw = fs.readFileSync(path.resolve(__dirname, '../firebase-applet-config.json'), 'utf8');
    const parsed = JSON.parse(raw) as { projectId?: string };
    cachedProjectId = String(parsed.projectId || '').trim();
  } catch {
    cachedProjectId = '';
  }
  return cachedProjectId;
}

function base64UrlDecode(segment: string): Buffer {
  const normalized = segment.replace(/-/g, '+').replace(/_/g, '/');
  const pad = normalized.length % 4 ? '='.repeat(4 - (normalized.length % 4)) : '';
  return Buffer.from(normalized + pad, 'base64');
}

async function fetchGooglePublicCerts(
  fetchImpl: typeof fetch = fetch,
  now = Date.now(),
  forceRefresh = false
): Promise<Record<string, string>> {
  if (!forceRefresh && certCache && now < certCache.expiresAt) {
    return certCache.certs;
  }
  if (forceRefresh) {
    lastForcedCertRefreshAt = now;
  }
  const res = await fetchImpl(GOOGLE_CERTS_URL, {
    headers: { Accept: 'application/json' },
    signal: AbortSignal.timeout(8_000)
  });
  if (!res.ok) {
    throw new Error(`Could not fetch Firebase signing certificates (HTTP ${res.status}).`);
  }
  const certs = await res.json() as Record<string, string>;
  const cacheControl = res.headers.get('cache-control') || '';
  const maxAgeMatch = cacheControl.match(/max-age=(\d+)/i);
  const ttlMs = maxAgeMatch ? Math.max(60, Math.min(86_400, Number(maxAgeMatch[1]))) * 1000 : 300_000;
  certCache = { certs, expiresAt: now + ttlMs };
  return certs;
}

export interface VerifiedFirebaseToken {
  uid: string;
  email: string;
  emailVerified: boolean;
}

export type VerifiedFirebaseUser = VerifiedFirebaseToken;

export async function verifyFirebaseIdToken(
  token: string,
  opts: {
    projectId?: string;
    certs?: Record<string, string>;
    fetchImpl?: typeof fetch;
    nowSec?: number;
  } = {}
): Promise<VerifiedFirebaseToken> {
  const trimmed = String(token || '').trim();
  const parts = trimmed.split('.');
  if (parts.length !== 3) {
    throw new Error('Malformed bearer token.');
  }

  const projectId = (opts.projectId ?? getFirebaseProjectId()).trim();
  if (!projectId) {
    throw new Error('Firebase projectId is not configured on the server.');
  }

  let header: { alg?: string; kid?: string };
  let payload: {
    aud?: string;
    iss?: string;
    sub?: string;
    exp?: number;
    iat?: number;
    email?: string;
    email_verified?: boolean;
  };
  try {
    header = JSON.parse(base64UrlDecode(parts[0]).toString('utf8'));
    payload = JSON.parse(base64UrlDecode(parts[1]).toString('utf8'));
  } catch {
    throw new Error('Invalid token encoding.');
  }

  if (header.alg !== 'RS256' || typeof header.kid !== 'string' || !header.kid) {
    throw new Error('Unsupported token signature algorithm.');
  }

  const nowMs = opts.nowSec !== undefined ? opts.nowSec * 1000 : Date.now();
  let certs = opts.certs ?? await fetchGooglePublicCerts(opts.fetchImpl, nowMs);
  let certPem = certs[header.kid];
  if (!certPem && !opts.certs && nowMs - lastForcedCertRefreshAt >= CERT_REFRESH_COOLDOWN_MS) {
    certs = await fetchGooglePublicCerts(opts.fetchImpl, nowMs, true);
    certPem = certs[header.kid];
  }
  if (!certPem) {
    throw new Error('Unknown signing key.');
  }

  const verifier = crypto.createVerify('RSA-SHA256');
  verifier.update(`${parts[0]}.${parts[1]}`);
  verifier.end();
  const signature = base64UrlDecode(parts[2]);
  if (!verifier.verify(certPem, signature)) {
    throw new Error('Invalid token signature.');
  }

  const nowSec = opts.nowSec ?? Math.floor(Date.now() / 1000);
  if (payload.aud !== projectId) {
    throw new Error('Token audience mismatch.');
  }
  if (payload.iss !== `https://securetoken.google.com/${projectId}`) {
    throw new Error('Token issuer mismatch.');
  }
  if (typeof payload.sub !== 'string' || !payload.sub.trim() || payload.sub.length > 128) {
    throw new Error('Token subject missing.');
  }
  if (typeof payload.exp !== 'number' || payload.exp <= nowSec) {
    throw new Error('Session token has expired.');
  }
  if (typeof payload.iat !== 'number' || payload.iat > nowSec + 300) {
    throw new Error('Token issued-at time is invalid.');
  }

  return {
    uid: payload.sub,
    email: typeof payload.email === 'string' ? payload.email : '',
    emailVerified: payload.email_verified === true
  };
}
