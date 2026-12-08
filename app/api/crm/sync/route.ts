import { NextResponse, type NextRequest } from 'next/server';
import { createClient } from '@supabase/supabase-js';

/**
 * FundOS → CRM OS status read-back (read-only).
 *
 *   GET /api/crm/sync
 *   Authorization: Bearer fos_…
 *
 * Returns fund totals, investor counts by stage, and the stage / accreditation / committed / funded
 * amounts for investors CRM OS handed off. Everything is assembled by crm_sync() in the database.
 */
export async function GET(req: NextRequest) {
  const key = req.headers.get('authorization')?.replace(/^Bearer\s+/i, '').trim();
  if (!key) return json({ error: 'Missing API key' }, 401);
  const supabase = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data, error } = await supabase.rpc('crm_sync', { p_key: key });
  if (error) {
    if (error.message.includes('invalid_key')) return json({ error: 'Invalid or revoked API key' }, 401);
    return json({ error: error.message }, 422);
  }
  return json(data, 200);
}

function json(body: unknown, status: number) {
  return NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
}
