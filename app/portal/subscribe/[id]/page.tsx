import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { createClient } from '@/lib/supabase/server';
import { fmtMoney } from '@/lib/money';
import { INVESTOR_TYPES, US_STATES, OFFERING_CATEGORIES } from '@/lib/labels';
import { ESIGN_CONSENT } from '@/lib/esign';
import { saveProfile, uploadFile, acknowledgeDocs, setAccreditation, signSubscription, submitSubscription, signW9 } from '../actions';
import { TAX_CLASSES, W9_CERTIFICATIONS, W9_IRS_CONSENT_NOTE } from '@/lib/w9';
import { viConfig } from '@/lib/verifyinvestor';
import { VerifyButton } from './verify-button';

const W9_DEFAULT: Record<string, string> = { individual: 'individual', joint: 'individual', trust: 'trust_estate', partnership: 'partnership', corporation: 'c_corp' };

export const maxDuration = 60;

const BASES: [string, string][] = [
  ['income', 'Income over $200,000 (or $300,000 with spouse) in each of the last two years, expected again this year'],
  ['net_worth', 'Net worth over $1 million, excluding primary residence'],
  ['professional', 'Holds a Series 7, 65 or 82 license in good standing'],
  ['entity_assets', 'Entity with over $5 million in assets, not formed to make this investment'],
  ['entity_owners', 'Entity in which every equity owner is accredited'],
  ['other', 'Other category (explain below)'],
];

type Props = { params: Promise<{ id: string }>; searchParams: Promise<{ ok?: string; error?: string }> };

