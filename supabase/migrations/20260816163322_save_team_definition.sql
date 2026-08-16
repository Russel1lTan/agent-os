create or replace function public.save_team_definition(
  p_team jsonb,
  p_members jsonb
)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_owner_id uuid := (select auth.uid());
  v_team_id uuid := (p_team ->> 'id')::uuid;
  v_requested_owner_id uuid := (p_team ->> 'ownerId')::uuid;
begin
  if v_owner_id is null or v_requested_owner_id is distinct from v_owner_id then
    raise exception 'team owner does not match authenticated user';
  end if;

  if jsonb_typeof(p_members) is distinct from 'array' or jsonb_array_length(p_members) < 1 then
    raise exception 'team must contain at least one member';
  end if;

  insert into public.teams as existing_team (
    id,
    owner_id,
    name,
    description,
    instructions,
    coordinator_agent_id,
    memory_budget_percent,
    archived_at
  )
  values (
    v_team_id,
    v_owner_id,
    btrim(p_team ->> 'name'),
    btrim(coalesce(p_team ->> 'description', '')),
    btrim(p_team ->> 'instructions'),
    (p_team ->> 'coordinatorAgentId')::uuid,
    (p_team ->> 'memoryBudgetPercent')::integer,
    (p_team ->> 'archivedAt')::timestamptz
  )
  on conflict (id) do update
  set
    name = excluded.name,
    description = excluded.description,
    instructions = excluded.instructions,
    coordinator_agent_id = excluded.coordinator_agent_id,
    memory_budget_percent = excluded.memory_budget_percent,
    archived_at = excluded.archived_at,
    version = existing_team.version + 1,
    updated_at = now()
  where existing_team.owner_id = v_owner_id;

  if not found then
    raise exception 'team not found for authenticated user';
  end if;

  delete from public.team_members
  where owner_id = v_owner_id and team_id = v_team_id;

  insert into public.team_members (
    owner_id,
    team_id,
    agent_id,
    responsibility,
    position,
    can_receive_delegation
  )
  select
    v_owner_id,
    v_team_id,
    (member ->> 'agentId')::uuid,
    btrim(member ->> 'responsibility'),
    (member ->> 'position')::integer,
    (member ->> 'canReceiveDelegation')::boolean
  from jsonb_array_elements(p_members) as member;
end;
$$;

revoke all on function public.save_team_definition(jsonb, jsonb) from public, anon;
grant execute on function public.save_team_definition(jsonb, jsonb) to authenticated;
