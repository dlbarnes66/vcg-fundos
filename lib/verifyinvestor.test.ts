import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  normalizeStatus, validWebhookSignature, webhookIdentifier, viConfig,
  findRequestByIdentifier, getRequest, getCertificate,
} from './verifyinvestor.ts';

const ID = 'vi_' + 'ab'.repeat(32);

test('statuses map onto ours; anything unknown is still in progress', () => {
  assert.equal(normalizeStatus('accredited'), 'accredited');
  assert.equal(normalizeStatus('not_accredited'), 'not_accredited');
  assert.equal(normalizeStatus('self_not_accredited'), 'not_accredited');
  assert.equal(normalizeStatus('declined_by_investor'), 'declined');
  assert.equal(normalizeStatus('accepted_expire'), 'expired');
  assert.equal(normalizeStatus('declined_expire'), 'expired');
  for (const s of ['waiting_for_review', 'in_review', 'accepted_by_investor', 'waiting_for_information_from_investor', '', null, 'something_new']) {
    assert.equal(normalizeStatus(s), 'in_progress', String(s));
  }
});

test('webhook signature: HMAC-SHA256 of the raw body, hex or base64; anything else fails', () => {
  const body = JSON.stringify({ action: 'verification_result', eapi_identifier: ID, status: 'accredited' });
  const mac = createHmac('sha256', 'shh').update(body).digest();
  assert.ok(validWebhookSignature(body, mac.toString('hex'), 'shh'));
  assert.ok(validWebhookSignature(body, mac.toString('base64'), 'shh'));
  assert.ok(validWebhookSignature(body, 'sha256=' + mac.toString('hex'), 'shh'));
  assert.ok(!validWebhookSignature(body + ' ', mac.toString('hex'), 'shh'), 'tampered body');
  assert.ok(!validWebhookSignature(body, mac.toString('hex'), 'other'), 'wrong secret');
  assert.ok(!validWebhookSignature(body, null, 'shh'), 'missing header');
  assert.ok(!validWebhookSignature(body, mac.toString('hex'), ''), 'no secret configured');
});

test('webhook identifier: only our vi_ identifiers are accepted', () => {
  assert.equal(webhookIdentifier({ eapi_identifier: ID }), ID);
  assert.equal(webhookIdentifier({ identifier: ID }), ID);
  assert.equal(webhookIdentifier({ identifier: 'someone-elses' }), null);
  assert.equal(webhookIdentifier({ identifier: ID + "' or 1=1" }), null);
  assert.equal(webhookIdentifier({}), null);
});

test('config: staging by default, production when asked, ready only with both tokens', () => {
  const keep = { ...process.env };
  try {
    delete process.env.VERIFYINVESTOR_BASE_URL;
    process.env.VERIFYINVESTOR_ENV = '';
    process.env.VERIFYINVESTOR_API_TOKEN = 'a';
    process.env.VERIFYINVESTOR_EMBED_TOKEN = '';
    assert.equal(viConfig().host, 'https://verifyinvestor-staging.herokuapp.com');
    assert.equal(viConfig().ready, false);
    process.env.VERIFYINVESTOR_ENV = 'production';
    process.env.VERIFYINVESTOR_EMBED_TOKEN = 'b';
    const c = viConfig();
    assert.equal(c.scriptUrl, 'https://www.verifyinvestor.com/verify-investor-embedded-api.min.js');
    assert.equal(c.apiBase, 'https://www.verifyinvestor.com/api/v1');
    assert.equal(c.ready, true);
  } finally {
    process.env = keep;
  }
});

test('API calls: token header, lookup by identifier, status and certificate', async () => {
  const seen: { url: string; auth: string | undefined }[] = [];
  const server = createServer((req, res) => {
    seen.push({ url: req.url ?? '', auth: req.headers.authorization });
    const u = new URL(req.url ?? '', 'http://x');
    const json = (code: number, body: unknown) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
    if (u.pathname === '/api/v1/verification_requests') {
      // Includes someone else's request to prove we filter on our identifier.
      return json(200, [
        { id: 7, status: 'waiting_for_review', identifier: ID, legal_name: 'Vera' },
        { id: 9, status: 'accredited', identifier: 'not-ours' },
        { id: 8, status: 'accredited', identifier: ID, completed_at: '2026-12-09T15:00:00Z', verified_expires_at: '2027-03-09' },
      ]);
    }
    if (u.pathname === '/api/v1/verification_requests/8') return json(200, { id: 8, status: 'accredited', identifier: ID, verified_expires_at: '2027-03-09' });
    if (u.pathname === '/api/v1/verification_requests/8/certificate') { res.writeHead(200, { 'content-type': 'application/pdf' }); return res.end('%PDF-1.4 fake'); }
    if (u.pathname === '/api/v1/verification_requests/7/certificate') { res.writeHead(200, { 'content-type': 'text/html' }); return res.end('<html>login</html>'); }
    json(404, { error: 'not found' });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  const keep = { ...process.env };
  try {
    process.env.VERIFYINVESTOR_BASE_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    process.env.VERIFYINVESTOR_API_TOKEN = 'tok123';
    const found = await findRequestByIdentifier(ID);
    assert.equal(found?.id, '8', 'newest of our requests, ignoring others');
    assert.equal(found?.verifiedExpiresAt, '2027-03-09');
    assert.match(seen[0].url, /identifier=vi_/);
    assert.equal(seen[0].auth, 'Token tok123');
    assert.equal((await getRequest('8'))?.status, 'accredited');
    assert.equal(await getRequest('404'), null);
    const pdf = await getCertificate('8');
    assert.ok(pdf && pdf.length > 4);
    await assert.rejects(getCertificate('7'), /not a PDF/);
    assert.equal(await getCertificate('404'), null);
    assert.equal(await findRequestByIdentifier('vi_' + 'cd'.repeat(32)), null);
  } finally {
    process.env = keep;
    server.close();
  }
});