export default async function SubscribePage({ params, searchParams }: Props) {
  const { id } = await params;
  const sp = await searchParams;
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect('/login');

  const { data: sub } = await supabase.from('subscriptions').select('*').eq('id', id).maybeSingle();
  if (!sub) notFound();
  const [{ data: fund }, { data: offering }, { data: w9 }, { data: accDoc }, { data: packet }] = await Promise.all([
    supabase.from('funds').select('id, name, min_commitment, subscription_doc_id').eq('id', sub.fund_id).single(),
    supabase.from('documents').select('id, title').eq('organization_id', sub.organization_id).in('category', OFFERING_CATEGORIES).eq('visibility', 'all_investors'),
    sub.w9_document_id ? supabase.from('documents').select('id, title').eq('id', sub.w9_document_id).maybeSingle() : Promise.resolve({ data: null }),
    sub.accreditation_document_id ? supabase.from('documents').select('id, title').eq('id', sub.accreditation_document_id).maybeSingle() : Promise.resolve({ data: null }),
    sub.signed_packet_id ? supabase.from('documents').select('id, title').eq('id', sub.signed_packet_id).maybeSingle() : Promise.resolve({ data: null }),
  ]);
  const { data: check } = await supabase.from('accreditation_checks')
    .select('status, verified_expires_at, completed_at').eq('investor_id', sub.investor_id)
    .order('created_at', { ascending: false }).limit(1).maybeSingle();
  const viReady = viConfig().ready;
  const verifiedOnline = sub.accreditation_basis === 'verification_service';
  const { data: template } = fund?.subscription_doc_id
    ? await supabase.from('documents').select('id, title').eq('id', fund.subscription_doc_id).maybeSingle()
    : { data: null };

  const editable = sub.status === 'in_progress' || sub.status === 'changes_requested';
  const steps = {
    profile: Boolean(sub.profile_done_at),
    w9: Boolean(sub.w9_document_id),
    documents: Boolean(sub.docs_ack_at),
    accreditation: Boolean(sub.accreditation_basis && sub.accreditation_document_id),
    sign: Boolean(sub.signed_at),
  };
  const ready = Object.values(steps).every(Boolean);
  const isEntity = sub.investor_type && !['individual', 'joint', 'ira'].includes(sub.investor_type);

  return (
    <div style={{ minHeight: '100vh' }}>
      <header style={{ background: 'var(--navy)', color: '#fff' }}>
        <div className="row between" style={{ maxWidth: 860, margin: '0 auto', padding: '14px 16px' }}>
          <div className="brand" style={{ padding: 0 }}><span className="brand-mark">VCG</span> Subscribe</div>
          <Link href="/portal" style={{ color: '#fff' }} className="small">← Back to portal</Link>
        </div>
      </header>

      <main className="stack" style={{ maxWidth: 860, margin: '0 auto', padding: '28px 16px' }}>
        <div>
          <h1>{fund?.name}</h1>
          <p className="sub" style={{ marginBottom: 0 }}>
            Five steps. Your progress saves as you go. Minimum subscription {fmtMoney(fund?.min_commitment ?? 0, true)}.
          </p>
        </div>
        {sp.error && <div className="alert error">{sp.error}</div>}
        {sp.ok && <div className="alert ok">Saved.</div>}
        {sub.status === 'changes_requested' && (
          <div className="alert error"><strong>The fund manager asked for changes:</strong> {sub.review_note} Update the step(s) below, then sign and submit again.</div>
        )}
        {sub.status === 'submitted' && <div className="alert ok">Submitted {new Date(sub.submitted_at).toLocaleDateString()}. The fund manager is reviewing it; you&apos;ll hear back soon.</div>}
        {sub.status === 'approved' && <div className="alert ok">Approved. Your commitment of {fmtMoney(sub.amount)} has been accepted. Funding instructions are on your portal home page.</div>}
        {sub.status === 'declined' && <div className="alert error">This subscription was declined. {sub.review_note}</div>}

        {/* 1. Profile */}
        <section className="card" id="profile">
          <Step n={1} title="Investor information" done={steps.profile} />
          <form action={saveProfile.bind(null, id)} className="stack" style={{ gap: 12 }}>
            <fieldset disabled={!editable} style={{ border: 0, padding: 0, margin: 0 }} className="stack">
              <div className="form-grid">
                <label>Legal name of investor<input name="legal_name" defaultValue={sub.legal_name ?? ''} required placeholder="As it should appear on the subscription" /></label>
                <label>Investor type
                  <select name="investor_type" defaultValue={sub.investor_type ?? 'individual'}>
                    {INVESTOR_TYPES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
                  </select>
                </label>
                <label>Phone<input name="phone" defaultValue={sub.phone ?? ''} /></label>
                <label>State of residence (entities: principal place of business)
                  <select name="state" defaultValue={sub.residence_state ?? ''} required>
                    <option value="" disabled>Choose…</option>
                    {US_STATES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
                  </select>
                </label>
              </div>
              <label>Mailing address<textarea name="address" defaultValue={sub.address ?? ''} required style={{ minHeight: 60 }} /></label>
              <p className="small muted" style={{ margin: 0 }}>For trusts, LLCs, partnerships, corporations:</p>
              <div className="form-grid">
                <label>Authorized signer name<input name="signer_name" defaultValue={sub.signer_name ?? ''} /></label>
                <label>Signer title<input name="signer_title" defaultValue={sub.signer_title ?? ''} placeholder="Trustee, Managing Member…" /></label>
              </div>
              <label>Entity details<input name="entity_details" defaultValue={sub.entity_details ?? ''} placeholder="State and date of formation" /></label>
              <label>Beneficial owners (25% or more)<textarea name="beneficial_owners" defaultValue={sub.beneficial_owners ?? ''} style={{ minHeight: 60 }} placeholder="Name and ownership % of each" /></label>
              <p className="small muted" style={{ margin: 0 }}>Don&apos;t enter your SSN or EIN here. It goes on the W-9 in the next step.</p>
              {editable && <div><button type="submit">Save information</button></div>}
            </fieldset>
          </form>
        </section>

        {/* 2. W-9 */}
        <section className="card" id="w9">
          <Step n={2} title="Tax form (W-9)" done={steps.w9} />
          {w9 && <p className="small">On file: <a href={`/files/${w9.id}`} target="_blank" rel="noopener">{w9.title}</a>. You can replace it below.</p>}
          {editable && (
            <>
              <details open={!w9}>
                <summary style={{ cursor: 'pointer', fontWeight: 600 }}>Fill out and sign online (recommended, about 2 minutes)</summary>
                <form action={signW9.bind(null, id)} className="stack" style={{ gap: 12, marginTop: 12 }}>
                  <div className="form-grid">
                    <label>1. Name on your income tax return<input name="w9_name" required defaultValue={sub.legal_name ?? ''} /></label>
                    <label>2. Business / disregarded entity name (if different)<input name="business_name" /></label>
                    <label>3a. Federal tax classification
                      <select name="tax_class" required defaultValue={W9_DEFAULT[sub.investor_type ?? ''] ?? ''}>
                        <option value="" disabled>Choose…</option>
                        {TAX_CLASSES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
                      </select>
                    </label>
                    <label>If Other, describe<input name="other_class" /></label>
                  </div>
                  <div className="form-grid">
                    <label>5. Street address<input name="w9_address" required defaultValue={(sub.address ?? '').split('\n')[0]} /></label>
                    <label>6. City, state, ZIP<input name="w9_city" required placeholder="Mobile, AL 36602" /></label>
                  </div>
                  <div className="form-grid">
                    <label>Taxpayer ID type
                      <select name="tin_type" defaultValue={['individual', 'joint'].includes(sub.investor_type ?? '') ? 'ssn' : 'ein'}>
                        <option value="ssn">Social Security number (SSN)</option>
                        <option value="ein">Employer ID number (EIN)</option>
                      </select>
                    </label>
                    <label>SSN or EIN<input name="tin" required inputMode="numeric" autoComplete="off" placeholder="9 digits" maxLength={11} /></label>
                  </div>
                  <details className="small">
                    <summary style={{ cursor: 'pointer' }}>Less common (most investors skip this)</summary>
                    <div className="form-grid" style={{ marginTop: 8 }}>
                      <label>4. Exempt payee code<input name="exempt_payee_code" maxLength={4} /></label>
                      <label>4. FATCA exemption code<input name="fatca_code" maxLength={4} /></label>
                    </div>
                    <label className="row" style={{ flexDirection: 'row', fontWeight: 400, color: 'var(--ink)', marginTop: 8 }}>
                      <input type="checkbox" name="foreign_partners" value="yes" /> 3b. Partnership, trust or estate with foreign partners, owners or beneficiaries
                    </label>
                    <label className="row" style={{ flexDirection: 'row', fontWeight: 400, color: 'var(--ink)', marginTop: 6 }}>
                      <input type="checkbox" name="backup_withholding" value="yes" /> The IRS has notified me that I am currently subject to backup withholding (crosses out certification 2)
                    </label>
                  </details>
                  <div className="note">
                    <strong>Under penalties of perjury, I certify that:</strong>
                    <ol style={{ margin: '6px 0 6px 18px', padding: 0 }}>{W9_CERTIFICATIONS.map((c) => <li key={c}>{c}</li>)}</ol>
                    <span className="small">{W9_IRS_CONSENT_NOTE}</span>
                  </div>
                  <div className="form-grid">
                    <label>Type your full name to sign<input name="signature_name" required minLength={3} defaultValue={sub.signer_name ?? sub.legal_name ?? ''} style={{ fontFamily: 'Georgia, serif', fontStyle: 'italic' }} /></label>
                  </div>
                  <label className="row" style={{ flexDirection: 'row', fontWeight: 400, color: 'var(--ink)', alignItems: 'flex-start' }}>
                    <input type="checkbox" name="consent" value="yes" required style={{ marginTop: 3 }} /> I agree to sign this Form W-9 electronically, and my typed name is my signature under penalties of perjury.
                  </label>
                  <div><button type="submit">Sign W-9</button></div>
                  <p className="small muted" style={{ margin: 0 }}>
                    Your SSN/EIN goes only into the signed PDF, which is stored privately and visible only to you and the fund team. It isn&apos;t saved anywhere else.
                    IRAs: use the custodian&apos;s name and EIN. Grantor trusts: ask your tax adviser which number to use.
                  </p>
                </form>
              </details>
              <details style={{ marginTop: 10 }}>
                <summary style={{ cursor: 'pointer', fontWeight: 600 }}>Or upload a W-9 you already signed</summary>
                <p className="small muted">Download the IRS Form W-9 from <a href="https://www.irs.gov/pub/irs-pdf/fw9.pdf" target="_blank" rel="noopener noreferrer">irs.gov</a>, fill it in and sign it, then upload it here.</p>
                <UploadForm action={uploadFile.bind(null, id, 'w9')} label={w9 ? 'Replace W-9' : 'Upload W-9'} />
              </details>
            </>
          )}
        </section>

        {/* 3. Offering documents */}
        <section className="card" id="documents">
          <Step n={3} title="Read the offering documents" done={steps.documents} />
          {offering?.length ? (
            <>
              <ul className="small">{offering.map((d) => <li key={d.id}><a href={`/files/${d.id}`} target="_blank" rel="noopener">{d.title}</a></li>)}</ul>
              {editable && (
                <form action={acknowledgeDocs.bind(null, id)} className="stack" style={{ gap: 10 }}>
                  <label className="row" style={{ flexDirection: 'row', fontWeight: 400, color: 'var(--ink)', alignItems: 'flex-start' }}>
                    <input type="checkbox" name="confirm" value="yes" required style={{ marginTop: 3 }} />
                    I have received and read the documents listed above, including the risk factors, and I have had the chance to ask questions.
                  </label>
                  <div><button type="submit">Confirm</button></div>
                </form>
              )}
              {sub.docs_ack_at && <p className="small muted">Confirmed {new Date(sub.docs_ack_at).toLocaleString()}.</p>}
            </>
          ) : <p className="small muted">The fund manager hasn&apos;t published the offering documents yet. Check back soon.</p>}
        </section>

        {/* 4. Accreditation */}
        <section className="card" id="accreditation">
          <Step n={4} title="Accredited investor verification" done={steps.accreditation} />
          <p className="small muted" style={{ marginTop: -4 }}>
            This offering is limited to accredited investors, and the fund must verify your status.
          </p>
          {check && (
            <p className="small">
              <strong>Online verification:</strong>{' '}
              {check.status === 'accredited' ? `verified by VerifyInvestor, valid until ${check.verified_expires_at}.`
                : check.status === 'not_accredited' ? "VerifyInvestor couldn't confirm accredited status. Contact the fund manager, or upload a letter below."
                : check.status === 'declined' || check.status === 'expired' ? 'not completed. You can start again below.'
                : 'in progress with VerifyInvestor. They usually finish within a business day.'}
            </p>
          )}
          {viReady && editable && !verifiedOnline && check?.status !== 'accredited' && (
            <div className="stack" style={{ gap: 6, marginBottom: 12 }}>
              <p className="small" style={{ margin: 0 }}>
                <strong>Fastest:</strong> verify online with VerifyInvestor. You&apos;ll upload proof (tax returns, a CPA letter or account statements) in a secure window, and the certificate comes back here automatically.
              </p>
              <VerifyButton subId={id} label={check && ['started', 'in_progress'].includes(check.status) ? 'Continue verification' : 'Verify with VerifyInvestor'} />
            </div>
          )}
          {verifiedOnline ? (
            accDoc && <p className="small">Certificate on file: <a href={`/files/${accDoc.id}`} target="_blank" rel="noopener">{accDoc.title}</a></p>
          ) : (
            <>
              <p className="small muted">
                {viReady ? 'Or upload' : 'Upload'} a letter from your CPA, attorney, registered investment adviser or broker-dealer confirming you&apos;re accredited, dated within the last 90 days.
              </p>
              <form action={setAccreditation.bind(null, id)} className="stack" style={{ gap: 10 }}>
                <fieldset disabled={!editable} style={{ border: 0, padding: 0, margin: 0 }} className="stack">
                  {BASES.map(([k, l]) => (
                    <label key={k} className="row" style={{ flexDirection: 'row', fontWeight: 400, color: 'var(--ink)', alignItems: 'flex-start' }}>
                      <input type="radio" name="basis" value={k} defaultChecked={sub.accreditation_basis === k} required style={{ marginTop: 3 }} /> {l}
                    </label>
                  ))}
                  <label>Anything to add (optional)<input name="note" defaultValue={sub.accreditation_note ?? ''} /></label>
                  {editable && <div><button type="submit" className="ghost">Save</button></div>}
                </fieldset>
              </form>
              {accDoc && <p className="small">Letter on file: <a href={`/files/${accDoc.id}`} target="_blank" rel="noopener">{accDoc.title}</a></p>}
              {editable && <UploadForm action={uploadFile.bind(null, id, 'accreditation')} label={accDoc ? 'Replace letter' : 'Upload verification letter'} />}
            </>
          )}
        </section>

        {/* 5. Sign */}
        <section className="card" id="sign">
          <Step n={5} title="Sign the subscription agreement" done={steps.sign} />
          {!template ? (
            <p className="small muted">The fund manager hasn&apos;t published the subscription agreement yet.</p>
          ) : sub.signed_at ? (
            <p className="small">
              Signed by <strong>{sub.signature_name}</strong> on {new Date(sub.signed_at).toLocaleString()} for {fmtMoney(sub.amount)}.{' '}
              {packet && <a href={`/files/${packet.id}`} target="_blank" rel="noopener">Download your signed copy</a>}
            </p>
          ) : !(steps.profile && steps.w9 && steps.documents && steps.accreditation) ? (
            <p className="small muted">Finish steps 1–4 first.</p>
          ) : (
            <form action={signSubscription.bind(null, id)} className="stack" style={{ gap: 12 }}>
              <p className="small">Read the agreement before signing: <a href={`/files/${template.id}`} target="_blank" rel="noopener">{template.title}</a></p>
              <div className="form-grid">
                <label>Subscription amount ($)<input name="amount" inputMode="decimal" required placeholder={String(Number(fund?.min_commitment ?? 0))} /></label>
                <label>Type your full legal name to sign<input name="signature_name" required minLength={3} defaultValue={sub.signer_name ?? sub.legal_name ?? ''} style={{ fontFamily: 'Georgia, serif', fontStyle: 'italic' }} /></label>
              </div>
              <label className="row" style={{ flexDirection: 'row', fontWeight: 400, color: 'var(--ink)', alignItems: 'flex-start' }}>
                <input type="checkbox" name="consent" value="yes" required style={{ marginTop: 3 }} /> {ESIGN_CONSENT}
              </label>
              <div><button type="submit">I agree and sign</button></div>
              <p className="small muted" style={{ margin: 0 }}>We record your name, account, time, IP address and device, plus a fingerprint of the exact document, on a certificate page attached to your signed copy.</p>
            </form>
          )}
        </section>

        {editable && (
          <section className="card" id="submit">
            <h2>Submit for review</h2>
            <p className="small muted" style={{ marginTop: -6 }}>Once submitted, the fund manager reviews everything. You won&apos;t be able to change it unless they ask for changes.</p>
            <form action={submitSubscription.bind(null, id)}><button type="submit" disabled={!ready}>{ready ? 'Submit subscription' : 'Complete all five steps first'}</button></form>
          </section>
        )}
        {isEntity && !sub.signer_name && editable && <p className="small muted">Entities: remember to add the authorized signer in step 1.</p>}
      </main>
    </div>
  );
}

function Step({ n, title, done }: { n: number; title: string; done: boolean }) {
  return (
    <div className="row between" style={{ marginBottom: 10 }}>
      <h2 style={{ margin: 0 }}>{n}. {title}</h2>
      <span className={`pill ${done ? 'good' : ''}`}>{done ? 'Done' : 'To do'}</span>
    </div>
  );
}

function UploadForm({ action, label }: { action: (f: FormData) => Promise<void>; label: string }) {
  return (
    <form action={action} className="row" style={{ marginTop: 8 }}>
      <input type="file" name="file" accept=".pdf,.png,.jpg,.jpeg" required />
      <button type="submit" className="ghost">{label}</button>
    </form>
  );
}
