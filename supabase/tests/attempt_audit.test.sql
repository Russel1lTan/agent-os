begin;

create extension if not exists pgtap with schema extensions;
set local search_path = public, private, extensions;

select plan(10);

insert into auth.users (id, email)
values ('10000000-0000-4000-8000-000000000090', 'attempt-audit@example.com');
insert into public.profiles (id, display_name)
values ('10000000-0000-4000-8000-000000000090', 'Attempt Audit Owner');
insert into public.agents (id, owner_id, name, description, system_prompt, model_config, memory_policy)
values ('20000000-0000-4000-8000-000000000090', '10000000-0000-4000-8000-000000000090', 'Attempt Agent', '', 'Audit attempts.', '{"provider":"openai","model":"gpt-5","temperature":0.2,"maxOutputTokens":100}', '{"allowedScopes":["global"],"budgetPercent":15}');

set constraints all deferred;
insert into public.teams (id, owner_id, name, description, instructions, coordinator_agent_id, memory_budget_percent)
values ('30000000-0000-4000-8000-000000000090', '10000000-0000-4000-8000-000000000090', 'Attempt Team', '', 'Audit.', '20000000-0000-4000-8000-000000000090', 15);
insert into public.team_members (owner_id, team_id, agent_id, responsibility, position, can_receive_delegation)
values ('10000000-0000-4000-8000-000000000090', '30000000-0000-4000-8000-000000000090', '20000000-0000-4000-8000-000000000090', 'Audit', 0, true);
set constraints all immediate;

insert into public.tasks (id, owner_id, team_id, goal)
values ('40000000-0000-4000-8000-000000000090', '10000000-0000-4000-8000-000000000090', '30000000-0000-4000-8000-000000000090', 'Audit attempt persistence');
insert into public.runs (id, owner_id, task_id, config_snapshot, input_token_budget, memory_budget_percent)
values ('60000000-0000-4000-8000-000000000090', '10000000-0000-4000-8000-000000000090', '40000000-0000-4000-8000-000000000090', '{}', 1000, 15);

insert into public.queue_items (id, owner_id, run_id, status, lease_owner, lease_token, execution_id, lease_expires_at, idempotency_key)
values ('70000000-0000-4000-8000-000000000090', '10000000-0000-4000-8000-000000000090', '60000000-0000-4000-8000-000000000090', 'leased', 'audit-worker', '90000000-0000-4000-8000-000000000090', 'a0000000-0000-4000-8000-000000000090', now() + interval '5 minutes', 'run:60000000-0000-4000-8000-000000000090:audit');

select private.save_execution_attempt_audit(
  '70000000-0000-4000-8000-000000000090', '90000000-0000-4000-8000-000000000090',
  'planning', 0, null, 'succeeded', array['audit'], 0, array[]::uuid[], '[]'::jsonb,
  0, 20, 1, 'gpt-5', 'planning', 20, 0, 4
);
select private.save_execution_attempt_audit(
  '70000000-0000-4000-8000-000000000090', '90000000-0000-4000-8000-000000000090',
  'planning', 0, null, 'succeeded', array['audit'], 0, array[]::uuid[], '[]'::jsonb,
  0, 20, 1, 'gpt-5', 'planning', 20, 0, 4
);

select is((select count(*)::integer from public.retrieval_logs where run_id = '60000000-0000-4000-8000-000000000090' and request_key = 'planning'), 1, 'repeated attempt writes one retrieval row');
select is((select count(*)::integer from public.usage_records where run_id = '60000000-0000-4000-8000-000000000090' and request_key = 'planning'), 1, 'repeated attempt writes one usage row');
select is((select outcome from public.retrieval_logs where run_id = '60000000-0000-4000-8000-000000000090' and request_key = 'planning'), 'succeeded', 'retrieval outcome is persisted');
select is((select attempt_index from public.usage_records where run_id = '60000000-0000-4000-8000-000000000090' and request_key = 'planning'), 0, 'usage attempt index is persisted');

select throws_ok(
  $$ select private.save_execution_attempt_audit('70000000-0000-4000-8000-000000000090', '90000000-0000-4000-8000-000000000090', 'atomic-failure', 0, null, 'succeeded', array['audit'], 0, array[]::uuid[], '[]'::jsonb, 0, 20, 1, 'gpt-5', 'invalid', 20, 0, 4) $$,
  '23514',
  NULL,
  'invalid usage record rolls back the paired retrieval insert'
);
select is((select count(*)::integer from public.retrieval_logs where run_id = '60000000-0000-4000-8000-000000000090' and request_key = 'atomic-failure'), 0, 'failed atomic attempt leaves no retrieval row');

select ok(has_function_privilege('service_role', 'private.save_execution_attempt_audit(uuid, uuid, text, integer, text, text, text[], integer, uuid[], jsonb, integer, integer, integer, text, text, integer, integer, integer)', 'EXECUTE'), 'service_role can execute the private audit function');
select ok(not has_function_privilege('anon', 'private.save_execution_attempt_audit(uuid, uuid, text, integer, text, text, text[], integer, uuid[], jsonb, integer, integer, integer, text, text, integer, integer, integer)', 'EXECUTE'), 'anon cannot execute the private audit function');
select ok(not has_function_privilege('authenticated', 'private.save_execution_attempt_audit(uuid, uuid, text, integer, text, text, text[], integer, uuid[], jsonb, integer, integer, integer, text, text, integer, integer, integer)', 'EXECUTE'), 'authenticated cannot execute the private audit function');
select ok(not has_function_privilege('public', 'private.save_execution_attempt_audit(uuid, uuid, text, integer, text, text, text[], integer, uuid[], jsonb, integer, integer, integer, text, text, integer, integer, integer)', 'EXECUTE'), 'PUBLIC cannot execute the private audit function');

select * from finish();
rollback;
