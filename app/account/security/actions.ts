'use server';

import { redirect } from 'next/navigation';
import { createClient } from '@/lib/supabase/server';
import { createClient as createSupabase } from '@supabase/supabase-js';
import { errorText } from '@/lib/flash';
import { sendEmail } from '@/lib/notify';

export type EnrollState = { factorId?: string; qr?: string; secret?: string; error?: string };

/** Starts authenticator-app setup and returns the QR code to scan. */
export async function startEnroll(_prev: EnrollState): Promise<EnrollState> {
  try {
    const supabase = await createClient();
    // Clear any half-finished setups so they don't pile up.
    const { data: list } = await supabase.auth.mfa.listFactors();
    for (const f of list?.all ?? []) {
      if (f.status === 'unverified') await supabase.auth.mfa.unenroll({ factorId: f.id });
    }
    const { data, error } = await supabase.auth.mfa.enroll({ factorType: 'totp', friendlyName: `Authenticator ${new Date().toISOString().slice(0, 10)}` });
    if (error) throw error;
    return { factorId: data.id, qr: data.totp.qr_code, secret: data.totp.secret };
  } catch (e) {
    return { error: errorText(e) };
  }
}

export async function confirmEnroll(factorId: string, formData: FormData) {
  const code = String(formData.get('code') ?? '').replace(/\s/g, '');
  const supabase = await createClient();
  const { error } = await supabase.auth.mfa.challengeAndVerify({ factorId, code });
  if (error) redirect(`/account/security?error=${encodeURIComponent("That code didn't match. Codes change every 30 seconds; try the current one.")}`);
  redirect('/account/security?ok=1');
}

export async function removeFactor(factorId: string) {
  const supabase = await createClient();
  const { error } = await supabase.auth.mfa.unenroll({ factorId });
  if (error) redirect(`/account/security?error=${encodeURIComponent(error.message.includes('AAL2') ? 'Sign in with your code first, then remove it.' : error.message)}`);
  redirect('/account/security?removed=1');
}

/** Step-up at sign-in: verify the 6-digit code for the user's authenticator. */
export async function verifyMfa(formData: FormData) {
  const code = String(formData.get('code') ?? '').replace(/\s/g, '');
  const next = String(formData.get('next') ?? '/');
  const safeNext = next.startsWith('/') && !next.startsWith('//') && !next.includes('\\') ? next : '/';
  const supabase = await createClient();
  const { data: list } = await supabase.auth.mfa.listFactors();
  const factor = list?.totp?.find((f) => f.status === 'verified');
  if (!factor) redirect('/account/security?required=1');
  const { error } = await supabase.auth.mfa.challengeAndVerify({ factorId: factor.id, code });
  if (error) redirect(`/mfa?error=1&next=${encodeURIComponent(safeNext)}`);
  redirect(safeNext);
}

/**
 * Change password while signed in. The current password is checked on a separate, throwaway
 * client so the signed-in session (and its two-factor level) is left alone. Afterwards every
 * other device is signed out, and a notice is emailed if email is set up.
 */
export async function changePassword(formData: FormData) {
  const current = String(formData.get('current') ?? '');
  const password = String(formData.get('password') ?? '');
  const confirm = String(formData.get('confirm') ?? '');
  const fail = (m: string): never => redirect(`/account/security?pwerror=${encodeURIComponent(m)}#password`);

  if (!current) fail('Enter your current password.');
  if (password.length < 12) fail('Use at least 12 characters for the new password.');
  if (password.length > 200) fail('That password is too long.');
  if (password !== confirm) fail("The two new passwords don't match.");
  if (password === current) fail('Choose a password different from your current one.');

  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user?.email) redirect('/login');
  // Accounts with two-factor must have entered their code this session before changing the password.
  const { data: aal } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
  if (aal?.nextLevel === 'aal2' && aal.currentLevel !== 'aal2') redirect('/mfa?next=/account/security');

  const check = createSupabase(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
  const { data: verified, error: wrong } = await check.auth.signInWithPassword({ email: user!.email!, password: current });
  if (wrong || verified.user?.id !== user!.id) fail('Your current password is incorrect.');
  await check.auth.signOut({ scope: 'local' }).catch(() => {});

  const { error } = await supabase.auth.updateUser({ password });
  if (error) fail(/reauthenticat|nonce/i.test(error.message) ? 'Supabase needs you to sign in again first. Sign out, sign back in, and try again.' : error.message);
  await supabase.auth.signOut({ scope: 'others' }).catch(() => {});
  await sendEmail({
    to: [user!.email!],
    subject: 'Your FundOS password was changed',
    heading: 'Your password was changed',
    lines: [
      `The password for ${user!.email} was changed on ${new Date().toUTCString()}.`,
      'Other devices were signed out. If this wasn’t you, contact the fund manager right away.',
    ],
  }).catch(() => false);
  redirect('/account/security?pwok=1#password');
}
