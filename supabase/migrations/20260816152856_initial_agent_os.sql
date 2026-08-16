create schema if not exists private;
revoke all on schema private from public, anon, authenticated;

create table public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  display_name text not null check (length(btrim(display_name)) > 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.agents (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) on delete cascade,
  name text not null check (length(btrim(name)) > 0),
  avatar text,
  description text not null default '',
  system_prompt text not null check (length(btrim(system_prompt)) > 0),
  model_config jsonb not null,
  memory_policy jsonb not null,
  archived_at timestamptz,
  version integer not null default 1 check (version > 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint agents_owner_id_id_key unique (owner_id, id),
  constraint agents_openai_provider_check
    check (model_config ->> 'provider' = 'openai'),
  constraint agents_memory_budget_check
    check (
      (memory_policy ->> 'budgetPercent')::integer between 0 and 50
    )
);

create table public.skills (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) on delete cascade,
  name text not null check (length(btrim(name)) > 0),
  description text not null default '',
  instructions text not null check (length(btrim(instructions)) > 0),
  tags text[] not null default '{}',
  version integer not null default 1 check (version > 0),
  archived_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint skills_owner_id_id_key unique (owner_id, id)
);

create table public.agent_skills (
  owner_id uuid not null references auth.users(id) on delete cascade,
  agent_id uuid not null,
  skill_id uuid not null,
  position integer not null check (position >= 0),
  created_at timestamptz not null default now(),
  primary key (agent_id, skill_id),
  constraint agent_skills_agent_owner_fkey
    foreign key (owner_id, agent_id)
    references public.agents(owner_id, id),
  constraint agent_skills_skill_owner_fkey
    foreign key (owner_id, skill_id)
    references public.skills(owner_id, id),
  constraint agent_skills_agent_position_key unique (agent_id, position)
);

create table public.teams (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) on delete cascade,
  name text not null check (length(btrim(name)) > 0),
  description text not null default '',
  instructions text not null check (length(btrim(instructions)) > 0),
  coordinator_agent_id uuid not null,
  memory_budget_percent integer not null default 15
    check (memory_budget_percent between 0 and 50),
  archived_at timestamptz,
  version integer not null default 1 check (version > 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint teams_owner_id_id_key unique (owner_id, id),
  constraint teams_coordinator_owner_fkey
    foreign key (owner_id, coordinator_agent_id)
    references public.agents(owner_id, id)
);

create table public.team_members (
  owner_id uuid not null references auth.users(id) on delete cascade,
  team_id uuid not null,
  agent_id uuid not null,
  responsibility text not null check (length(btrim(responsibility)) > 0),
  position integer not null check (position >= 0),
  can_receive_delegation boolean not null default true,
  created_at timestamptz not null default now(),
  primary key (team_id, agent_id),
  constraint team_members_team_owner_fkey
    foreign key (owner_id, team_id)
    references public.teams(owner_id, id)
    on delete cascade,
  constraint team_members_agent_owner_fkey
    foreign key (owner_id, agent_id)
    references public.agents(owner_id, id),
  constraint team_members_team_position_key unique (team_id, position),
  constraint team_members_team_agent_owner_key unique (team_id, agent_id, owner_id)
);

alter table public.teams
  add constraint teams_coordinator_member_fkey
  foreign key (id, coordinator_agent_id, owner_id)
  references public.team_members(team_id, agent_id, owner_id)
  deferrable initially deferred;

create function private.ensure_team_coordinator_eligible()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  target_team_id uuid;
begin
  if tg_table_name = 'teams' then
    target_team_id := coalesce(
      (to_jsonb(new) ->> 'id')::uuid,
      (to_jsonb(old) ->> 'id')::uuid
    );
  else
    target_team_id := coalesce(
      (to_jsonb(new) ->> 'team_id')::uuid,
      (to_jsonb(old) ->> 'team_id')::uuid
    );
  end if;

  if exists (
    select 1 from public.teams where id = target_team_id
  ) and not exists (
    select 1
    from public.teams t
    join public.team_members tm
      on tm.team_id = t.id
      and tm.agent_id = t.coordinator_agent_id
      and tm.owner_id = t.owner_id
    where t.id = target_team_id
      and tm.can_receive_delegation
  ) then
    raise exception 'Coordinator must be an eligible team member'
      using errcode = '23514';
  end if;

  if tg_op = 'DELETE' then
    return old;
  end if;

  return new;
end;
$$;

