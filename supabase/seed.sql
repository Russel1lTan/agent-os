begin;
set constraints all deferred;

insert into auth.users (id, email, raw_user_meta_data)
values (
  '10000000-0000-4000-8000-000000000100',
  'local-agent-os@example.com',
  '{"display_name":"Local Agent OS User"}'
)
on conflict (id) do nothing;

insert into public.profiles (id, display_name)
values (
  '10000000-0000-4000-8000-000000000100',
  'Local Agent OS User'
)
on conflict (id) do nothing;

insert into public.agents (
  id,
  owner_id,
  name,
  description,
  system_prompt,
  model_config,
  memory_policy
)
values (
  '20000000-0000-4000-8000-000000000100',
  '10000000-0000-4000-8000-000000000100',
  'Coordinator',
  'Plans and synthesizes team tasks.',
  'Create a bounded sequential plan and synthesize the completed work.',
  '{"provider":"openai","model":"gpt-5","temperature":0.2,"maxOutputTokens":2000}',
  '{"allowedScopes":["global","agent","team"],"budgetPercent":15}'
)
on conflict (id) do nothing;

insert into public.skills (
  id,
  owner_id,
  name,
  description,
  instructions,
  tags
)
values (
  '40000000-0000-4000-8000-000000000100',
  '10000000-0000-4000-8000-000000000100',
  'Structured Planning',
  'Creates small ordered plans with explicit completion criteria.',
  'Produce one to eight acyclic steps and assign each step to an eligible member.',
  array['planning', 'coordination']
)
on conflict (id) do nothing;

insert into public.agent_skills (owner_id, agent_id, skill_id, position)
values (
  '10000000-0000-4000-8000-000000000100',
  '20000000-0000-4000-8000-000000000100',
  '40000000-0000-4000-8000-000000000100',
  0
)
on conflict (agent_id, skill_id) do nothing;

insert into public.teams (
  id,
  owner_id,
  name,
  description,
  instructions,
  coordinator_agent_id,
  memory_budget_percent
)
values (
  '30000000-0000-4000-8000-000000000100',
  '10000000-0000-4000-8000-000000000100',
  'Starter Team',
  'A minimal local team for development.',
  'Work sequentially and keep memory context within its token budget.',
  '20000000-0000-4000-8000-000000000100',
  15
)
on conflict (id) do nothing;

insert into public.team_members (
  owner_id,
  team_id,
  agent_id,
  responsibility,
  position,
  can_receive_delegation
)
values (
  '10000000-0000-4000-8000-000000000100',
  '30000000-0000-4000-8000-000000000100',
  '20000000-0000-4000-8000-000000000100',
  'Plan and synthesize',
  0,
  true
)
on conflict (team_id, agent_id) do nothing;

set constraints all immediate;
commit;
