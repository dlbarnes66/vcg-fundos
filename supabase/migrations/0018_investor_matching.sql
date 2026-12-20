-- AI investor matching (internal only).
-- Ranks the pipeline (or the future-raise list) against one fund so the team knows who to
-- call next. Scores are shown to staff only: never to investors, counsel or the accountant.
-- The AI sees investment-related facts only (no names, emails, phones, age, race, gender…).

-- Matching profile: what the investor has told you about how they invest.
alter table investors
  add column if not exists check_size_min     numeric(18,2) check (check_size_min is null or check_size_min >= 0),
  add column if not exists check_size_max     numeric(18,2) check (check_size_max is null or check_size_max >= 0),
  add column if not exists interests          text[] not null default '{}',
  add column if not exists preferred_markets  text,
  add column if not exists hold_tolerance     text check (hold_tolerance in ('under_3', '3_5', '5_7', '7_10', 'over_10')),
  add column if not exists re_experience      text check (re_experience in ('none', 'some', 'experienced'));
alter table investors drop constraint if exists investors_check_size_order;
alter table investors add constraint investors_check_size_order
  check (check_size_min is null or check_size_max is null or check_size_min <= check_size_max);

-- One run = one ranking of a set of investors against one fund.
create table if not exists investor_match_runs (
  id               uuid primary key default gen_random_uuid(),
  organization_id  uuid not null references organizations(id) on delete cascade,
  fund_id          uuid not null,
  mode             text not null check (mode in ('current', 'future')),
  model            text,
  investor_count   integer not null default 0,
  created_by       uuid references auth.users(id),
  created_at       timestamptz not null default now(),
  unique (organization_id, id),
  foreign key (organization_id, fund_id) references funds(organization_id, id) on delete cascade
);
create index if not exists match_runs_latest on investor_match_runs (organization_id, fund_id, mode, created_at desc);

create table if not exists investor_matches (
  id               uuid primary key default gen_random_uuid(),
  organization_id  uuid not null,
  run_id           uuid not null,
  investor_id      uuid not null,
  score            integer not null check (score between 0 and 100),
  likely_low       numeric(18,2) check (likely_low is null or likely_low >= 0),
  likely_high      numeric(18,2) check (likely_high is null or likely_high >= 0),
  reasons          text not null default '',
  next_step        text not null default '',
  cautions         text not null default '',
  unique (run_id, investor_id),
  foreign key (organization_id, run_id) references investor_match_runs(organization_id, id) on delete cascade,
  foreign key (organization_id, investor_id) references investors(organization_id, id) on delete cascade
);

alter table investor_match_runs enable row level security;
alter table investor_matches    enable row level security;
-- Team (owner, admin, investor relations, viewer) can read; those who can edit investors can run.
create policy match_runs_read   on investor_match_runs for select using (is_staff(organization_id));
create policy match_runs_insert on investor_match_runs for insert
  with check (can_write(organization_id) and created_by = auth.uid());
create policy match_runs_delete on investor_match_runs for delete using (can_write(organization_id));
create policy matches_read      on investor_matches for select using (is_staff(organization_id));
create policy matches_insert    on investor_matches for insert with check (
  can_write(organization_id)
  and exists (select 1 from investor_match_runs r where r.id = run_id and r.organization_id = investor_matches.organization_id and r.created_by = auth.uid())
);
create trigger audit_match_runs after insert or delete on investor_match_runs for each row execute function write_audit();

-- Data-room engagement for matching: how many times each portal user opened documents in the
-- last 180 days, and when last. Counts only (not which files); team members who can run matching.
create or replace function match_doc_opens(p_org uuid)
returns table (user_id uuid, opens integer, last_open timestamptz)
language sql stable security definer set search_path = public as $$
  select l.user_id, count(*)::int, max(l.accessed_at)
    from document_access_log l
   where l.organization_id = p_org and can_write(p_org) and l.accessed_at > now() - interval '180 days'
   group by l.user_id
$$;
revoke execute on function match_doc_opens(uuid) from public, anon;
grant execute on function match_doc_opens(uuid) to authenticated;
