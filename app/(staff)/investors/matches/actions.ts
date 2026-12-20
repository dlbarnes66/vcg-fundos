'use server';

import { revalidatePath } from 'next/cache';
import { requireRole, WRITE_ROLES } from '@/lib/session';
import { back, errorText } from '@/lib/flash';
import { claude } from '@/lib/ai';
import { investorFacts, parseMatches, hardCautions, SYSTEM_PROMPT, type InvestorRow, type Signals } from '@/lib/matching';
import { WATERFALL_TYPES } from '@/lib/labels';

const MAX_INVESTORS = 200;
const BATCH = 40;
const COLS = 'id, investor_type, stage, accreditation_status, accreditation_expires_at, target_amount, check_size_min, check_size_max, interests, preferred_markets, hold_tolerance, re_experience, home_state, source, notes, held_reason, first_contact_public, relationship_established_on, portal_user_id';

/** Rank the pipeline (or the future-raise list) against one fund and save the results as a run. */
export async function runMatching(formData: FormData) {
  const fundId = String(formData.get('fund') ?? '');
  const mode = formData.get('mode') === 'future' ? 'future' : 'current';
  const here = `/investors/matches?fund=${fundId}&mode=${mode}`;
  let err: string | undefined;
  let n = 0;
  try {
    const { supabase, orgId, user } = await requireRole(WRITE_ROLES);
    const { data: fund } = await supabase.from('funds').select('id, name, target_size, min_commitment, pref_rate, mgmt_fee_rate, terms').eq('id', fundId).eq('organization_id', orgId).maybeSingle();
    if (!fund) throw new Error('Choose a fund');
    const t = (fund.terms ?? {}) as Record<string, string | null>;

    let q = supabase.from('investors').select(COLS).eq('organization_id', orgId);
    q = mode === 'future' ? q.not('held_at', 'is', null) : q.is('held_at', null).neq('stage', 'declined');
    const { data: invs, error: iErr } = await q.order('updated_at', { ascending: false }).limit(MAX_INVESTORS);
    if (iErr) throw iErr;

    const [{ data: commits }, { data: acts }, { data: opens }] = await Promise.all([
      supabase.from('commitments').select('investor_id, status, amount').eq('fund_id', fund.id),
      supabase.from('investor_activities').select('investor_id, kind, body, created_at').eq('organization_id', orgId)
        .in('investor_id', (invs ?? []).map((i) => i.id)).order('created_at', { ascending: false }).limit(2000),
      supabase.rpc('match_doc_opens', { p_org: orgId }),
    ]);
    // Already committed and accepted to this fund: nothing to match.
    const accepted = new Set((commits ?? []).filter((c) => c.status === 'accepted').map((c) => c.investor_id));
    const pool = (invs ?? []).filter((i) => !accepted.has(i.id)) as (InvestorRow & { portal_user_id: string | null })[];
    if (!pool.length) throw new Error(mode === 'future' ? 'Nobody is on the future raise list yet.' : 'No one in the pipeline to match (everyone has either committed or declined).');
    const raised = (commits ?? []).filter((c) => c.status === 'accepted').reduce((s, c) => s + Number(c.amount), 0);

    const fundFacts = {
      fund: fund.name,
      offering: mode === 'future' ? 'Next raise under Rule 506(b) (no general solicitation; up to 35 non-accredited but sophisticated buyers)' : t.exemption === '506b' ? 'Rule 506(b)' : 'Rule 506(c) (accredited investors only, verified)',
      target_size: Number(fund.target_size),
      raised_so_far: raised,
      minimum_commitment: Number(fund.min_commitment),
      preferred_return_pct: Number(fund.pref_rate) * 100,
      management_fee_pct: Number(fund.mgmt_fee_rate) * 100,
      waterfall: t.waterfall_type ? WATERFALL_TYPES[t.waterfall_type]?.split(':')[0] : null,
      hold_period_years: t.hold_period_years,
      distributions: t.distribution_frequency,
      target_net_irr: t.target_net_irr,
      target_markets: t.target_markets,
      strategy: t.strategy?.slice(0, 1200) ?? null,
    };

    const now = new Date();
    const refs = new Map<string, (typeof pool)[number]>();
    const facts = pool.map((inv, k) => {
      const ref = `I${k + 1}`;
      refs.set(ref, inv);
      const open = (opens ?? []).find((o: { user_id: string }) => o.user_id === inv.portal_user_id) as { opens: number; last_open: string } | undefined;
      const c = (commits ?? []).find((x) => x.investor_id === inv.id && x.status !== 'cancelled');
      const s: Signals = {
        activities: (acts ?? []).filter((a) => a.investor_id === inv.id).slice(0, 5),
        docsOpened: open?.opens ?? 0,
        lastDocOpen: open?.last_open ?? null,
        commitment: c ? { status: c.status, amount: String(c.amount) } : null,
      };
      return investorFacts(ref, inv, s, now);
    });

    const batches: (typeof facts)[] = [];
    for (let k = 0; k < facts.length; k += BATCH) batches.push(facts.slice(k, k + BATCH));
    const answers = await Promise.all(batches.map((b) => claude({
      system: SYSTEM_PROMPT,
      maxTokens: 8000,
      content: [{ type: 'text', text: `Fund:\n${JSON.stringify(fundFacts, null, 1)}\n\nContacts:\n${JSON.stringify(b)}` }],
    })));
    const matches = answers.flatMap((a, k) => parseMatches(a.text, batches[k].map((f) => f.ref)));
    if (!matches.length) throw new Error('Claude returned no scores. Try again.');

    const { data: run, error: rErr } = await supabase.from('investor_match_runs')
      .insert({ organization_id: orgId, fund_id: fund.id, mode, model: answers[0]?.model ?? null, investor_count: matches.length, created_by: user.id })
      .select('id').single();
    if (rErr) throw rErr;
    const rows = matches.map((m) => {
      const inv = refs.get(m.ref)!;
      const fixed = hardCautions(inv, { min_commitment: String(fund.min_commitment), exemption: t.exemption ?? null }, mode);
      const cautions = [m.cautions, ...fixed.filter((f) => !m.cautions.toLowerCase().includes(f.slice(0, 20).toLowerCase()))].filter(Boolean).join(' ');
      return { organization_id: orgId, run_id: run.id, investor_id: inv.id, score: m.score, likely_low: m.likely_low, likely_high: m.likely_high, reasons: m.reasons, next_step: m.next_step, cautions };
    });
    const { error: mErr } = await supabase.from('investor_matches').insert(rows);
    if (mErr) {
      await supabase.from('investor_match_runs').delete().eq('id', run.id);
      throw mErr;
    }
    n = rows.length;
  } catch (e) {
    err = errorText(e);
  }
  revalidatePath('/investors/matches');
  back(here, err ? 'error' : 'ok', err ?? `Ranked ${n} ${n === 1 ? 'contact' : 'contacts'}.`);
}
