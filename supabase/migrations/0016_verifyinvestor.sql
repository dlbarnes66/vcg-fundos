-- Accredited-investor verification through VerifyInvestor.com (Rule 506(c) "reasonable steps").
--
-- Flow: the investor clicks "Verify with VerifyInvestor" in step 4 of their subscription. That calls
-- lp_start_verification (their own session), which opens or reuses a check with a random identifier.
-- The identifier goes to VerifyInvestor's embedded window. When VerifyInvestor reports back (webhook,
-- or a status refresh), the server looks the request up on VerifyInvestor's API and records the
-- result with vi_record_result — callable only with the service role, never by investors or staff.
-- An accredited result marks the investor verified, files the certificate, and completes step 4.

create table accreditation_checks (
  id                   uuid primary key default gen_random_uuid(),
  organization_id      uuid not null,
  investor_id          uuid not null,
  subscription_id      uuid,
  provider             text not null default 'verifyinvestor',
  identifier           text not null unique,          -- sent to the provider; ties their request to ours
  provider_request_id  text unique,                   -- VerifyInvestor verification_request id
  status               text not null default 'started',
                       -- started | in_progress | accredited | not_accredited | declined | expired
  provider_status      text,                          -- raw provider status, for the audit trail
  verified_expires_at  date,
  completed_at         timestamptz,
  certificate_document_id uuid references documents(id) on delete set null,
  last_synced_at       timestamptz,
  created_by           uuid references auth.users(id),
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now(),
  check (status in ('started', 'in_progress', 'accredited', 'not_accredited', 'declined', 'expired')),
  foreign key (organization_id, investor_id) references investors(organization_id, id) on delete cascade,
  foreign key (organization_id, subscription_id) references subscriptions(organization_id, id) on delete set null (subscription_id)
);
create index on accreditation_checks (organization_id, investor_id, created_at desc);
create trigger accreditation_checks_touch before update on accreditation_checks for each row execute function touch_updated_at();
create trigger audit_accreditation_checks after insert or update or delete on accreditation_checks for each row execute function write_audit();

alter table accreditation_checks enable row level security;
create policy acc_checks_staff_read on accreditation_checks for select using (is_staff(organization_id));
create policy acc_checks_self_read  on accreditation_checks for select using (investor_id in (select my_investor_ids()));
-- No insert/update/delete policies: rows change only through the functions below.

