// Leads and early contact live in CRM OS. FundOS starts once a prospect is qualified.
// ('lead' and 'contacted' remain in the database enum for compatibility only.)
export const STAGES = [
  ['qualified', 'Qualified'],
  ['due_diligence', 'Due diligence'],
  ['soft_circled', 'Soft-circled'],
  ['docs_sent', 'Docs sent'],
  ['committed', 'Committed'],
  ['funded', 'Funded'],
  ['declined', 'Declined'],
] as const;
export type Stage = (typeof STAGES)[number][0];
const LEGACY_STAGES: Record<string, string> = { lead: 'Lead', contacted: 'Contacted' };
export const stageLabel = (s: string) => STAGES.find(([k]) => k === s)?.[1] ?? LEGACY_STAGES[s] ?? s;

export const INVESTOR_TYPES = [
  ['individual', 'Individual'],
  ['joint', 'Joint'],
  ['trust', 'Trust'],
  ['llc', 'LLC'],
  ['partnership', 'Partnership'],
  ['corporation', 'Corporation'],
  ['ira', 'Self-directed IRA'],
  ['other', 'Other'],
] as const;

export const ACCREDITATION = [
  ['not_started', 'Not started', ''],
  ['pending', 'Pending', 'warn'],
  ['verified', 'Verified', 'good'],
  ['expired', 'Expired', 'bad'],
  ['rejected', 'Rejected', 'bad'],
] as const;
export const accreditation = (s: string) => ACCREDITATION.find(([k]) => k === s) ?? ACCREDITATION[0];

export const TXN_KINDS = [
  ['contribution', 'Contribution'],
  ['distribution', 'Distribution'],
  ['return_of_capital', 'Return of capital'],
  ['fee', 'Fee'],
] as const;
export const txnLabel = (s: string) => (s === 'reversal' ? 'Reversal' : TXN_KINDS.find(([k]) => k === s)?.[1] ?? s);

/** Categories investors must read before subscribing (and that counsel can see). */
export const OFFERING_CATEGORIES = ['offering', 'lpa'];

export const DOC_CATEGORIES = [
  ['offering', 'Offering (PPM, fact sheet, deck)'],
  ['lpa', 'LPA / Operating Agreement'],
  ['subscription', 'Subscription docs'],
  ['report', 'Quarterly report'],
  ['tax', 'Tax (K-1, W-9)'],
  ['accreditation', 'Accreditation evidence'],
  ['notice', 'Notice'],
  ['general', 'General'],
] as const;

export const ROLE_LABELS: Record<string, string> = {
  owner: 'Owner',
  admin: 'Admin',
  investor_relations: 'Investor relations',
  viewer: 'Viewer',
  investor: 'Investor',
  counsel: 'Outside counsel',
  accountant: 'Accountant / CPA',
};

export const US_STATES: [string, string][] = [
  ['AL', 'Alabama'], ['AK', 'Alaska'], ['AZ', 'Arizona'], ['AR', 'Arkansas'], ['CA', 'California'], ['CO', 'Colorado'],
  ['CT', 'Connecticut'], ['DE', 'Delaware'], ['DC', 'District of Columbia'], ['FL', 'Florida'], ['GA', 'Georgia'],
  ['HI', 'Hawaii'], ['ID', 'Idaho'], ['IL', 'Illinois'], ['IN', 'Indiana'], ['IA', 'Iowa'], ['KS', 'Kansas'],
  ['KY', 'Kentucky'], ['LA', 'Louisiana'], ['ME', 'Maine'], ['MD', 'Maryland'], ['MA', 'Massachusetts'],
  ['MI', 'Michigan'], ['MN', 'Minnesota'], ['MS', 'Mississippi'], ['MO', 'Missouri'], ['MT', 'Montana'],
  ['NE', 'Nebraska'], ['NV', 'Nevada'], ['NH', 'New Hampshire'], ['NJ', 'New Jersey'], ['NM', 'New Mexico'],
  ['NY', 'New York'], ['NC', 'North Carolina'], ['ND', 'North Dakota'], ['OH', 'Ohio'], ['OK', 'Oklahoma'],
  ['OR', 'Oregon'], ['PA', 'Pennsylvania'], ['PR', 'Puerto Rico'], ['RI', 'Rhode Island'], ['SC', 'South Carolina'],
  ['SD', 'South Dakota'], ['TN', 'Tennessee'], ['TX', 'Texas'], ['UT', 'Utah'], ['VT', 'Vermont'], ['VA', 'Virginia'],
  ['WA', 'Washington'], ['WV', 'West Virginia'], ['WI', 'Wisconsin'], ['WY', 'Wyoming'],
];

/** Why a contact was moved off the 506(c) pipeline to the future raise (506(b)) list. */
export const HOLD_LABELS: Record<string, string> = {
  not_accredited: 'Not accredited',
  could_not_verify: 'Could not verify accreditation',
  not_now: 'Interested, not ready now',
  other: 'Other',
};

/** How distributions are calculated above the pref. Counsel confirms the LPA wording. */
export const WATERFALL_TYPES: Record<string, string> = {
  whole_fund: 'Whole fund (European): all contributed capital and the pref go back to investors before any GP carry',
  deal_by_deal: 'Deal by deal (American): each property is calculated separately, usually with a GP clawback',
};
