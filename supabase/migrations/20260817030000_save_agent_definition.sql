create or replace function public.save_agent_definition(
  p_agent jsonb,
  p_skills jsonb,
  p_expected_version integer
)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_owner_id uuid := (select auth.uid());
  v_agent_id uuid := (p_agent ->> 'id')::uuid;
  v_requested_owner_id uuid := (p_agent ->> 'ownerId')::uuid;
begin
  if v_owner_id is null or v_requested_owner_id is distinct from v_owner_id then
    raise exception 'agent owner does not match authenticated user';
  end if;

  if jsonb_typeof(p_skills) is distinct from 'array' then
    raise exception 'agent skills must be an array';
  end if;

  perform skill.id
  from public.skills skill
  where skill.owner_id = v_owner_id
    and skill.id in (
      select (link ->> 'skillId')::uuid
      from jsonb_array_elements(p_skills) as link
    )
  order by skill.id
  for share;

  if (p_agent ->> 'archivedAt') is null and exists (
    select 1
    from jsonb_array_elements(p_skills) as link
    where not exists (
      select 1
      from public.skills
      where id = (link ->> 'skillId')::uuid
        and owner_id = v_owner_id
        and archived_at is null
    )
  ) then
    raise exception 'agent contains an unavailable skill';
  end if;

  if p_expected_version is null then
    insert into public.agents (
      id, owner_id, name, avatar, description, system_prompt,
      model_config, memory_policy, archived_at
    )
    values (
      v_agent_id, v_owner_id, btrim(p_agent ->> 'name'),
      nullif(btrim(coalesce(p_agent ->> 'avatar', '')), ''),
      btrim(coalesce(p_agent ->> 'description', '')),
      btrim(p_agent ->> 'systemPrompt'), p_agent -> 'model',
      p_agent -> 'memoryPolicy', (p_agent ->> 'archivedAt')::timestamptz
    );
  else
    update public.agents
    set
      name = btrim(p_agent ->> 'name'),
      avatar = nullif(btrim(coalesce(p_agent ->> 'avatar', '')), ''),
      description = btrim(coalesce(p_agent ->> 'description', '')),
      system_prompt = btrim(p_agent ->> 'systemPrompt'),
      model_config = p_agent -> 'model',
      memory_policy = p_agent -> 'memoryPolicy',
      archived_at = (p_agent ->> 'archivedAt')::timestamptz,
      version = version + 1,
      updated_at = now()
    where id = v_agent_id
      and owner_id = v_owner_id
      and version = p_expected_version;

    if not found then
      raise exception 'agent version mismatch' using errcode = '40001';
    end if;
  end if;

  delete from public.agent_skills
  where owner_id = v_owner_id and agent_id = v_agent_id;

  insert into public.agent_skills (owner_id, agent_id, skill_id, position)
  select
    v_owner_id,
    v_agent_id,
    (link ->> 'skillId')::uuid,
    (link ->> 'position')::integer
  from jsonb_array_elements(p_skills) as link;
end;
$$;

create policy agent_skills_delete_own on public.agent_skills
for delete to authenticated using ((select auth.uid()) = owner_id);
create policy team_members_delete_own on public.team_members
for delete to authenticated using ((select auth.uid()) = owner_id);
grant delete on public.agent_skills, public.team_members to authenticated;
revoke all on function public.save_agent_definition(jsonb, jsonb, integer) from public, anon;
grant execute on function public.save_agent_definition(jsonb, jsonb, integer) to authenticated;

create or replace function public.save_team_definition(
  p_team jsonb,
  p_members jsonb,
  p_expected_version integer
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

  perform agent.id
  from public.agents agent
  where agent.owner_id = v_owner_id
    and agent.id in (
      select (member ->> 'agentId')::uuid
      from jsonb_array_elements(p_members) as member
    )
  order by agent.id
  for share;

  if (p_team ->> 'archivedAt') is null and exists (
    select 1
    from jsonb_array_elements(p_members) as member
    where not exists (
      select 1
      from public.agents
      where id = (member ->> 'agentId')::uuid
        and owner_id = v_owner_id
        and archived_at is null
    )
  ) then
    raise exception 'team contains an unavailable agent';
  end if;

  if p_expected_version is null then
    insert into public.teams (
      id, owner_id, name, description, instructions,
      coordinator_agent_id, memory_budget_percent, archived_at
    )
    values (
      v_team_id, v_owner_id, btrim(p_team ->> 'name'),
      btrim(coalesce(p_team ->> 'description', '')),
      btrim(p_team ->> 'instructions'),
      (p_team ->> 'coordinatorAgentId')::uuid,
      (p_team ->> 'memoryBudgetPercent')::integer,
      (p_team ->> 'archivedAt')::timestamptz
    );
  else
    update public.teams
    set
      name = btrim(p_team ->> 'name'),
      description = btrim(coalesce(p_team ->> 'description', '')),
      instructions = btrim(p_team ->> 'instructions'),
      coordinator_agent_id = (p_team ->> 'coordinatorAgentId')::uuid,
      memory_budget_percent = (p_team ->> 'memoryBudgetPercent')::integer,
      archived_at = (p_team ->> 'archivedAt')::timestamptz,
      version = version + 1,
      updated_at = now()
    where id = v_team_id
      and owner_id = v_owner_id
      and version = p_expected_version;

    if not found then
      raise exception 'team version mismatch' using errcode = '40001';
    end if;
  end if;

  delete from public.team_members
  where owner_id = v_owner_id and team_id = v_team_id;

  insert into public.team_members (
    owner_id, team_id, agent_id, responsibility, position, can_receive_delegation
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

revoke all on function public.save_team_definition(jsonb, jsonb, integer) from public, anon;
grant execute on function public.save_team_definition(jsonb, jsonb, integer) to authenticated;
drop function public.save_team_definition(jsonb, jsonb);

create function public.prevent_active_definition_dependency_archive()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if old.archived_at is null and new.archived_at is not null then
    if tg_table_name = 'agents' and exists (
      select 1
      from public.team_members member
      join public.teams team on team.id = member.team_id and team.owner_id = member.owner_id
      where member.agent_id = new.id
        and member.owner_id = new.owner_id
        and team.archived_at is null
    ) then
      raise exception 'cannot archive agent used by an active team';
    end if;

    if tg_table_name = 'skills' and exists (
      select 1
      from public.agent_skills link
      join public.agents agent on agent.id = link.agent_id and agent.owner_id = link.owner_id
      where link.skill_id = new.id
        and link.owner_id = new.owner_id
        and agent.archived_at is null
    ) then
      raise exception 'cannot archive skill used by an active agent';
    end if;
  end if;
  return new;
end;
$$;

create trigger agents_protect_active_dependencies
before update of archived_at on public.agents
for each row execute function public.prevent_active_definition_dependency_archive();
create trigger skills_protect_active_dependencies
before update of archived_at on public.skills
for each row execute function public.prevent_active_definition_dependency_archive();

revoke all on function public.prevent_active_definition_dependency_archive() from public, anon, authenticated;
