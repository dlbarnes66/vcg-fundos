// AI investor matching: what is sent to Claude, and how its answer is checked.
// Only investment-related facts are sent. Never names, emails, phones, addresses, or
// personal traits (age, race, gender, religion, health, family). Investors are
// referred to as I1, I2… and mapped back here.

export const INTERESTS: [string, string][] = [
  ['veteran_housing', 'Veteran housing / impact'],
  ['multifamily', 'Multifamily'],
  ['single_family', 'Single-family / small multifamily'],
  ['affordable', 'Affordable / workforce housing'],
  ['cash_flow', 'Steady cash flow'],
  ['growth', 'Growth / appreciation'],
  ['tax', 'Tax benefits (depreciation)'],
];
export const HOLD_TOLERANCE: [string, string][] = [
  ['under_3', 'Under 3 years'], ['3_5', '3–5 years'], ['5_7', '5–7 years'], ['7_10', '7–10 years'], ['over_10', '10+ years'],
];
export const RE_EXPERIENCE: [string, string][] = [
  ['none', 'First real estate investment'], ['some', 'Some real estate investing'], ['experienced', 'Experienced real estate investor'],
];
const label = (list: [string, string][], k: string | null | undefined) => (k ? list.find(([x]) => x === k)?.[1] ?? null : null);

export type InvestorRow = {
  id: string;
  investor_type: string;
  stage: string;
  accreditation_status: string;
  accreditation_expires_at: string | null;
  target_amount: string | null;
  check_size_min: string | null;
  check_size_max: string | null;
  interests: string[] | null;
  preferred_markets: string | null;
  hold_tolerance: string | null;
  re_experience: string | null;
  home_state: string | null;
  source: string | null;
  notes: string | null;
  held_reason: string | null;
  first_contact_public: boolean | null;
  relationship_established_on: string | null;
};
export type Signals = {
  activities: { kind: string; body: string; created_at: string }[];
  docsOpened: number;
  lastDocOpen: string | null;
  commitment: { status: string; amount: string } | null;
};

const clip = (s: string | null | undefined, n: number) => (s ? (s.length > n ? `${s.slice(0, n)}…` : s) : null);
const days = (iso: string | null, now: Date) => (iso ? Math.max(0, Math.round((now.getTime() - new Date(iso).getTime()) / 86400000)) : null);

/** One investor as Claude sees it. Free text is clipped and must not carry contact details. */
export function investorFacts(ref: string, i: InvestorRow, s: Signals, now = new Date()) {
  const lastTouch = s.activities[0]?.created_at ?? null;
  return {
    ref,
    type: i.investor_type,
    pipeline_stage: i.stage,
    accreditation: i.accreditation_status,
    accreditation_expires: i.accreditation_expires_at,
    intended_amount: i.target_amount ? Number(i.target_amount) : null,
    typical_check: i.check_size_min || i.check_size_max ? { min: i.check_size_min ? Number(i.check_size_min) : null, max: i.check_size_max ? Number(i.check_size_max) : null } : null,
    interests: (i.interests ?? []).map((k) => label(INTERESTS, k) ?? k),
    preferred_markets: clip(i.preferred_markets, 200),
    hold_tolerance: label(HOLD_TOLERANCE, i.hold_tolerance),
    real_estate_experience: label(RE_EXPERIENCE, i.re_experience),
    home_state: i.home_state,
    lead_source: clip(i.source, 80),
    existing_commitment: s.commitment ? { status: s.commitment.status, amount: Number(s.commitment.amount) } : null,
    data_room_documents_opened: s.docsOpened,
    days_since_last_document_open: days(s.lastDocOpen, now),
    days_since_last_contact: days(lastTouch, now),
    recent_contact_log: s.activities.slice(0, 5).map((a) => `${a.created_at.slice(0, 10)} ${a.kind}: ${clip(redact(a.body), 240)}`),
    team_notes: clip(redact(i.notes), 600),
    future_raise: i.held_reason
      ? { reason: i.held_reason, first_contact_through_public_advertising: i.first_contact_public, relationship_established_on: i.relationship_established_on }
      : null,
  };
}

