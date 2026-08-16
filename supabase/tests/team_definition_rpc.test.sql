begin;
set local search_path = public, extensions;
select plan(19);

select has_function(
  'public',
  'save_team_definition',
  array['jsonb', 'jsonb', 'integer'],
  'team definitions have a transactional save function'
);

select function_privs_are(
  'public',
  'save_team_definition',
  array['jsonb', 'jsonb', 'integer'],
  'anon',
  array[]::text[],
  'anonymous callers cannot save team definitions'
);

select function_privs_are(
  'public',
  'save_team_definition',
  array['jsonb', 'jsonb', 'integer'],
  'authenticated',
  array['EXECUTE'],
  'authenticated callers use the version-checked team save function'
);

select hasnt_function(
  'public',
  'save_team_definition',
  array['jsonb', 'jsonb'],
  'the obsolete non-versioned team save function is removed'
);

select has_function(
  'public',
  'save_agent_definition',
  array['jsonb', 'jsonb', 'integer'],
  'agent definitions have a transactional version-checked save function'
);

select function_privs_are(
  'public',
  'save_agent_definition',
  array['jsonb', 'jsonb', 'integer'],
  'anon',
  array[]::text[],
  'anonymous callers cannot save agent definitions'
);

insert into auth.users (id, email)
values ('50000000-0000-4000-8000-000000000001', 'definition-owner@example.com');
insert into public.profiles (id, display_name)
values ('50000000-0000-4000-8000-000000000001', 'Definition Owner');
insert into public.skills (id, owner_id, name, instructions)
values (
  '50000000-0000-4000-8000-000000000002',
  '50000000-0000-4000-8000-000000000001',
  'Active Skill',
  'Use primary sources.'
);

set local role authenticated;
select set_config('request.jwt.claim.sub', '50000000-0000-4000-8000-000000000001', true);

select lives_ok(
  $$select public.save_agent_definition(
    '{"id":"50000000-0000-4000-8000-000000000003","ownerId":"50000000-0000-4000-8000-000000000001","name":"Researcher","avatar":null,"description":"","systemPrompt":"Research carefully.","model":{"provider":"openai","model":"gpt-5","temperature":0.2,"maxOutputTokens":2000},"memoryPolicy":{"allowedScopes":["agent"],"budgetPercent":15},"archivedAt":null}'::jsonb,
    '[{"skillId":"50000000-0000-4000-8000-000000000002","position":0}]'::jsonb,
    null
  )$$,
  'an authenticated owner can atomically create an agent and its skill links'
);

select results_eq(
  $$select version from public.agents where id = '50000000-0000-4000-8000-000000000003'$$,
  array[1],
  'new agent definitions start at version one'
);

select throws_ok(
  $$select public.save_agent_definition(
    '{"id":"50000000-0000-4000-8000-000000000003","ownerId":"50000000-0000-4000-8000-000000000001","name":"Broken update","avatar":null,"description":"","systemPrompt":"Research carefully.","model":{"provider":"openai","model":"gpt-5","temperature":0.2,"maxOutputTokens":2000},"memoryPolicy":{"allowedScopes":["agent"],"budgetPercent":15},"archivedAt":null}'::jsonb,
    '[{"skillId":"50000000-0000-4000-8000-000000000099","position":0}]'::jsonb,
    1
  )$$,
  'P0001',
  'agent contains an unavailable skill',
  'an unavailable skill rejects the whole transaction'
);

select results_eq(
  $$select name || ':' || version::text || ':' || (select count(*)::text from public.agent_skills where agent_id = agents.id) from public.agents where id = '50000000-0000-4000-8000-000000000003'$$,
  array['Researcher:1:1'],
  'a rejected link replacement leaves the agent and prior links unchanged'
);

select throws_ok(
  $$select public.save_agent_definition(
    '{"id":"50000000-0000-4000-8000-000000000003","ownerId":"50000000-0000-4000-8000-000000000001","name":"Stale update","avatar":null,"description":"","systemPrompt":"Research carefully.","model":{"provider":"openai","model":"gpt-5","temperature":0.2,"maxOutputTokens":2000},"memoryPolicy":{"allowedScopes":["agent"],"budgetPercent":15},"archivedAt":null}'::jsonb,
    '[]'::jsonb,
    0
  )$$,
  '40001',
  'agent version mismatch',
  'stale agent edits are rejected'
);

