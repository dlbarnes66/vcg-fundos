import Link from 'next/link';
import { notFound } from 'next/navigation';
import { requireStaff, CAPITAL_ROLES } from '@/lib/session';
import { Flash } from '@/lib/flash';
import type { Fund } from '@/lib/funds';
import { WATERFALL_TYPES } from '@/lib/labels';
import { fmtMoney, fmtPct } from '@/lib/money';
import { FundForm } from '../fund-form';
import { updateFund, setSubscriptionTemplate, saveWireInstructions } from '../actions';

type Props = { params: Promise<{ id: string }>; searchParams: Promise<{ ok?: string; error?: string }> };

export default async function FundPage({ params, searchParams }: Props) {
  const { id } = await params;
  const sp = await searchParams;
  const { supabase, role } = await requireStaff();
  const { data: fund } = await supabase
    .from('funds')
    .select('id, name, offering_type, status, target_size, min_commitment, pref_rate, mgmt_fee_rate, terms, subscription_doc_id, organization_id')
    .eq('id', id)
    .maybeSingle();
  if (!fund) notFound();
  const [{ data: shared }, { data: wire }] = await Promise.all([
    supabase.from('documents').select('id, title, storage_path').eq('organization_id', fund.organization_id).eq('visibility', 'all_investors'),
    supabase.from('fund_wire_instructions').select('instructions, verify_phone, updated_at').eq('fund_id', id).maybeSingle(),
  ]);
  const pdfs = (shared ?? []).filter((d) => d.storage_path.toLowerCase().endsWith('.pdf'));
  const canEdit = CAPITAL_ROLES.includes(role);

  return (
    <div className="stack">
      <div>
        <Link href="/funds" className="small">← Funds</Link>
        <h1 style={{ marginTop: 8 }}>{fund.name}</h1>
        <p className="sub" style={{ marginBottom: 0 }}>Every change to these terms is kept in the audit log.</p>
      </div>
      <Flash ok={sp.ok} error={sp.error} />
      <KeyTerms fund={fund as unknown as Fund} />
      <div className="card stack" id="onboarding" style={{ gap: 14 }}>
        <div>
          <h2>Investor onboarding</h2>
          <p className="small muted" style={{ margin: 0 }}>
            Investors read every data-room document in the <strong>Offering</strong> and <strong>LPA / Operating Agreement</strong> categories that&apos;s shared with all investors, then sign the subscription agreement below.
          </p>
        </div>
        <form action={setSubscriptionTemplate.bind(null, id)} className="form-grid">
          <label>Subscription agreement (PDF, shared with all investors)
            <select name="doc" defaultValue={fund.subscription_doc_id ?? ''} disabled={!canEdit}>
              <option value="">Not set</option>
              {pdfs.map((d) => <option key={d.id} value={d.id}>{d.title}</option>)}
            </select>
          </label>
          {canEdit && <button type="submit" className="ghost">Save</button>}
        </form>
        {role === 'owner' ? (
          <form action={saveWireInstructions.bind(null, id)} className="stack" style={{ gap: 10 }}>
            <label>Wire instructions (shown to an investor only after their commitment is accepted)
              <textarea name="instructions" defaultValue={wire?.instructions ?? ''} placeholder={'Bank name\nABA routing\nAccount name\nAccount number\nReference: investor name'} />
            </label>
            <div className="form-grid">
              <label>Phone investors call to confirm before wiring<input name="verify_phone" defaultValue={wire?.verify_phone ?? ''} required /></label>
              <button type="submit" className="ghost">Save wire instructions</button>
            </div>
            {wire && <p className="small muted" style={{ margin: 0 }}>Last changed {new Date(wire.updated_at).toLocaleString()}.</p>}
          </form>
        ) : <p className="small muted">Only an owner can view or change wire instructions here.</p>}
      </div>

      <FundForm fund={fund as Fund} action={updateFund.bind(null, id)} canEdit={canEdit} submitLabel="Save terms" />
    </div>
  );
}

/** The terms every investor document must agree on. Shows what's decided and what isn't. */
function KeyTerms({ fund }: { fund: Fund }) {
  const t = (fund.terms ?? {}) as Record<string, string | null>;
  const structure: Record<string, string> = { limited_partnership: 'Limited partnership (GP/LP)', llc: 'LLC (manager/members)', master_feeder: 'Master-feeder' };
  const items: [string, string | null][] = [
    ['Fund size', Number(fund.target_size) > 0 ? fmtMoney(fund.target_size, true) : null],
    ['Preferred return', Number(fund.pref_rate) > 0 ? `${fmtPct(fund.pref_rate)} (${String(t.pref_compounding ?? 'simple').replace('_', ' ')})` : null],
    ['Management fee', Number(fund.mgmt_fee_rate) > 0 ? `${fmtPct(fund.mgmt_fee_rate)} per year` : null],
    ['Minimum commitment', Number(fund.min_commitment) > 0 ? fmtMoney(fund.min_commitment) : null],
    ['Distribution waterfall', t.waterfall_type ? WATERFALL_TYPES[t.waterfall_type]?.split(':')[0] ?? null : null],
    ['Carry split / catch-up', t.carry_split ? `${t.carry_split}${t.gp_catch_up ? `; catch-up: ${t.gp_catch_up}` : ''}` : null],
    ['Target markets', t.target_markets],
    ['Legal structure and entities', t.legal_structure ? [structure[t.legal_structure] ?? t.legal_structure, t.fund_entity, t.gp_entity, t.manager_entity].filter(Boolean).join(' · ') : null],
  ];
  const open = items.filter(([, v]) => !v).length;
  return (
    <div className="card" id="key-terms">
      <div className="row between">
        <h2 style={{ margin: 0 }}>Key terms for the investor package</h2>
        <span className={`pill ${open ? 'warn' : 'good'}`}>{open ? `${open} not decided` : 'All set'}</span>
      </div>
      <p className="small muted">
        The PPM, LPA, subscription agreement, investor proposal, fact sheet, deck and financial model must all match these. Set them below, then upload the proposal and model to the Data room and run the consistency checker in Document Studio against the PPM and LPA.
      </p>
      <div className="table-wrap"><table>
        <tbody>
          {items.map(([k, v]) => (
            <tr key={k}><td style={{ width: 230 }}>{k}</td><td>{v ?? <span className="pill warn">Not decided</span>}</td></tr>
          ))}
        </tbody>
      </table></div>
    </div>
  );
}
