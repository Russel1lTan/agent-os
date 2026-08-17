+-- SECURITY DEFINER is deliberately used here: SECURITY INVOKER would require
-- granting authenticated callers direct writes to durable run tables. Both RPCs
-- derive ownership from auth.uid(), expose only invariant-preserving mutations,
-- and run with an empty search path.
create function public.create_task_run(
  p_team_id uuid,
  p_goal text,
  p_input_token_budget integer,
  p_memory_budget_percent integer
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_owner_id uuid := (select auth.uid());
  v_team public.teams;
  v_task_id uuid := gen_random_uuid();
  v_run_id uuid := gen_random_uuid();
  v_snapshot jsonb;
begin
  if v_owner_id is null then raise exception 'authentication required'; end if;
  if length(btrim(coalesce(p_goal, ''))) = 0 then raise exception 'task goal is required'; end if;
  if p_input_token_budget is null or p_input_token_budget <= 0 then raise exception 'input token budget must be positive'; end if;
  if p_memory_budget_percent is null or p_memory_budget_percent not between 0 and 50 then raise exception 'memory budget must be between 0 and 50'; end if;

  select * into v_team from public.teams
  where id = p_team_id and owner_id = v_owner_id and archived_at is null for share;
  if not found then raise exception 'active team not found'; end if;
  if exists (select 1 from public.team_members tm join public.agents a on a.id = tm.agent_id and a.owner_id = tm.owner_id where tm.team_id = v_team.id and tm.owner_id = v_owner_id and a.archived_at is not null) then
    raise exception 'team contains an unavailable agent';
  end if;
  if exists (select 1 from public.team_members tm join public.agent_skills link on link.agent_id = tm.agent_id and link.owner_id = tm.owner_id join public.skills s on s.id = link.skill_id and s.owner_id = link.owner_id where tm.team_id = v_team.id and tm.owner_id = v_owner_id and s.archived_at is not null) then
    raise exception 'team contains an agent with an unavailable skill';
  end if;

  select jsonb_build_object(
    'schemaVersion', 1,
    'team', jsonb_build_object('id', v_team.id, 'ownerId', v_team.owner_id, 'name', v_team.name, 'description', v_team.description, 'instructions', v_team.instructions, 'coordinatorAgentId', v_team.coordinator_agent_id, 'memoryBudgetPercent', v_team.memory_budget_percent, 'archivedAt', v_team.archived_at, 'version', v_team.version,
      'members', coalesce((select jsonb_agg(jsonb_build_object('agentId', tm.agent_id, 'responsibility', tm.responsibility, 'position', tm.position, 'canReceiveDelegation', tm.can_receive_delegation) order by tm.position) from public.team_members tm where tm.team_id = v_team.id and tm.owner_id = v_owner_id), '[]'::jsonb)),
    'agents', coalesce((select jsonb_agg(jsonb_build_object('id', a.id, 'ownerId', a.owner_id, 'name', a.name, 'avatar', a.avatar, 'description', a.description, 'systemPrompt', a.system_prompt, 'model', a.model_config, 'memoryPolicy', a.memory_policy, 'archivedAt', a.archived_at, 'version', a.version,
      'skillLinks', coalesce((select jsonb_agg(jsonb_build_object('skillId', l.skill_id, 'position', l.position) order by l.position) from public.agent_skills l where l.agent_id = a.id and l.owner_id = a.owner_id), '[]'::jsonb)) order by a.id) from public.agents a join public.team_members tm on tm.agent_id = a.id and tm.owner_id = a.owner_id where tm.team_id = v_team.id and a.owner_id = v_owner_id), '[]'::jsonb),
    'skills', coalesce((select jsonb_agg(jsonb_build_object('id', x.id, 'ownerId', x.owner_id, 'name', x.name, 'description', x.description, 'instructions', x.instructions, 'tags', x.tags, 'archivedAt', x.archived_at, 'version', x.version) order by x.id) from (select distinct s.id, s.owner_id, s.name, s.description, s.instructions, s.tags, s.archived_at, s.version from public.skills s join public.agent_skills l on l.skill_id = s.id and l.owner_id = s.owner_id join public.team_members tm on tm.agent_id = l.agent_id and tm.owner_id = l.owner_id where tm.team_id = v_team.id and tm.owner_id = v_owner_id) x), '[]'::jsonb)
  ) into v_snapshot;

  insert into public.tasks (id, owner_id, team_id, goal) values (v_task_id, v_owner_id, v_team.id, btrim(p_goal));
  insert into public.runs (id, owner_id, task_id, config_snapshot, input_token_budget, memory_budget_percent) values (v_run_id, v_owner_id, v_task_id, v_snapshot, p_input_token_budget, p_memory_budget_percent);
  insert into public.run_events (owner_id, run_id, event_type, payload) values (v_owner_id, v_run_id, 'task_queued', jsonb_build_object('taskId', v_task_id));
  insert into public.queue_items (owner_id, run_id, idempotency_key, payload) values (v_owner_id, v_run_id, 'run:' || v_run_id::text || ':initial', jsonb_build_object('kind', 'run'));
  return v_run_id;
end;
$$;

create function public.control_run(p_run_id uuid, p_expected_version integer, p_action text)
returns public.runs
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_owner_id uuid := (select auth.uid());
  v_run public.runs;
  v_status text;
  v_event text;
begin
  if v_owner_id is null then raise exception 'authentication required'; end if;
  select * into v_run from public.runs where id = p_run_id and owner_id = v_owner_id for update;
  if not found then raise exception 'run not found'; end if;
  if v_run.version <> p_expected_version then raise exception 'run version mismatch' using errcode = '40001'; end if;
  if p_action = 'pause' and v_run.status in ('planning', 'ready', 'running') then v_status := 'pause_requested'; v_event := 'pause_requested';
  elsif p_action = 'cancel' and v_run.status in ('queued', 'planning', 'ready', 'running', 'paused') then v_status := 'cancel_requested'; v_event := 'cancel_requested';
  elsif p_action = 'resume' and v_run.status = 'paused' then v_status := 'queued'; v_event := 'run_resumed';
  else raise exception 'invalid run control'; end if;
  update public.runs set status = v_status, version = version + 1, updated_at = now() where id = v_run.id and version = p_expected_version returning * into v_run;
  if not found then raise exception 'run version mismatch' using errcode = '40001'; end if;
  insert into public.run_events (owner_id, run_id, event_type, payload) values (v_owner_id, v_run.id, v_event, jsonb_build_object('version', v_run.version));
  if p_action = 'resume' then insert into public.queue_items (owner_id, run_id, idempotency_key, payload) values (v_owner_id, v_run.id, 'run:' || v_run.id::text || ':resume:' || v_run.version::text, jsonb_build_object('kind', 'run')) on conflict (idempotency_key) do nothing; end if;
  return v_run;
end;
$$;

alter function public.create_task_run(uuid, text, integer, integer) owner to postgres;
alter function public.control_run(uuid, integer, text) owner to postgres;
revoke all on function public.create_task_run(uuid, text, integer, integer) from public, anon;
revoke all on function public.control_run(uuid, integer, text) from public, anon;
grant execute on function public.create_task_run(uuid, text, integer, integer) to authenticated;
grant execute on function public.control_run(uuid, integer, text) to authenticated;

do $$
begin
  if not exists (
    select 1
    from pg_publication_rel publication_relation
    join pg_publication publication on publication.oid = publication_relation.prpubid
    where publication.pubname = 'supabase_realtime'
      and publication_relation.prrelid = 'public.run_events'::regclass
  ) then
    alter publication supabase_realtime add table public.run_events;
  end if;
end;
$$;
