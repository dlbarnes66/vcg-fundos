import { NextResponse, type NextRequest } from 'next/server';
import { createClient } from '@supabase/supabase-js';

/**
 * Underwriter → CRM OS → FundOS: an acquisition that reached LOI / under contract / closed.
 *
 *   POST /api/deals
 *   Authorization: Bearer fos_…
 *   { "external_id": "<crm deal id>", "name": "Maple Court", "market": "Raleigh, NC", "status": "under_contract",
 *     "units": 48, "purchase_price": 4200000, "equity_required": 1500000,
 *     "metrics": { "lp_irr": 0.141, "dscr": 1.31 }, "source_url": "https://…" }
 *
 * Creates or updates the deal (matched by external_id). All checks run in intake_deal().
 */
export async function POST(req: NextRequest) {
  const key = req.headers.get('authorization')?.replace(/^Bearer\s+/i, '').trim();
  if (!key) return json({ error: 'Missing API key' }, 401);
  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return json({ error: 'Body must be JSON' }, 400);
  }
  const s = (k: string) => (typeof body[k] === 'string' && (body[k] as string).trim() !== '' ? (body[k] as string).trim() : null);
  const n = (k: string) => (body[k] == null || body[k] === '' ? null : Number(body[k]));
  for (const k of ['units', 'purchase_price', 'equity_required']) {
    const v = n(k);
    if (v !== null && !Number.isFinite(v)) return json({ error: `${k} must be a number` }, 400);
  }
  const metrics = body.metrics && typeof body.metrics === 'object' && !Array.isArray(body.metrics) ? body.metrics : null;

  const supabase = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data, error } = await supabase.rpc('intake_deal', {
    p_key: key,
    p_source: s('source') ?? 'crm_os',
    p_external_id: s('external_id'),
    p_name: s('name'),
    p_market: s('market'),
    p_status: s('status'),
    p_units: n('units') === null ? null : Math.round(n('units')!),
    p_purchase_price: n('purchase_price'),
    p_equity_required: n('equity_required'),
    p_metrics: metrics,
    p_source_url: s('source_url'),
  });
  if (error) {
    if (error.message.includes('invalid_key')) return json({ error: 'Invalid or revoked API key' }, 401);
    return json({ error: error.message }, 422);
  }
  const result = data as { deal_id: string; created: boolean; status: string };
  return json(result, result.created ? 201 : 200);
}

function json(body: unknown, status: number) {
  return NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
}
