'use server';

import { revalidatePath } from 'next/cache';
import { requireRole, WRITE_ROLES, CAPITAL_ROLES } from '@/lib/session';
import { parseAmount } from '@/lib/money';
import { back, errorText } from '@/lib/flash';
import { STAGES, stageLabel, HOLD_LABELS } from '@/lib/labels';
import { signInLink, sendInviteEmail, type InviteState } from '@/lib/invite';
import { INTERESTS, HOLD_TOLERANCE, RE_EXPERIENCE } from '@/lib/matching';

const str = (f: FormData, k: string) => {
  const v = String(f.get(k) ?? '').trim();
  return v === '' ? null : v;
};
const optAmount = (f: FormData, k: string) => (str(f, k) ? parseAmount(f.get(k)) : null);

export async function createInvestor(formData: FormData) {
  let id: string | undefined;
  let err: string | undefined;
  try {
    const { supabase, orgId } = await requireRole(WRITE_ROLES);
    const name = str(formData, 'display_name');
    if (!name) throw new Error('Name is required');
    const { data, error } = await supabase
      .from('investors')
      .insert({
        organization_id: orgId,
        display_name: name,
        investor_type: str(formData, 'investor_type') ?? 'individual',
        email: str(formData, 'email'),
        phone: str(formData, 'phone'),
        source: str(formData, 'source'),
        target_amount: optAmount(formData, 'target_amount'),
        stage: 'qualified',
      })
      .select('id')
      .single();
    if (error) throw error;
    id = data.id;
  } catch (e) {
    err = errorText(e);
  }
  if (err) back('/investors', 'error', err);
  back(`/investors/${id}`, 'ok', 'Investor added.');
}

export async function updateInvestor(id: string, formData: FormData) {
  let err: string | undefined;
  try {
    const { supabase, user, orgId } = await requireRole(WRITE_ROLES);
    const { data: before } = await supabase.from('investors').select('stage').eq('id', id).single();
    const stage = str(formData, 'stage');
    if (stage && !STAGES.some(([k]) => k === stage)) throw new Error('Unknown stage');

    const { error } = await supabase
      .from('investors')
      .update({
        display_name: str(formData, 'display_name'),
        investor_type: str(formData, 'investor_type'),
        email: str(formData, 'email'),
        phone: str(formData, 'phone'),
        source: str(formData, 'source'),
        stage,
        target_amount: optAmount(formData, 'target_amount'),
        next_follow_up: str(formData, 'next_follow_up'),
        accreditation_status: str(formData, 'accreditation_status'),
        accreditation_verified_at: str(formData, 'accreditation_verified_at'),
        accreditation_expires_at: str(formData, 'accreditation_expires_at'),
        notes: str(formData, 'notes'),
        home_state: str(formData, 'home_state'),
      })
      .eq('id', id);
    if (error) throw error;

    if (before && stage && before.stage !== stage) {
      await supabase.from('investor_activities').insert({
        organization_id: orgId,
        investor_id: id,
        kind: 'stage_change',
        body: `Stage: ${stageLabel(before.stage)} → ${stageLabel(stage)}`,
        created_by: user.id,
      });
    }
  } catch (e) {
    err = errorText(e);
  }
  revalidatePath('/investors');
  back(`/investors/${id}`, err ? 'error' : 'ok', err ?? 'Saved.');
}

export async function addActivity(id: string, formData: FormData) {
  let err: string | undefined;
  try {
    const { supabase, user, orgId } = await requireRole(WRITE_ROLES);
    const body = str(formData, 'body');
    if (!body) throw new Error('Write something first');
    const { error } = await supabase.from('investor_activities').insert({
      organization_id: orgId,
      investor_id: id,
      kind: str(formData, 'kind') ?? 'note',
      body,
      created_by: user.id,
    });
    if (error) throw error;
  } catch (e) {
    err = errorText(e);
  }
  back(`/investors/${id}`, err ? 'error' : 'ok', err ?? 'Logged.');
}

