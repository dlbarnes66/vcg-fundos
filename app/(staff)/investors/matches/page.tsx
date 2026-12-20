import Link from 'next/link';
import { requireStaff, WRITE_ROLES } from '@/lib/session';
import { Flash } from '@/lib/flash';
import { aiReady } from '@/lib/ai';
import { fmtMoney } from '@/lib/money';
import { stageLabel, accreditation } from '@/lib/labels';
import { runMatching } from './actions';
import { RunButton } from './run-button';

export const maxDuration = 300;

type SP = Promise<{ fund?: string; mode?: string; ok?: string; error?: string }>;

/** AI-ranked follow-up list for one fund. Internal: team only. */
export default async function MatchesPage({ searchParams }: { searchParams: SP }) {
  const sp = await searchParams;
  const { supabase, orgId, role } = await requireStaff();
  const canRun = WRITE_ROLES.includes(role);
  const mode = sp.mode === 'future' ? 'future' : 'current';

  const { data: funds } = await supabase.from('funds').select('id, name, status').eq('organization_id', orgId).order('created_at');
  const fund = funds?.find((f) => f.id === sp.fund) ?? funds?.find((f) => f.status === 'raising') ?? funds?.[0];

  const { data: run } = fund
    ? await supabase.from('investor_match_runs').select('id, created_at, investor_count, model').eq('fund_id', fund.id).eq('mode', mode).order('created_at', { ascending: false }).limit(1).maybeSingle()
    : { data: null };
  const { data: matches } = run
    ? await supabase.from('investor_matches').select('investor_id, score, likely_low, likely_high, reasons, next_step, cautions, investors(display_name, stage, accreditation_status, next_follow_up)').eq('run_id', run.id).order('score', { ascending: false })
    : { data: null };
  const ageDays = run ? Math.floor((Date.now() - new Date(run.created_at).getTime()) / 86400000) : 0;

  const tone = (s: number) => (s >= 75 ? 'good' : s >= 50 ? '' : s >= 30 ? 'warn' : 'bad');
  const range = (lo: number | null, hi: number | null) => (lo == null && hi == null ? '—' : lo != null && hi != null && lo !== hi ? `${fmtMoney(lo, true)}–${fmtMoney(hi, true)}` : fmtMoney((lo ?? hi)!, true));

  return (
    <div className="stack">
      <div>
        <Link href="/investors" className="small">← Pipeline</Link>
        <h1 style={{ marginTop: 8 }}>Best matches</h1>
        <p className="sub" style={{ marginBottom: 0 }}>Claude ranks your contacts against one fund, so you know who to call first and what to say.</p>
      </div>
      <Flash ok={sp.ok} error={sp.error} />

      <form action={runMatching} className="card row" style={{ alignItems: 'flex-end' }}>
        <label>Fund
          <select name="fund" defaultValue={fund?.id}>{(funds ?? []).map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}</select>
        </label>
        <label>Who
          <select name="mode" defaultValue={mode}>
            <option value="current">Current pipeline</option>
            <option value="future">Future raise (506(b)) list</option>
          </select>
        </label>
        {canRun && aiReady() && fund ? <RunButton label={run ? 'Run again' : 'Rank contacts'} /> : null}
        <Link className="btn ghost" href={`/investors/matches?fund=${fund?.id ?? ''}&mode=${mode === 'future' ? 'current' : 'future'}`}>
          Show {mode === 'future' ? 'current pipeline' : 'future raise list'}
        </Link>
      </form>
      {!aiReady() && <div className="alert error">AI isn&apos;t connected. Add ANTHROPIC_API_KEY in Vercel (it&apos;s the same key Document Studio uses).</div>}

      <div className="note small">
        <strong>For your team only.</strong> Scores are a guide to who to follow up with first, not investment advice, and are never shown to investors.
        Claude sees only investment facts (type, stage, accreditation, amounts, interests, markets, hold period, experience, recent contact log and data-room activity). It never sees names, emails, phone numbers or personal traits.
        Fill in each investor&apos;s <strong>Matching profile</strong> for better results.
      </div>

      {run ? (
        <div className="card">
          <div className="row between">
            <h2 style={{ margin: 0 }}>{mode === 'future' ? 'Future raise list' : 'Current pipeline'}: {fund?.name}</h2>
            <span className={`small ${ageDays > 14 ? 'pill warn' : 'muted'}`}>Ranked {new Date(run.created_at).toLocaleDateString()} · {run.investor_count} contacts{ageDays > 14 ? ' · run again for fresh results' : ''}</span>
          </div>
          <div className="table-wrap"><table>
            <thead><tr><th style={{ width: 70 }}>Fit</th><th>Contact</th><th className="num">Likely</th><th>Why</th><th>Next step</th></tr></thead>
            <tbody>
              {(matches ?? []).map((m) => {
                const inv = m.investors as unknown as { display_name: string; stage: string; accreditation_status: string; next_follow_up: string | null } | null;
                const [, accLabel, accTone] = accreditation(inv?.accreditation_status ?? '');
                return (
                  <tr key={m.investor_id}>
                    <td><span className={`pill ${tone(m.score)}`} style={{ fontSize: '1rem' }}>{m.score}</span></td>
                    <td>
                      <Link href={`/investors/${m.investor_id}`}><strong>{inv?.display_name ?? 'Removed'}</strong></Link>
                      <div className="small muted">{inv ? stageLabel(inv.stage) : ''}</div>
                      <span className={`pill ${accTone}`}>{accLabel}</span>
                    </td>
                    <td className="num small">{range(m.likely_low == null ? null : Number(m.likely_low), m.likely_high == null ? null : Number(m.likely_high))}</td>
                    <td className="small" style={{ maxWidth: 340 }}>
                      {m.reasons}
                      {m.cautions && <div style={{ color: 'var(--bad)', marginTop: 4 }}>⚠ {m.cautions}</div>}
                    </td>
                    <td className="small" style={{ maxWidth: 240 }}>
                      {m.next_step}
                      {inv?.next_follow_up && <div className="muted">Follow-up set: {inv.next_follow_up}</div>}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table></div>
        </div>
      ) : (
        <div className="card muted">No ranking yet for this fund{mode === 'future' ? ' and the future raise list' : ''}.{canRun ? ' Click Rank contacts.' : ''}</div>
      )}
    </div>
  );
}
