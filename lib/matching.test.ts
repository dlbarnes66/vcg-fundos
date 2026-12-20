import { test } from 'node:test';
import assert from 'node:assert/strict';
import { investorFacts, parseMatches, hardCautions, redact, type InvestorRow } from './matching.ts';

const inv: InvestorRow = {
  id: 'x', investor_type: 'individual', stage: 'due_diligence', accreditation_status: 'pending', accreditation_expires_at: null,
  target_amount: '100000', check_size_min: '50000', check_size_max: '150000', interests: ['veteran_housing'], preferred_markets: 'NC',
  hold_tolerance: '7_10', re_experience: 'some', home_state: 'NC', source: 'Website', notes: 'Call 251-555-1212 or jo@x.com',
  held_reason: null, first_contact_public: null, relationship_established_on: null,
};

test('facts carry no contact details or identity', () => {
  const f = investorFacts('I1', inv, { activities: [{ kind: 'call', body: 'Spoke; email bob@y.org', created_at: '2026-12-10T00:00:00Z' }], docsOpened: 2, lastDocOpen: '2026-12-15T00:00:00Z', commitment: null }, new Date('2026-12-20T00:00:00Z'));
  const s = JSON.stringify(f);
  assert.ok(!s.includes('251-555') && !s.includes('jo@x.com') && !s.includes('bob@y.org'));
  assert.ok(!('id' in f) && !('email' in f) && !('display_name' in f));
  assert.equal(f.days_since_last_document_open, 5);
  assert.deepEqual(f.interests, ['Veteran housing / impact']);
});

test('redact phones and emails', () => {
  assert.equal(redact('(919) 555-0100 / a@b.co'), '[phone] / [email]');
});

test('parse clamps, swaps and drops unknown refs', () => {
  const m = parseMatches('Here: {"matches":[{"ref":"I1","score":140,"likely_low":200000,"likely_high":50000,"reasons":"r","next_step":"n","cautions":""},{"ref":"I9","score":50},{"ref":"I1","score":10}]}', ['I1', 'I2']);
  assert.equal(m.length, 1);
  assert.equal(m[0].score, 100);
  assert.deepEqual([m[0].likely_low, m[0].likely_high], [50000, 200000]);
});

test('parse rejects non-JSON', () => {
  assert.throws(() => parseMatches('sorry', ['I1']));
});

test('hard cautions', () => {
  const fund = { min_commitment: '200000', exemption: '506c' };
  const c = hardCautions(inv, fund, 'current');
  assert.ok(c.some((x) => x.includes('Accreditation')) && c.some((x) => x.includes('below')));
  assert.ok(hardCautions(inv, { min_commitment: '50000', exemption: '506c' }, 'future').some((x) => x.includes('substantive relationship')));
  assert.equal(hardCautions({ ...inv, accreditation_status: 'verified' }, { min_commitment: '50000', exemption: '506c' }, 'current').length, 0);
});
