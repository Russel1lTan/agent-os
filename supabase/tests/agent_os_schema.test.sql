begin;

create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;

select plan(21);

select has_table('public', 'profiles', 'profiles table exists');
select has_table('public', 'agents', 'agents table exists');
select has_table('public', 'skills', 'skills table exists');
select has_table('public', 'agent_skills', 'agent_skills table exists');
select has_table('public', 'teams', 'teams table exists');
select has_table('public', 'team_members', 'team_members table exists');
select has_table('public', 'tasks', 'tasks table exists');
select has_table('public', 'runs', 'runs table exists');
select has_table('public', 'run_steps', 'run_steps table exists');
select has_table('public', 'run_events', 'run_events table exists');
select has_table('public', 'queue_items', 'queue_items table exists');
select has_table('public', 'memory_items', 'memory_items table exists');
select has_table('public', 'retrieval_logs', 'retrieval_logs table exists');
select has_table('public', 'usage_records', 'usage_records table exists');
select has_table('public', 'approvals', 'approvals table exists');

select col_type_is(
  'public',
  'runs',
  'config_snapshot',
  'jsonb',
  'runs freeze configuration in jsonb'
);

select col_not_null(
  'public',
  'agents',
  'owner_id',
  'agents always have an owner'
);

select has_index(
  'public',
  'queue_items',
  'queue_items_available_idx',
  'queue claims use a partial availability index'
);

select has_index(
  'public',
  'memory_items',
  'memory_items_owner_scope_idx',
  'memory retrieval is indexed by owner and scope'
);

select fk_ok(
  'public',
  'team_members',
  array['owner_id', 'agent_id'],
  'public',
  'agents',
  array['owner_id', 'id'],
  'team members reference agents owned by the same user'
);

insert into auth.users (id, email)
values ('10000000-0000-4000-8000-000000000020', 'constraint-owner@example.com');

insert into public.profiles (id, display_name)
values ('10000000-0000-4000-8000-000000000020', 'Constraint Owner');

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
  '20000000-0000-4000-8000-000000000020',
  '10000000-0000-4000-8000-000000000020',
  'Constraint Coordinator',
  'Exercises coordinator constraints',
  'Coordinate safely.',
  '{"provider":"openai","model":"gpt-5","temperature":0.2,"maxOutputTokens":2000}',
  '{"allowedScopes":["global","agent","team"],"budgetPercent":15}'
);

set constraints all deferred;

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
  '30000000-0000-4000-8000-000000000020',
  '10000000-0000-4000-8000-000000000020',
  'Constraint Team',
  'Exercises coordinator constraints',
  'Keep the coordinator eligible.',
  '20000000-0000-4000-8000-000000000020',
  15
);

insert into public.team_members (
  owner_id,
  team_id,
  agent_id,
  responsibility,
  position,
  can_receive_delegation
)
values (
  '10000000-0000-4000-8000-000000000020',
  '30000000-0000-4000-8000-000000000020',
  '20000000-0000-4000-8000-000000000020',
  'Coordinate',
  0,
  true
);

set constraints all immediate;

select throws_ok(
  $$
    update public.team_members
    set can_receive_delegation = false
    where team_id = '30000000-0000-4000-8000-000000000020'
  $$,
  '23514',
  'Coordinator must be an eligible team member',
  'a coordinator cannot become ineligible for delegation'
);

select * from finish();
rollback;
