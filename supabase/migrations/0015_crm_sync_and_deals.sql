-- CRM OS ⇄ FundOS, part 2
--   • crm_sync(key): CRM OS reads back where each handed-off investor is (stage, accreditation,
--     committed, funded) plus fund totals, using the same intake API key. Read-only.
--   • deals: acquisitions underwritten in the VCG Multifamily Underwriter, relayed by CRM OS
--     once they reach LOI / under contract / closed. intake_deal(key, …) creates or updates them.

create type deal_status as enum ('screening', 'underwriting', 'loi', 'under_contract', 'closed', 'passed');

create table deals (
  id               uuid primary key default gen_random_uuid(),
  organization_id  uuid not null references organizations(id) on delete cascade,
  fund_id          uuid,
  external_source  text not null default 'crm_os',
  external_id      text not null,
  name             text not null,
  market           text,
  status           deal_status not null default 'loi',
  units            integer check (units is null or units >= 0),
  purchase_price   numeric(18,2) check (purchase_price is null or purchase_price >= 0),
  equity_required  numeric(18,2) check (equity_required is null or equity_required >= 0),
  metrics          jsonb not null default '{}'::jsonb,   -- lp_irr, moic, cap_rate, dscr, yield_on_cost …
  source_url       text,
  notes            text,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  unique (organization_id, id),
  unique (organization_id, external_source, external_id),
  foreign key (organization_id, fund_id) references funds(organization_id, id) on delete set null (fund_id)
);
create index deals_org_status on deals (organization_id, status);
alter table deals enable row level security;
create policy deals_read   on deals for select using (is_staff(organization_id));
create policy deals_update on deals for update using (can_write(organization_id)) with check (can_write(organization_id));
-- Inserts come only through intake_deal(); deletes only by owner/admin.
create policy deals_delete on deals for delete using (member_role_in(organization_id) in ('owner','admin'));
create trigger deals_touch before update on deals for each row execute function touch_updated_at();
create trigger audit_deals after insert or update or delete on deals for each row execute function write_audit();