-- ───────────── Investor: start (or reuse) a verification ─────────────
-- Returns the identifier to hand to VerifyInvestor plus the name/email to prefill.
create or replace function lp_start_verification(p_sub uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
declare s subscriptions; inv investors; c accreditation_checks; f funds; o organizations;
begin
  s := my_editable_subscription(p_sub);
  select * into inv from investors where id = s.investor_id;
  select * into f from funds where id = s.fund_id;
  select * into o from organizations where id = s.organization_id;
  if inv.accreditation_status = 'verified' and inv.accreditation_expires_at > current_date then
    raise exception 'Your accreditation is already verified (until %)', inv.accreditation_expires_at;
  end if;

  -- Reuse an open check so a second click continues the same request instead of starting over.
  select * into c from accreditation_checks
   where investor_id = s.investor_id and status in ('started', 'in_progress')
   order by created_at desc limit 1;
  if c.id is null then
    insert into accreditation_checks (organization_id, investor_id, subscription_id, identifier, created_by)
    values (s.organization_id, s.investor_id, s.id, 'vi_' || replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', ''), auth.uid())
    returning * into c;
    insert into investor_activities (organization_id, investor_id, kind, body)
    values (s.organization_id, s.investor_id, 'onboarding', 'Started accredited-investor verification with VerifyInvestor');
  elsif c.subscription_id is distinct from s.id then
    update accreditation_checks set subscription_id = s.id where id = c.id returning * into c;
  end if;

  if inv.accreditation_status in ('not_started', 'expired') then
    update investors set accreditation_status = 'pending' where id = inv.id;
  end if;

  return jsonb_build_object(
    'check_id', c.id, 'identifier', c.identifier, 'status', c.status,
    'legal_name', coalesce(s.legal_name, inv.display_name), 'email', inv.email,
    'portal_name', o.name, 'deal_name', f.name);
end $$;
revoke execute on function lp_start_verification(uuid) from public, anon;
grant execute on function lp_start_verification(uuid) to authenticated;

-- ───────────── Server only: record what VerifyInvestor reports ─────────────
-- p_status is already normalized by the app: in_progress | accredited | not_accredited | declined | expired.
-- Idempotent: the same result can arrive from both the webhook and a refresh.
create or replace function vi_record_result(
  p_identifier text, p_request_id text, p_status text, p_provider_status text,
  p_expires date, p_completed timestamptz, p_certificate uuid default null
) returns jsonb language plpgsql security definer set search_path = public as $$
declare c accreditation_checks; inv investors; s subscriptions; d documents; was text;
begin
  select * into c from accreditation_checks where identifier = p_identifier for update;
  if c.id is null then raise exception 'Unknown verification'; end if;
  if p_status not in ('in_progress', 'accredited', 'not_accredited', 'declined', 'expired') then
    raise exception 'Invalid status';
  end if;
  if p_request_id is not null and c.provider_request_id is not null and c.provider_request_id <> p_request_id then
    raise exception 'Verification request mismatch';
  end if;
  if p_status = 'accredited' and (p_expires is null or p_expires <= current_date) then
    raise exception 'An accredited result needs a future expiry date';
  end if;
  if p_certificate is not null then
    select * into d from documents where id = p_certificate;
    if d.id is null or d.investor_id is distinct from c.investor_id or d.category <> 'accreditation' then
      raise exception 'Certificate must be an accreditation document for this investor';
    end if;
  end if;

  was := c.status;
  update accreditation_checks set
    provider_request_id = coalesce(p_request_id, provider_request_id),
    status = p_status, provider_status = left(p_provider_status, 60),
    verified_expires_at = case when p_status = 'accredited' then p_expires else verified_expires_at end,
    completed_at = case when p_status in ('accredited', 'not_accredited') then coalesce(p_completed, completed_at, now()) else completed_at end,
    certificate_document_id = coalesce(p_certificate, certificate_document_id),
    last_synced_at = now()
  where id = c.id returning * into c;

  select * into inv from investors where id = c.investor_id;
  if p_status = 'accredited' then
    update investors set accreditation_status = 'verified',
           accreditation_verified_at = coalesce(c.completed_at::date, current_date),
           accreditation_expires_at = p_expires
     where id = c.investor_id;
    -- Complete step 4 of the subscription if the investor can still edit it.
    if c.subscription_id is not null then
      select * into s from subscriptions where id = c.subscription_id;
      if s.status in ('in_progress', 'changes_requested') then
        update subscriptions set accreditation_basis = 'verification_service',
               accreditation_document_id = coalesce(c.certificate_document_id, accreditation_document_id)
         where id = s.id;
      end if;
    end if;
  elsif p_status = 'not_accredited' and inv.accreditation_status <> 'verified' then
    update investors set accreditation_status = 'rejected' where id = c.investor_id;
  elsif p_status in ('declined', 'expired') and inv.accreditation_status = 'pending' then
    update investors set accreditation_status = 'not_started' where id = c.investor_id;
  end if;

  if was is distinct from p_status and p_status <> 'in_progress' then
    insert into investor_activities (organization_id, investor_id, kind, body)
    values (c.organization_id, c.investor_id, 'onboarding',
            case p_status
              when 'accredited' then 'VerifyInvestor verified accredited status (valid until ' || p_expires || ')'
              when 'not_accredited' then 'VerifyInvestor could not verify accredited status'
              when 'declined' then 'Investor declined the VerifyInvestor request'
              else 'VerifyInvestor request expired' end);
  end if;

  return jsonb_build_object('check_id', c.id, 'status', c.status, 'investor_id', c.investor_id,
                            'organization_id', c.organization_id, 'certificate', c.certificate_document_id);
end $$;
revoke execute on function vi_record_result(text, text, text, text, date, timestamptz, uuid) from public, anon, authenticated;
grant execute on function vi_record_result(text, text, text, text, date, timestamptz, uuid) to service_role;