create constraint trigger teams_coordinator_eligible
after insert or update of coordinator_agent_id, owner_id on public.teams
deferrable initially deferred
for each row execute function private.ensure_team_coordinator_eligible();

create constraint trigger team_members_coordinator_eligible
after insert or update or delete on public.team_members
deferrable initially deferred
for each row execute function private.ensure_team_coordinator_eligible();

create table public.tasks (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) on delete cascade,
  team_id uuid not null,
  goal text not null check (length(btrim(goal)) > 0),
  priority smallint not null default 0 check (priority between -10 and 10),
  status text not null default 'queued'
    check (status in ('queued', 'running', 'completed', 'failed', 'cancelled')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint tasks_owner_id_id_key unique (owner_id, id),
  constraint tasks_team_owner_fkey
    foreign key (owner_id, team_id)
    references public.teams(owner_id, id)
);

create table public.runs (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) on delete cascade,
  task_id uuid not null,
  status text not null default 'queued'
    check (
      status in (
        'queued', 'planning', 'ready', 'running', 'synthesizing',
        'pause_requested', 'paused', 'cancel_requested',
        'waiting_for_approval', 'completed', 'failed', 'cancelled'
      )
    ),
  config_snapshot jsonb not null,
  input_token_budget integer not null check (input_token_budget > 0),
  memory_budget_percent integer not null default 15
    check (memory_budget_percent between 0 and 50),
  version integer not null default 0 check (version >= 0),
  final_output text,
  started_at timestamptz,
  completed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint runs_owner_id_id_key unique (owner_id, id),
  constraint runs_task_owner_fkey
    foreign key (owner_id, task_id)
    references public.tasks(owner_id, id)
);

create table public.run_steps (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) on delete cascade,
  run_id uuid not null,
  assignee_agent_id uuid,
  position integer not null check (position >= 0),
  kind text not null check (kind in ('planning', 'delegation', 'execution', 'synthesis')),
  objective text not null check (length(btrim(objective)) > 0),
  completion_criteria text not null default '',
  dependencies uuid[] not null default '{}',
  status text not null default 'pending'
    check (
      status in (
        'pending', 'leased', 'running', 'retry_wait', 'completed',
        'failed', 'skipped', 'cancelled'
      )
    ),
  attempt_count integer not null default 0 check (attempt_count >= 0),
  output text,
  error jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint run_steps_run_owner_fkey
    foreign key (owner_id, run_id)
    references public.runs(owner_id, id)
    on delete cascade,
  constraint run_steps_assignee_owner_fkey
    foreign key (owner_id, assignee_agent_id)
    references public.agents(owner_id, id),
  constraint run_steps_run_position_key unique (run_id, position)
);

create table public.run_events (
  sequence bigint generated always as identity primary key,
  id uuid not null default gen_random_uuid() unique,
  owner_id uuid not null references auth.users(id) on delete cascade,
  run_id uuid not null,
  step_id uuid references public.run_steps(id) on delete set null,
  event_type text not null check (length(btrim(event_type)) > 0),
  payload jsonb not null default '{}',
  created_at timestamptz not null default now(),
  constraint run_events_run_owner_fkey
    foreign key (owner_id, run_id)
    references public.runs(owner_id, id)
    on delete cascade
);

create function private.prevent_run_event_mutation()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception 'run events are append-only' using errcode = '55000';
end;
$$;

create trigger run_events_append_only
before update or delete on public.run_events
for each row execute function private.prevent_run_event_mutation();

create table public.queue_items (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) on delete cascade,
  run_id uuid not null,
  step_id uuid references public.run_steps(id) on delete cascade,
  status text not null default 'queued'
    check (status in ('queued', 'leased', 'completed', 'dead')),
  available_at timestamptz not null default now(),
  lease_owner text,
  lease_expires_at timestamptz,
  attempt_count integer not null default 0 check (attempt_count >= 0),
  idempotency_key text not null unique,
  payload jsonb not null default '{}',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint queue_items_run_owner_fkey
    foreign key (owner_id, run_id)
    references public.runs(owner_id, id)
    on delete cascade
);

