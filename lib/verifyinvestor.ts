import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * VerifyInvestor.com — accredited-investor verification for Rule 506(c).
 * Docs: https://docs.verifyinvestor.com/embedded.html
 *
 * Settings (Vercel → Environment Variables):
 *   VERIFYINVESTOR_ENV             staging | production (default staging)
 *   VERIFYINVESTOR_API_TOKEN       Settings → API Token (secret, server only)
 *   VERIFYINVESTOR_EMBED_TOKEN     Settings → Embedded API token (shown to the browser by design)
 *   VERIFYINVESTOR_WEBHOOK_SECRET  Settings → API Info → webhook secret (secret)
 *   VERIFYINVESTOR_BASE_URL        optional override (tests)
 */

const HOSTS = {
  staging: 'https://verifyinvestor-staging.herokuapp.com',
  production: 'https://www.verifyinvestor.com',
} as const;

export function viConfig() {
  const env = process.env.VERIFYINVESTOR_ENV === 'production' ? 'production' : 'staging';
  const host = (process.env.VERIFYINVESTOR_BASE_URL || HOSTS[env]).replace(/\/$/, '');
  const apiToken = process.env.VERIFYINVESTOR_API_TOKEN ?? '';
  const embedToken = process.env.VERIFYINVESTOR_EMBED_TOKEN ?? '';
  return {
    env,
    host,
    apiBase: `${host}/api/v1`,
    scriptUrl: `${host}/verify-investor-embedded-api.min.js`,
    apiToken,
    embedToken,
    webhookSecret: process.env.VERIFYINVESTOR_WEBHOOK_SECRET ?? '',
    ready: Boolean(apiToken && embedToken),
  };
}

/** Our normalized status. */
export type CheckStatus = 'in_progress' | 'accredited' | 'not_accredited' | 'declined' | 'expired';

/** Maps VerifyInvestor's request status onto ours. Unknown values count as still in progress. */
export function normalizeStatus(status: string | null | undefined): CheckStatus {
  switch ((status ?? '').toLowerCase()) {
    case 'accredited':
      return 'accredited';
    case 'not_accredited':
    case 'self_not_accredited':
      return 'not_accredited';
    case 'declined_by_investor':
      return 'declined';
    case 'accepted_expire':
    case 'declined_expire':
      return 'expired';
    default:
      return 'in_progress';
  }
}

/** HMAC-SHA256 of the raw body with the webhook secret, compared in constant time (hex or base64). */
export function validWebhookSignature(rawBody: string, header: string | null, secret: string): boolean {
  if (!secret || !header) return false;
  const mac = createHmac('sha256', secret).update(rawBody, 'utf8').digest();
  const given = header.trim().replace(/^sha256=/i, '');
  for (const expected of [mac.toString('hex'), mac.toString('base64')]) {
    const a = Buffer.from(expected);
    const b = Buffer.from(given);
    if (a.length === b.length && timingSafeEqual(a, b)) return true;
  }
  return false;
}

export type ViRequest = {
  id: string;
  status: string;
  identifier: string | null;
  legalName: string | null;
  completedAt: string | null;
  verifiedExpiresAt: string | null;
};

function toRequest(r: Record<string, unknown>): ViRequest | null {
  if (!r || r.id == null) return null;
  const str = (v: unknown) => (v == null || v === '' ? null : String(v));
  return {
    id: String(r.id),
    status: String(r.status ?? ''),
    identifier: str(r.identifier ?? r.eapi_identifier),
    legalName: str(r.legal_name),
    completedAt: str(r.completed_at),
    verifiedExpiresAt: str(r.verified_expires_at),
  };
}

async function viFetch(path: string, init: RequestInit = {}) {
  const cfg = viConfig();
  if (!cfg.apiToken) throw new Error('VerifyInvestor is not configured (VERIFYINVESTOR_API_TOKEN).');
  const res = await fetch(`${cfg.apiBase}${path}`, {
    ...init,
    headers: { Authorization: `Token ${cfg.apiToken}`, Accept: 'application/json', ...(init.headers ?? {}) },
    cache: 'no-store',
  });
  return res;
}

/** The most recent request we started with this identifier, or null if the investor hasn't begun yet. */
export async function findRequestByIdentifier(identifier: string): Promise<ViRequest | null> {
  const res = await viFetch(`/verification_requests?type=all&identifier=${encodeURIComponent(identifier)}`);
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`VerifyInvestor lookup failed (${res.status})`);
  const body = (await res.json()) as unknown;
  const list = (Array.isArray(body) ? body : ((body as { verification_requests?: unknown[] })?.verification_requests ?? [])) as Record<string, unknown>[];
  const mine = list
    .map(toRequest)
    .filter((r): r is ViRequest => Boolean(r))
    // Only trust a request that carries our identifier (the API filter is the first line of defense).
    .filter((r) => r.identifier === identifier);
  mine.sort((a, b) => Number(b.id) - Number(a.id) || b.id.localeCompare(a.id));
  return mine[0] ?? null;
}

export async function getRequest(id: string): Promise<ViRequest | null> {
  const res = await viFetch(`/verification_requests/${encodeURIComponent(id)}`);
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`VerifyInvestor status check failed (${res.status})`);
  const body = (await res.json()) as Record<string, unknown>;
  return toRequest((body.verification_request as Record<string, unknown>) ?? body);
}

/** The PDF certificate for an accredited request, or null if there isn't one (yet). */
export async function getCertificate(id: string): Promise<Uint8Array | null> {
  const res = await viFetch(`/verification_requests/${encodeURIComponent(id)}/certificate`, { headers: { Accept: 'application/pdf' } });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`VerifyInvestor certificate download failed (${res.status})`);
  const buf = new Uint8Array(await res.arrayBuffer());
  // A real PDF starts with "%PDF".
  if (buf.length < 5 || String.fromCharCode(...buf.slice(0, 4)) !== '%PDF') throw new Error('VerifyInvestor returned something that is not a PDF');
  return buf;
}

/** Pulls the identifier out of a webhook body (embedded requests use eapi_identifier). */
export function webhookIdentifier(payload: Record<string, unknown>): string | null {
  const v = payload.eapi_identifier ?? payload.identifier;
  return typeof v === 'string' && /^vi_[0-9a-f]{64}$/.test(v) ? v : null;
}
