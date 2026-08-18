begin;
set local search_path = public, extensions;
select plan(16);

select function_privs_are('public', 'create_task_run', array['uuid','text','integer','integer'], 'anon', array[]::text[], 'anonymous callers cannot submit runs');
select function_privs_are('public', 'control_run', array['uuid','integer','text'], 'authenticated', array['EXECUTE'], 'authenticated callers may use invariant-preserving controls');

insert into auth.users (id, email) values ('81000000-0000-4000-8000-000000000001', 'run-owner@example.com'), ('81000000-0000-4000-8000-000000000002', 'other@example.com');
insert into public.profiles (id, display_name) values ('81000000-0000-4000-8000-000000000001', 'Run Owner'), ('81000000-0000-4000-8000-000000000002', 'Other Owner');
insert into public.agents (id, owner_id, name, system_prompt, model_config, memory_policy) values ('82000000-0000-4000-8000-000000000001', '81000000-0000-4000-8000-000000000001', 'Coordinator', 'Coordinate safely.', '{"provider":"openai","model":"gpt-5","temperature":0.2,"maxOutputTokens":2000}', '{"allowedScopes":["team"],"budgetPercent":15}');
set constraints all deferred;
insert into public.teams (id, owner_id, name, instructions, coordinator_agent_id) values ('83000000-0000-4000-8000-000000000001', '81000000-0000-4000-8000-000000000001', 'Run Team', 'Execute safely.', '82000000-0000-4000-8000-000000000001');
insert into public.team_members (owner_id, team_id, agent_id, responsibility, position, can_receive_delegation) values ('81000000-0000-4000-8000-000000000001', '83000000-0000-4000-8000-000000000001', '82000000-0000-4000-8000-000000000001', 'Coordinate', 0, true);
set constraints all immediate;

set local role anon;
select throws_ok($$select public.create_task_run('83000000-0000-4000-8000-000000000001', 'Nope', 16000, 15)$$, '42501', null, 'anonymous callers cannot invoke submission');
set local role authenticated;
select set_config('request.jwt.claim.sub', '81000000-0000-4000-8000-000000000002', true);
select throws_ok($$select public.create_task_run('83000000-0000-4000-8000-000000000001', 'Cross owner', 16000, 15)$$, 'P0001', 'active team not found', 'a caller cannot submit a run for another owner team');
select set_config('request.jwt.claim.sub', '81000000-0000-4000-8000-000000000001', true);
select lives_ok($$select public.create_task_run('83000000-0000-4000-8000-000000000001', 'Prepare a brief', 16000, 15)$$, 'an owner creates task, queued run, frozen snapshot, event, and queue item atomically');
select set_config('request.jwt.claim.sub', '81000000-0000-4000-8000-000000000002', true);
select throws_ok($$select public.control_run((select id from public.runs), 0, 'cancel')$$, 'P0001', 'run not found', 'a caller cannot control another owner run');
select set_config('request.jwt.claim.sub', '81000000-0000-4000-8000-000000000001', true);
select is((select count(*) from public.tasks), 1::bigint, 'one task exists');
select results_eq($$select status || ':' || (config_snapshot ->> 'schemaVersion') from public.runs$$, array['queued:1'], 'one queued run has a frozen snapshot');
select results_eq($$select count(*)::text from public.run_events$$, array['1'], 'initial event was created');
select results_eq($$select count(*)::text || ':' || min(idempotency_key) from public.queue_items$$, array['1:run:' || (select id::text from public.runs) || ':initial'], 'one idempotent initial queue item exists');
select throws_ok($$select public.create_task_run('83000000-0000-4000-8000-000000000001', 'Broken', 0, 15)$$, 'P0001', 'input token budget must be positive', 'invalid creation rolls back before any durable write');
select is((select count(*) from public.tasks), 1::bigint, 'failed creation leaves no partial task');
select throws_ok($$select public.control_run((select id from public.runs), 99, 'pause')$$, '40001', 'run version mismatch', 'stale controls are rejected atomically');

reset role;
update public.runs set status = 'paused', version = 1 where owner_id = '81000000-0000-4000-8000-000000000001';
update public.queue_items set status = 'completed' where owner_id = '81000000-0000-4000-8000-000000000001';
set local role authenticated;
select set_config('request.jwt.claim.sub', '81000000-0000-4000-8000-000000000001', true);
select results_eq(
  $$select status from public.control_run((select id from public.runs), 1, 'cancel')$$,
  array['cancelled'::text],
  'cancelling a paused run reaches a terminal state without a worker'
);
select ok(
  (select completed_at is not null from public.runs),
  'direct paused cancellation records terminal completion time'
);
select is(
  (select count(*) from public.queue_items where status in ('queued', 'leased')),
  0::bigint,
  'paused cancellation does not strand work or create an unnecessary queue item'
);
select * from finish();
rollback;
