import { createClient } from '@supabase/supabase-js';

/**
 * Service-role client. SERVER ONLY, and used for exactly two things:
 *  1. creating sign-in links for invites. All permission checks happen first, with the caller's
 *     own session, in database functions (add_staff_member, link_portal_user, user_exists);
 *  2. recording accreditation results from VerifyInvestor (lib/accreditation-sync.ts): the
 *     webhook has no user session, so results go through vi_record_result, which only the
 *     service role may call, and statuses are always re-read from VerifyInvestor's API.
 * Never import this from a client component, and never use it for anything else.
 */
export function adminClient() {
  if (typeof window !== 'undefined') throw new Error('adminClient is server-only');
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!key) throw new Error('Set SUPABASE_SERVICE_ROLE_KEY in Vercel (type: Secret).');
  return createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, key, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}
