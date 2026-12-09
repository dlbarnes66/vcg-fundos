import { adminClient } from '@/lib/supabase/admin';
import { findRequestByIdentifier, getCertificate, getRequest, normalizeStatus, viConfig } from '@/lib/verifyinvestor';

export type SyncResult = { status: string; changed: boolean };

const DAY = 86_400_000;
const ymd = (d: Date) => d.toISOString().slice(0, 10);

/**
 * Looks up a verification on VerifyInvestor and records the result.
 * SERVER ONLY. Callers must first confirm the person asking may see this check (the investor
 * it belongs to, or staff) — or, for the webhook, that the request is signed by VerifyInvestor.
 * We never trust a status sent to us: it is always re-read from VerifyInvestor's API.
 */
export async function syncVerification(identifier: string): Promise<SyncResult> {
  if (!viConfig().ready) throw new Error('VerifyInvestor is not configured.');
  const admin = adminClient();
  const { data: check, error } = await admin.from('accreditation_checks').select('*').eq('identifier', identifier).maybeSingle();
  if (error) throw error;
  if (!check) throw new Error('Verification not found');
  if (check.status === 'accredited' && check.certificate_document_id) return { status: check.status, changed: false };

  const req = check.provider_request_id ? await getRequest(check.provider_request_id) : await findRequestByIdentifier(identifier);
  if (!req) return { status: check.status, changed: false }; // investor hasn't started on VerifyInvestor yet
  if (req.identifier && req.identifier !== identifier) throw new Error('VerifyInvestor request does not match this verification');

  const status = normalizeStatus(req.status);
  let certificate: string | null = check.certificate_document_id;
  let expires: string | null = null;

  if (status === 'accredited') {
    // VerifyInvestor gives an expiry date; if it ever doesn't, fall back to 90 days from completion.
    const done = req.completedAt ? new Date(req.completedAt) : new Date();
    expires = req.verifiedExpiresAt?.slice(0, 10) ?? ymd(new Date(done.getTime() + 90 * DAY));
    if (!certificate) {
      const pdf = await getCertificate(req.id);
      if (pdf) {
        const path = `${check.organization_id}/lp/${check.investor_id}/${crypto.randomUUID()}-verifyinvestor-certificate.pdf`;
        const { error: upErr } = await admin.storage.from('documents').upload(path, new Blob([new Uint8Array(pdf)], { type: 'application/pdf' }), { contentType: 'application/pdf', upsert: false });
        if (upErr) throw upErr;
        const { data: doc, error: dErr } = await admin.from('documents').insert({
          organization_id: check.organization_id, investor_id: check.investor_id,
          title: `Accredited investor certificate (VerifyInvestor, valid until ${expires})`,
          category: 'accreditation', visibility: 'investor', storage_path: path, size_bytes: pdf.length,
        }).select('id').single();
        if (dErr) throw dErr;
        certificate = doc.id;
      }
    }
  }

  const { error: rpcErr } = await admin.rpc('vi_record_result', {
    p_identifier: identifier, p_request_id: req.id, p_status: status, p_provider_status: req.status,
    p_expires: expires, p_completed: req.completedAt, p_certificate: certificate,
  });
  if (rpcErr) throw rpcErr;
  return { status, changed: status !== check.status || certificate !== check.certificate_document_id };
}
