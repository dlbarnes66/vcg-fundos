import { requireStaff } from '@/lib/session';
import { fmtMoney } from '@/lib/money';

const STATUS: Record<string, string> = {
  screening: 'Screening',
  underwriting: 'Underwriting',
  loi: 'LOI sent',
  under_contract: 'Under contract',
  closed: 'Closed',
  passed: 'Passed',
};
const pct = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? `${(v * 100).toFixed(1)}%` : '—');
const x = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? `${v.toFixed(2)}×` : '—');

export default async function DealsPage() {
  const { supabase, orgId } = await requireStaff();
  const { data } = await supabase
    .from('deals')
    .select('id, name, market, status, units, purchase_price, equity_required, metrics, source_url, updated_at')
    .eq('organization_id', orgId)
    .order('updated_at', { ascending: false });
  const deals = data ?? [];
  const active = deals.filter((d) => d.status !== 'passed');
  const equity = active.filter((d) => d.status !== 'closed').reduce((t, d) => t + Number(d.equity_required ?? 0), 0);

  return (
    <div className="stack">
      <div>
        <h1>Acquisitions</h1>
        <p className="sub" style={{ marginBottom: 0 }}>
          Properties from the VCG Multifamily Underwriter, sent here through CRM OS once they reach LOI. {active.length} active ·{' '}
          {fmtMoney(equity, true)} equity needed for deals not yet closed.
        </p>
      </div>
      {deals.length === 0 ? (
        <p className="sub">No acquisitions yet. In the underwriter, send a deal to CRM OS and move it to “LOI sent”.</p>
      ) : (
        <table>
          <thead>
            <tr>
              <th>Property</th>
              <th>Status</th>
              <th>Units</th>
              <th>Price</th>
              <th>Equity</th>
              <th>LP net IRR</th>
              <th>Multiple</th>
              <th>Cap rate</th>
              <th>DSCR</th>
              <th>Updated</th>
            </tr>
          </thead>
          <tbody>
            {deals.map((d) => {
              const m = (d.metrics ?? {}) as Record<string, unknown>;
              return (
                <tr key={d.id}>
                  <td>
                    <strong>{d.name}</strong>
                    <div className="small">{d.market ?? ''}</div>
                  </td>
                  <td>{STATUS[d.status] ?? d.status}</td>
                  <td>{d.units ?? '—'}</td>
                  <td>{d.purchase_price ? fmtMoney(d.purchase_price, true) : '—'}</td>
                  <td>{d.equity_required ? fmtMoney(d.equity_required, true) : '—'}</td>
                  <td>{pct(m.lp_irr)}</td>
                  <td>{x(m.lp_moic)}</td>
                  <td>{pct(m.going_in_cap)}</td>
                  <td>{x(m.dscr)}</td>
                  <td className="small">{new Date(d.updated_at).toLocaleDateString('en-US')}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
      <p className="small">Projections are underwriting estimates, not guarantees. Investors never see this page.</p>
    </div>
  );
}