create table public.memory_items (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) on delete cascade,
  scope_type text not null check (scope_type in ('global', 'agent', 'team')),
  scope_id uuid,
  summary text not null check (length(btrim(summary)) > 0),
  tags text[] not null default '{}',
  source_run_id uuid not null,
  importance numeric(4, 3) not null default 0.5
    check (importance between 0 and 1),
  token_estimate integer not null check (token_estimate > 0),
  version integer not null default 1 check (version > 0),
  last_accessed_at timestamptz not null default now(),
  archived_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint memory_items_scope_shape_check
    check (
      (scope_type = 'global' and scope_id is null)
      or (scope_type in ('agent', 'team') and scope_id is not null)
    ),
  constraint memory_items_source_run_owner_fkey
    foreign key (owner_id, source_run_id)
    references public.runs(owner_id, id)
);

create table public.retrieval_logs (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) on delete cascade,
  run_id uuid not null,
  step_id uuid references public.run_steps(id) on delete set null,
  query_terms text[] not null default '{}',
  candidate_count integer not null check (candidate_count >= 0),
  selected_memory_ids uuid[] not null default '{}',
  rejection_reasons jsonb not null default '{}',
  memory_tokens integer not null check (memory_tokens >= 0),
  task_tokens integer not null check (task_tokens >= 0),
  duration_ms integer not null check (duration_ms >= 0),
  created_at timestamptz not null default now(),
  constraint retrieval_logs_run_owner_fkey
    foreign key (owner_id, run_id)
    references public.runs(owner_id, id)
    on delete cascade
);

create table public.usage_records (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) on delete cascade,
  run_id uuid not null,
  step_id uuid references public.run_steps(id) on delete set null,
  model text not null check (length(btrim(model)) > 0),
  request_class text not null
    check (request_class in ('planning', 'execution', 'synthesis', 'repair')),
  input_tokens integer not null check (input_tokens >= 0),
  cached_input_tokens integer not null default 0 check (cached_input_tokens >= 0),
  output_tokens integer not null check (output_tokens >= 0),
  estimated_cost numeric(14, 6),
  created_at timestamptz not null default now(),
  constraint usage_records_run_owner_fkey
    foreign key (owner_id, run_id)
    references public.runs(owner_id, id)
    on delete cascade
);

create table public.approvals (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) on delete cascade,
  run_id uuid not null,
  step_id uuid references public.run_steps(id) on delete set null,
  action text not null check (length(btrim(action)) > 0),
  risk_metadata jsonb not null default '{}',
  status text not null default 'pending'
    check (status in ('pending', 'approved', 'rejected', 'expired')),
  decision_note text,
  expires_at timestamptz,
  decided_at timestamptz,
  created_at timestamptz not null default now(),
  constraint approvals_run_owner_fkey
    foreign key (owner_id, run_id)
    references public.runs(owner_id, id)
    on delete cascade
);

create index agents_owner_id_idx on public.agents(owner_id);
create index agents_active_name_idx on public.agents(owner_id, name)
  where archived_at is null;
create index skills_owner_id_idx on public.skills(owner_id);
create index skills_active_name_idx on public.skills(owner_id, name)
  where archived_at is null;
create index agent_skills_owner_id_idx on public.agent_skills(owner_id);
create index agent_skills_skill_id_idx on public.agent_skills(skill_id);
create index teams_owner_id_idx on public.teams(owner_id);
create index teams_active_name_idx on public.teams(owner_id, name)
  where archived_at is null;
create index team_members_owner_id_idx on public.team_members(owner_id);
create index team_members_agent_id_idx on public.team_members(agent_id);
create index tasks_owner_id_idx on public.tasks(owner_id);
create index tasks_team_id_idx on public.tasks(team_id);
create index runs_owner_id_idx on public.runs(owner_id);
create index runs_task_id_idx on public.runs(task_id);
create index run_steps_owner_run_idx on public.run_steps(owner_id, run_id);
create index run_steps_assignee_agent_id_idx on public.run_steps(assignee_agent_id);
create index run_events_owner_run_sequence_idx
  on public.run_events(owner_id, run_id, sequence);
create index run_events_step_id_idx on public.run_events(step_id);
create index queue_items_owner_id_idx on public.queue_items(owner_id);
create index queue_items_run_id_idx on public.queue_items(run_id);
create index queue_items_step_id_idx on public.queue_items(step_id);
create index queue_items_available_idx
  on public.queue_items(available_at, created_at)
  where status = 'queued';
create index queue_items_expired_lease_idx
  on public.queue_items(lease_expires_at, created_at)
  where status = 'leased';
create index memory_items_owner_scope_idx
  on public.memory_items(owner_id, scope_type, scope_id, last_accessed_at desc)
  where archived_at is null;