select lives_ok(
  $$select public.save_agent_definition(
    '{"id":"50000000-0000-4000-8000-000000000003","ownerId":"50000000-0000-4000-8000-000000000001","name":"Updated Researcher","avatar":null,"description":"","systemPrompt":"Research carefully.","model":{"provider":"openai","model":"gpt-5","temperature":0.2,"maxOutputTokens":2000},"memoryPolicy":{"allowedScopes":["agent"],"budgetPercent":15},"archivedAt":null}'::jsonb,
    '[]'::jsonb,
    1
  )$$,
  'a current agent edit replaces its ordered skill links'
);

select results_eq(
  $$select name || ':' || version::text || ':' || (select count(*)::text from public.agent_skills where agent_id = agents.id) from public.agents where id = '50000000-0000-4000-8000-000000000003'$$,
  array['Updated Researcher:2:0'],
  'a current edit increments the version and replaces prior links'
);

select lives_ok(
  $$select public.save_agent_definition(
    '{"id":"50000000-0000-4000-8000-000000000003","ownerId":"50000000-0000-4000-8000-000000000001","name":"Updated Researcher","avatar":null,"description":"","systemPrompt":"Research carefully.","model":{"provider":"openai","model":"gpt-5","temperature":0.2,"maxOutputTokens":2000},"memoryPolicy":{"allowedScopes":["agent"],"budgetPercent":15},"archivedAt":null}'::jsonb,
    '[{"skillId":"50000000-0000-4000-8000-000000000002","position":0}]'::jsonb,
    2
  )$$,
  'a current agent edit can restore an active skill link'
);

select lives_ok(
  $$select public.save_team_definition(
    '{"id":"50000000-0000-4000-8000-000000000004","ownerId":"50000000-0000-4000-8000-000000000001","name":"Research Team","description":"","instructions":"Research together.","coordinatorAgentId":"50000000-0000-4000-8000-000000000003","memoryBudgetPercent":15,"archivedAt":null}'::jsonb,
    '[{"agentId":"50000000-0000-4000-8000-000000000003","responsibility":"Coordinate","position":0,"canReceiveDelegation":true}]'::jsonb,
    null
  )$$,
  'an authenticated owner can atomically create a team and ordered members'
);

select results_eq(
  $$select position from public.team_members where team_id = '50000000-0000-4000-8000-000000000004' order by position$$,
  array[0],
  'team member ordering survives transactional save'
);

select throws_ok(
  $$select public.save_team_definition(
    '{"id":"50000000-0000-4000-8000-000000000004","ownerId":"50000000-0000-4000-8000-000000000001","name":"Stale Team","description":"","instructions":"Research together.","coordinatorAgentId":"50000000-0000-4000-8000-000000000003","memoryBudgetPercent":15,"archivedAt":null}'::jsonb,
    '[{"agentId":"50000000-0000-4000-8000-000000000003","responsibility":"Coordinate","position":0,"canReceiveDelegation":true}]'::jsonb,
    0
  )$$,
  '40001',
  'team version mismatch',
  'stale team edits are rejected'
);

select throws_ok(
  $$select public.save_agent_definition(
    '{"id":"50000000-0000-4000-8000-000000000003","ownerId":"50000000-0000-4000-8000-000000000001","name":"Updated Researcher","avatar":null,"description":"","systemPrompt":"Research carefully.","model":{"provider":"openai","model":"gpt-5","temperature":0.2,"maxOutputTokens":2000},"memoryPolicy":{"allowedScopes":["agent"],"budgetPercent":15},"archivedAt":"2026-08-17T00:00:00.000Z"}'::jsonb,
    '[{"skillId":"50000000-0000-4000-8000-000000000002","position":0}]'::jsonb,
    3
  )$$,
  'P0001',
  'cannot archive agent used by an active team',
  'an agent used by an active team cannot be archived'
);

select throws_ok(
  $$update public.skills set archived_at = '2026-08-17T00:00:00.000Z' where id = '50000000-0000-4000-8000-000000000002'$$,
  'P0001',
  'cannot archive skill used by an active agent',
  'a skill used by an active agent cannot be archived'
);

select * from finish();
rollback;
