import { NextResponse } from 'next/server';
import { validWebhookSignature, viConfig, webhookIdentifier } from '@/lib/verifyinvestor';
import { syncVerification } from '@/lib/accreditation-sync';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/**
 * VerifyInvestor calls this when a verification changes. Set it in VerifyInvestor → Settings →
 * WebHook URL: https://<your FundOS domain>/api/verifyinvestor/webhook
 * The body is only a nudge: we check its signature, then re-read the real status from their API.
 */
export async function POST(req: Request) {
  const cfg = viConfig();
  if (!cfg.ready || !cfg.webhookSecret) return NextResponse.json({ error: 'Not configured' }, { status: 503 });

  const raw = await req.text();
  if (raw.length > 100_000) return NextResponse.json({ error: 'Too large' }, { status: 413 });
  if (!validWebhookSignature(raw, req.headers.get('x-signature-sha256'), cfg.webhookSecret)) {
    return NextResponse.json({ error: 'Bad signature' }, { status: 401 });
  }

  let payload: Record<string, unknown>;
  try {
    payload = JSON.parse(raw);
  } catch {
    return NextResponse.json({ error: 'Bad JSON' }, { status: 400 });
  }
  const identifier = webhookIdentifier(payload);
  // Not one of ours (e.g. a request started outside FundOS): acknowledge so they don't retry.
  if (!identifier) return NextResponse.json({ ok: true, ignored: true });

  try {
    const r = await syncVerification(identifier);
    return NextResponse.json({ ok: true, status: r.status });
  } catch (e) {
    console.error('[verifyinvestor webhook]', e);
    // 200 for an unknown verification (nothing to retry); 500 otherwise so a later retry can succeed.
    const unknown = e instanceof Error && /not found/i.test(e.message);
    return NextResponse.json({ ok: false }, { status: unknown ? 200 : 500 });
  }
}