/** Strip emails and phone numbers from free text before it leaves FundOS. */
export function redact(s: string | null | undefined) {
  if (!s) return s ?? null;
  return s
    .replace(/[^\s@]+@[^\s@]+\.[^\s@]+/g, '[email]')
    .replace(/(\+?1[\s.-]?)?\(?\d{3}\)?[\s.-]?\d{3}[\s.-]?\d{4}/g, '[phone]')
    .replace(/\b\d{3}-\d{2}-\d{4}\b/g, '[number]');
}

export const SYSTEM_PROMPT = `You help a private real estate fund manager decide which existing contacts to follow up with first.
You score how well each contact fits ONE fund and how ready they are to invest, based only on the investment facts given.
Rules:
- Use only the facts provided. If a fact is missing, say it's unknown; never guess at wealth or personal details.
- Never consider or mention age, race, ethnicity, national origin, gender, religion, disability, health, marital or family status, or veteran status of the investor.
- This is an internal prioritization aid for the fund's team, not investment advice to the investor. Do not say the investment is suitable for anyone.
- Score 0-100: fit (check size vs. minimum, interests, markets, hold period, experience) and readiness (stage, recent contact, data-room activity, accreditation).
- likely_low / likely_high: a plausible commitment range in US dollars from their stated amounts; null if there is nothing to base it on. Never below the fund minimum unless they've said so.
- next_step: one short, specific action for the fund team (e.g. "Call to walk through the PPM; they opened it twice last week").
- cautions: blockers the team must clear (e.g. accreditation not verified, check size below the minimum, hold period shorter than the fund's). Empty string if none.
Reply with JSON only: {"matches":[{"ref":"I1","score":0,"likely_low":null,"likely_high":null,"reasons":"","next_step":"","cautions":""}]}. One entry per contact, same refs.`;

export type Match = { ref: string; score: number; likely_low: number | null; likely_high: number | null; reasons: string; next_step: string; cautions: string };

/** Parse and sanity-check Claude's reply. Unknown refs are dropped; numbers are clamped. */
export function parseMatches(text: string, refs: string[]): Match[] {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) throw new Error("Claude's answer wasn't in the expected format. Try again.");
  const raw = JSON.parse(text.slice(start, end + 1)) as { matches?: unknown[] };
  const out: Match[] = [];
  const seen = new Set<string>();
  for (const m of raw.matches ?? []) {
    const r = m as Record<string, unknown>;
    const ref = String(r.ref ?? '');
    if (!refs.includes(ref) || seen.has(ref)) continue;
    seen.add(ref);
    const money = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 && v < 1e11 ? Math.round(v) : null);
    let lo = money(r.likely_low);
    let hi = money(r.likely_high);
    if (lo != null && hi != null && lo > hi) [lo, hi] = [hi, lo];
    out.push({
      ref,
      score: Math.max(0, Math.min(100, Math.round(Number(r.score) || 0))),
      likely_low: lo,
      likely_high: hi,
      reasons: String(r.reasons ?? '').slice(0, 800),
      next_step: String(r.next_step ?? '').slice(0, 300),
      cautions: String(r.cautions ?? '').slice(0, 500),
    });
  }
  return out;
}

/** Rules that always apply, whatever the AI said. */
export function hardCautions(i: InvestorRow, fund: { min_commitment: string; exemption: string | null }, mode: 'current' | 'future') {
  const c: string[] = [];
  if (mode === 'current' && fund.exemption !== '506b' && i.accreditation_status !== 'verified') c.push('Accreditation must be verified before a 506(c) commitment can be accepted.');
  const min = Number(fund.min_commitment);
  const stated = Number(i.check_size_max ?? i.target_amount ?? 0);
  if (min > 0 && stated > 0 && stated < min) c.push(`Their stated amount is below the $${min.toLocaleString('en-US')} minimum.`);
  if (mode === 'future' && i.first_contact_public !== false && !i.relationship_established_on)
    c.push('Record when a substantive relationship was established before offering a 506(b).');
  return c;
}