create index memory_items_source_run_id_idx on public.memory_items(source_run_id);
create index retrieval_logs_owner_run_idx on public.retrieval_logs(owner_id, run_id);
create index retrieval_logs_step_id_idx on public.retrieval_logs(step_id);
create index usage_records_owner_run_idx on public.usage_records(owner_id, run_id);
create index usage_records_step_id_idx on public.usage_records(step_id);
create index approvals_owner_run_idx on public.approvals(owner_id, run_id);
create index approvals_step_id_idx on public.approvals(step_id);

create function private.claim_queue_item(
  p_worker_id text,
  p_lease_seconds integer
)
returns setof public.queue_items
language sql
security definer
set search_path = ''
as $$
  update public.queue_items q
  set
    status = 'leased',
    lease_owner = p_worker_id,
    lease_expires_at = now() + make_interval(secs => p_lease_seconds),
    attempt_count = q.attempt_count + 1,
    updated_at = now()
  where q.id = (
    select candidate.id
    from public.queue_items candidate
    where (
      (candidate.status = 'queued' and candidate.available_at <= now())
      or (
        candidate.status = 'leased'
        and candidate.lease_expires_at <= now()
      )
    )
    order by candidate.available_at, candidate.created_at
    limit 1
    for update skip locked
  )
  returning q.*;
$$;

create function private.transition_run(
  p_run_id uuid,
  p_expected_version integer,
  p_next_status text,
  p_event jsonb
)
returns public.runs
language plpgsql
security definer
set search_path = ''
as $$
declare
  current_run public.runs;
begin
  select *
  into current_run
  from public.runs
  where id = p_run_id
  for update;

  if not found or current_run.version <> p_expected_version then
    raise exception 'run version mismatch' using errcode = '40001';
  end if;

  update public.runs
  set
    status = p_next_status,
    version = version + 1,
    updated_at = now()
  where id = p_run_id
  returning * into current_run;

  insert into public.run_events (
    owner_id,
    run_id,
    event_type,
    payload
  )
  values (
    current_run.owner_id,
    current_run.id,
    coalesce(p_event ->> 'type', 'state_transition'),
    p_event
  );

  return current_run;
end;
$$;

revoke all on function private.claim_queue_item(text, integer)
  from public, anon, authenticated;
revoke all on function private.transition_run(uuid, integer, text, jsonb)
  from public, anon, authenticated;
grant execute on function private.claim_queue_item(text, integer) to service_role;
grant execute on function private.transition_run(uuid, integer, text, jsonb) to service_role;

alter table public.profiles enable row level security;

create policy profiles_select_own on public.profiles
for select to authenticated
using ((select auth.uid()) = id);

create policy profiles_update_own on public.profiles
for update to authenticated
using ((select auth.uid()) = id)
with check ((select auth.uid()) = id);

do $$
declare
  table_name text;
begin
  foreach table_name in array array[
    'agents', 'skills', 'agent_skills', 'teams', 'team_members',
    'tasks', 'runs', 'run_steps', 'run_events', 'queue_items',
    'memory_items', 'retrieval_logs', 'usage_records', 'approvals'
  ] loop
    execute format('alter table public.%I enable row level security', table_name);
    execute format(
      'create policy %I on public.%I for select to authenticated using ((select auth.uid()) = owner_id)',
      table_name || '_select_own',
      table_name
    );
  end loop;
end;
$$;

do $$
declare
  table_name text;
begin
  foreach table_name in array array[
    'agents', 'skills', 'agent_skills', 'teams', 'team_members', 'memory_items'
  ] loop
    execute format(
      'create policy %I on public.%I for insert to authenticated with check ((select auth.uid()) = owner_id)',
      table_name || '_insert_own',
      table_name
    );
    execute format(
      'create policy %I on public.%I for update to authenticated using ((select auth.uid()) = owner_id) with check ((select auth.uid()) = owner_id)',
      table_name || '_update_own',
      table_name
    );
  end loop;
end;
$$;

grant usage on schema public to authenticated;
grant select on all tables in schema public to authenticated;
grant insert, update on
  public.agents,
  public.skills,
  public.agent_skills,
  public.teams,
  public.team_members,
  public.memory_items
to authenticated;
grant update on public.profiles to authenticated;
grant usage, select on all sequences in schema public to authenticated;

revoke insert, update, delete on
  public.tasks,
  public.runs,
  public.run_steps,
  public.run_events,
  public.queue_items,
  public.retrieval_logs,
  public.usage_records,
  public.approvals
from anon, authenticated;