export async function addCommitment(investorId: string, formData: FormData) {
  let err: string | undefined;
  try {
    const { supabase, orgId } = await requireRole(WRITE_ROLES);
    const fundId = str(formData, 'fund_id');
    const amount = parseAmount(formData.get('amount'));
    const { data: fund } = await supabase.from('funds').select('min_commitment').eq('id', fundId!).single();
    if (!fund) throw new Error('Fund not found');
    if (Number(amount) < Number(fund.min_commitment)) {
      throw new Error(`Below the fund minimum of $${Number(fund.min_commitment).toLocaleString()}`);
    }
    const { error } = await supabase.from('commitments').insert({
      organization_id: orgId,
      fund_id: fundId,
      investor_id: investorId,
      amount,
      status: 'pending',
      signed_at: str(formData, 'signed_at'),
    });
    if (error) throw error;
  } catch (e) {
    err = errorText(e);
  }
  back(`/investors/${investorId}`, err ? 'error' : 'ok', err ?? 'Commitment recorded as pending.');
}

export async function setCommitmentStatus(investorId: string, commitmentId: string, status: 'accepted' | 'cancelled') {
  let err: string | undefined;
  try {
    const { supabase } = await requireRole(CAPITAL_ROLES);
    if (status === 'accepted') {
      // 506(c): accept only from investors whose accreditation has been verified.
      const { data: inv } = await supabase
        .from('investors')
        .select('accreditation_status, accreditation_expires_at')
        .eq('id', investorId)
        .single();
      const today = new Date().toISOString().slice(0, 10);
      if (inv?.accreditation_status !== 'verified') throw new Error('Verify accreditation before accepting a commitment.');
      if (inv.accreditation_expires_at && inv.accreditation_expires_at < today) throw new Error('Accreditation has expired.');
    }
    const { error } = await supabase.from('commitments').update({ status }).eq('id', commitmentId);
    if (error) throw error;
  } catch (e) {
    err = errorText(e);
  }
  back(`/investors/${investorId}`, err ? 'error' : 'ok', err ?? `Commitment ${status}.`);
}

/** Invite an investor to the portal: create their login link, link it to this record, email it (or return it to copy). */
export async function invitePortal(investorId: string, _prev: InviteState, formData: FormData): Promise<InviteState> {
  try {
    const { supabase, orgId, orgName } = await requireRole(CAPITAL_ROLES);
    const email = String(formData.get('email') ?? '').trim().toLowerCase();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return { error: 'Enter a valid email address.' };

    const { url, isNew } = await signInLink(supabase, orgId, email);
    const { error } = await supabase.rpc('link_portal_user', { p_investor_id: investorId, p_email: email });
    if (error) throw error;
    // Open a subscription for each fund that is raising, so onboarding is waiting for them.
    const { data: raising } = await supabase.from('funds').select('id').eq('organization_id', orgId).eq('status', 'raising');
    for (const f of raising ?? []) {
      await supabase.from('subscriptions').insert({ organization_id: orgId, fund_id: f.id, investor_id: investorId }); // ignore if already open
    }

    revalidatePath(`/investors/${investorId}`);
    const sent = await sendInviteEmail({ to: email, orgName, url, forInvestor: true, isNew }).catch(() => false);
    return sent
      ? { ok: `Portal invite emailed to ${email}.` }
      : { ok: `Portal access granted. Email isn't set up yet, so send ${email} this one-time link yourself:`, link: url };
  } catch (e) {
    return { error: errorText(e) };
  }
}

/** Fresh sign-in link for an investor who already has portal access. */
export async function sendPortalLink(investorId: string, _prev: InviteState): Promise<InviteState> {
  try {
    const { supabase, orgId, orgName } = await requireRole(CAPITAL_ROLES);
    const { data: email, error: e1 } = await supabase.rpc('portal_email', { p_investor_id: investorId });
    if (e1) throw e1;
    if (!email) return { error: 'This investor has no portal login yet.' };
    const { url } = await signInLink(supabase, orgId, email as string);
    const sent = await sendInviteEmail({ to: email as string, orgName, url, forInvestor: true, isNew: false }).catch(() => false);
    return sent ? { ok: `Sign-in link emailed to ${email}.` } : { ok: `Send ${email} this one-time link:`, link: url };
  } catch (e) {
    return { error: errorText(e) };
  }
}

const HOLD_REASONS = ['not_accredited', 'could_not_verify', 'not_now', 'other'];