create or replace function intake_deal(
  p_key text,
  p_source text,
  p_external_id text,
  p_name text,
  p_market text default null,
  p_status text default null,
  p_units integer default null,
  p_purchase_price numeric default null,
  p_equity_required numeric default null,
  p_metrics jsonb default null,
  p_source_url text default null
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  key_row intake_keys;
  d deals;
  st deal_status;
  created boolean := false;
  fund uuid;
begin
  select * into key_row from intake_keys where key_hash = hash_key(coalesce(p_key, '')) and revoked_at is null;
  if key_row.id is null then raise exception 'invalid_key' using errcode = '28000'; end if;

  if coalesce(length(trim(p_name)), 0) = 0 or length(p_name) > 200 then raise exception 'name is required (max 200 chars)'; end if;
  if coalesce(length(trim(p_external_id)), 0) = 0 or length(p_external_id) > 100 then raise exception 'external_id is required'; end if;
  if length(coalesce(p_source, '')) > 50 or length(coalesce(p_market, '')) > 200 or length(coalesce(p_source_url, '')) > 500 then raise exception 'field too long'; end if;
  if p_purchase_price is not null and (p_purchase_price < 0 or p_purchase_price > 1e12) then raise exception 'invalid purchase_price'; end if;
  if p_equity_required is not null and (p_equity_required < 0 or p_equity_required > 1e12) then raise exception 'invalid equity_required'; end if;
  if p_units is not null and (p_units < 0 or p_units > 100000) then raise exception 'invalid units'; end if;
  if p_metrics is not null and (jsonb_typeof(p_metrics) <> 'object' or length(p_metrics::text) > 8000) then raise exception 'invalid metrics'; end if;
  if p_source_url is not null and p_source_url !~ '^https://' then raise exception 'source_url must be https'; end if;
  begin
    st := coalesce(p_status, 'loi')::deal_status;
  exception when invalid_text_representation then raise exception 'invalid status';
  end;

  select id into fund from funds where organization_id = key_row.organization_id and status in ('raising', 'operating')
   order by created_at limit 1;

  select * into d from deals
   where organization_id = key_row.organization_id and external_source = coalesce(p_source, 'crm_os') and external_id = p_external_id;
  if d.id is null then
    insert into deals (organization_id, fund_id, external_source, external_id, name, market, status, units,
                       purchase_price, equity_required, metrics, source_url)
    values (key_row.organization_id, fund, coalesce(p_source, 'crm_os'), p_external_id, trim(p_name), p_market, st, p_units,
            p_purchase_price, p_equity_required, coalesce(p_metrics, '{}'::jsonb), p_source_url)
    returning * into d;
    created := true;
  else
    update deals set name = trim(p_name), market = coalesce(p_market, market), status = st,
      units = coalesce(p_units, units), purchase_price = coalesce(p_purchase_price, purchase_price),
      equity_required = coalesce(p_equity_required, equity_required),
      metrics = coalesce(p_metrics, metrics), source_url = coalesce(p_source_url, source_url)
    where id = d.id returning * into d;
  end if;

  update intake_keys set last_used_at = now() where id = key_row.id;
  return jsonb_build_object('deal_id', d.id, 'created', created, 'status', d.status);
end $$;
revoke execute on function intake_deal(text, text, text, text, text, text, integer, numeric, numeric, jsonb, text) from public;
grant execute on function intake_deal(text, text, text, text, text, text, integer, numeric, numeric, jsonb, text) to anon, authenticated;

-- Read-only status for CRM OS. Returns only investors CRM OS handed off (matched by external
-- id), aggregate totals, and the primary fund's target. No documents, no capital line items.
create or replace function crm_sync(p_key text, p_source text default 'crm_os') returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  key_row intake_keys;
  org uuid;
  f funds;
  result jsonb;
begin
  select * into key_row from intake_keys where key_hash = hash_key(coalesce(p_key, '')) and revoked_at is null;
  if key_row.id is null then raise exception 'invalid_key' using errcode = '28000'; end if;
  org := key_row.organization_id;
  select * into f from funds where organization_id = org and status in ('raising', 'operating') order by created_at limit 1;

  with acct as (
    select investor_id, sum(committed) committed, sum(contributed) contributed, sum(distributed) distributed
    from capital_accounts where organization_id = org group by investor_id
  ), pend as (
    select investor_id, sum(amount) pending from commitments where organization_id = org and status = 'pending' group by investor_id
  )
  select jsonb_build_object(
    'synced_at', now(),
    'fund', case when f.id is null then null else jsonb_build_object(
       'name', f.name, 'status', f.status, 'target_size', f.target_size, 'min_commitment', f.min_commitment) end,
    'totals', (select jsonb_build_object(
       'investors', count(*),
       'committed', coalesce(sum(a.committed), 0),
       'contributed', coalesce(sum(a.contributed), 0),
       'distributed', coalesce(sum(a.distributed), 0),
       'pending_commitments', coalesce(sum(p.pending), 0),
       'pipeline_target', coalesce(sum(i.target_amount) filter (where i.stage not in ('funded', 'declined')), 0),
       'accredited', count(*) filter (where i.accreditation_status = 'verified'))
       from investors i left join acct a on a.investor_id = i.id left join pend p on p.investor_id = i.id
       where i.organization_id = org),
    'by_stage', coalesce((select jsonb_object_agg(stage, n) from (
       select stage::text, count(*) n from investors where organization_id = org group by stage) s), '{}'::jsonb),
    'investors', coalesce((select jsonb_agg(jsonb_build_object(
       'external_id', i.external_id,
       'investor_id', i.id,
       'stage', i.stage,
       'accreditation', i.accreditation_status,
       'accreditation_expires', i.accreditation_expires_at,
       'target_amount', i.target_amount,
       'committed', coalesce(a.committed, 0),
       'pending_commitment', coalesce(p.pending, 0),
       'contributed', coalesce(a.contributed, 0),
       'updated_at', i.updated_at))
       from investors i left join acct a on a.investor_id = i.id left join pend p on p.investor_id = i.id
       where i.organization_id = org and i.external_source = coalesce(p_source, 'crm_os') and i.external_id is not null), '[]'::jsonb),
    'deals', coalesce((select jsonb_agg(jsonb_build_object('external_id', external_id, 'status', status, 'deal_id', id))
       from deals where organization_id = org and external_source = coalesce(p_source, 'crm_os')), '[]'::jsonb)
  ) into result;

  update intake_keys set last_used_at = now() where id = key_row.id;
  return result;
end $$;
revoke execute on function crm_sync(text, text) from public;
grant execute on function crm_sync(text, text) to anon, authenticated;