/** Keep a contact for a later 506(b) raise: off the 506(c) pipeline, with the relationship facts counsel needs. */
export async function holdForFutureRaise(id: string, formData: FormData) {
  let err: string | undefined;
  try {
    const { supabase, user, orgId } = await requireRole(WRITE_ROLES);
    const reason = str(formData, 'held_reason');
    if (!reason || !HOLD_REASONS.includes(reason)) throw new Error('Choose a reason');
    const pub = str(formData, 'first_contact_public');
    const since = str(formData, 'relationship_established_on');
    if (since && since > new Date().toISOString().slice(0, 10)) throw new Error('The relationship date cannot be in the future');
    const { data: before } = await supabase.from('investors').select('held_at').eq('id', id).single();
    const { error } = await supabase
      .from('investors')
      .update({
        held_at: before?.held_at ?? new Date().toISOString(),
        held_reason: reason,
        stage: 'declined',
        next_follow_up: str(formData, 'next_follow_up'),
        first_contact_public: pub === 'yes' ? true : pub === 'no' ? false : null,
        relationship_established_on: since,
        relationship_basis: str(formData, 'relationship_basis'),
      })
      .eq('id', id);
    if (error) throw error;
    if (!before?.held_at) {
      await supabase.from('investor_activities').insert({
        organization_id: orgId, investor_id: id, kind: 'stage_change', created_by: user.id,
        body: `Moved to the future raise (506(b)) list: ${HOLD_LABELS[reason]}`,
      });
    }
  } catch (e) {
    err = errorText(e);
  }
  revalidatePath('/investors');
  back(`/investors/${id}`, err ? 'error' : 'ok', err ?? 'Saved to the future raise list.');
}

export async function returnToPipeline(id: string) {
  let err: string | undefined;
  try {
    const { supabase, user, orgId } = await requireRole(WRITE_ROLES);
    const { error } = await supabase.from('investors').update({ held_at: null, held_reason: null, stage: 'qualified' }).eq('id', id);
    if (error) throw error;
    await supabase.from('investor_activities').insert({
      organization_id: orgId, investor_id: id, kind: 'stage_change', created_by: user.id,
      body: 'Moved from the future raise list back to the pipeline (Qualified)',
    });
  } catch (e) {
    err = errorText(e);
  }
  revalidatePath('/investors');
  back(`/investors/${id}`, err ? 'error' : 'ok', err ?? 'Back in the pipeline as Qualified.');
}

/** Owner only: permanently delete a test or mistaken investor and everything attached, including files. */
export async function deleteInvestor(id: string, formData: FormData) {
  let err: string | undefined;
  let name = '';
  try {
    const { supabase, orgId } = await requireRole(['owner']);
    const { data: docs } = await supabase.from('documents').select('storage_path').eq('investor_id', id);
    const { data: inv } = await supabase.from('investors').select('display_name').eq('id', id).single();
    name = inv?.display_name ?? '';
    const { error } = await supabase.rpc('delete_investor_record', { p_org: orgId, p_investor: id, p_confirm: String(formData.get('confirm') ?? '').trim() });
    if (error) throw error;
    const paths = (docs ?? []).map((d) => d.storage_path);
    if (paths.length) await supabase.storage.from('documents').remove(paths);
  } catch (e) {
    err = errorText(e);
  }
  if (err) back(`/investors/${id}`, 'error', err);
  revalidatePath('/', 'layout');
  back('/investors', 'ok', `Deleted ${name} and their records.`);
}

/** What the investor has told you about how they invest: used by AI matching. */
export async function saveMatchProfile(id: string, formData: FormData) {
  let err: string | undefined;
  try {
    const { supabase } = await requireRole(WRITE_ROLES);
    const pick = (k: string, allowed: string[]) => {
      const v = str(formData, k);
      if (v && !allowed.includes(v)) throw new Error('Unknown choice');
      return v;
    };
    const lo = optAmount(formData, 'check_size_min');
    const hi = optAmount(formData, 'check_size_max');
    if (lo && hi && Number(lo) > Number(hi)) throw new Error('The smallest check size is larger than the largest');
    const interests = formData.getAll('interests').map(String).filter((k) => INTERESTS.some(([x]) => x === k));
    const markets = str(formData, 'preferred_markets');
    if (markets && markets.length > 300) throw new Error('Preferred markets is too long');
    const { error } = await supabase.from('investors').update({
      check_size_min: lo,
      check_size_max: hi,
      interests,
      preferred_markets: markets,
      hold_tolerance: pick('hold_tolerance', HOLD_TOLERANCE.map(([k]) => k)),
      re_experience: pick('re_experience', RE_EXPERIENCE.map(([k]) => k)),
    }).eq('id', id);
    if (error) throw error;
  } catch (e) {
    err = errorText(e);
  }
  back(`/investors/${id}`, err ? 'error' : 'ok', err ?? 'Matching profile saved.');
}
