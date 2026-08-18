begin;

create extension if not exists pgtap with schema extensions;
set local search_path = public, private, extensions;

select plan(34);

insert into public.tasks (id, owner_id, team_id, goal)
values (
  '50000000-0000-4000-8000-000000000110',
  '10000000-0000-4000-8000-000000000100',
  '30000000-0000-4000-8000-000000000100',
  'Fence every execution mutation'
);

insert into public.runs (
  id,
  owner_id,
  task_id,
  config_snapshot,
  input_token_budget,
  memory_budget_percent
)
values (
  '60000000-0000-4000-8000-000000000110',
  '10000000-0000-4000-8000-000000000100',
  '50000000-0000-4000-8000-000000000110',
  '{"schemaVersion":1}',
  20000,
  15
);

insert into public.queue_items (
  id,
  owner_id,
  run_id,
  idempotency_key
)
values (
  '70000000-0000-4000-8000-000000000110',
  '10000000-0000-4000-8000-000000000100',
  '60000000-0000-4000-8000-000000000110',
  'run:60000000-0000-4000-8000-000000000110:fencing'
);

create temp table first_claim as
select id, lease_token, execution_id
from private.claim_queue_item('same-worker', 60);

select ok(
  (select lease_token is not null from first_claim),
  'claim returns an opaque lease token'
);
select ok(
  (select execution_id is not null from first_claim),
  'claim returns an execution namespace'
);

update public.queue_items
set lease_expires_at = now() - interval '1 minute'
where id = '70000000-0000-4000-8000-000000000110';

create temp table second_claim as
select id, lease_token, execution_id
from private.claim_queue_item('same-worker', 60);

select isnt(
  (select lease_token from first_claim),
  (select lease_token from second_claim),
  'same-worker reclaim invalidates the old token'
);
select isnt(
  (select execution_id from first_claim),
  (select execution_id from second_claim),
  'reclaim creates a distinct execution namespace'
);

select throws_ok(
  $$
    select private.transition_execution_run(
      '70000000-0000-4000-8000-000000000110',
      (select lease_token from first_claim),
      0,
      'planning',
      '{"type":"planning_started"}'
    )
  $$,
  '55000',
  'queue lease lost',
  'the old token cannot transition the run after reclaim'
);
select is(
  (select version from public.runs where id = '60000000-0000-4000-8000-000000000110'),
  0,
  'a stale transition leaves the run untouched'
);
select is(
  (select count(*)::integer from public.run_events where run_id = '60000000-0000-4000-8000-000000000110'),
  0,
  'a stale transition leaves no partial event'
);

select lives_ok(
  $$
    select private.transition_execution_run(
      '70000000-0000-4000-8000-000000000110',
      (select lease_token from second_claim),
      0,
      'planning',
      '{"type":"planning_started"}'
    )
  $$,
  'the current token can transition the run'
);
select throws_ok(
  $$
    select private.transition_execution_run(
      '70000000-0000-4000-8000-000000000110',
      (select lease_token from second_claim),
      0,
      'ready',
      '{"type":"plan_ready"}'
    )
  $$,
  '40001',
  'run version mismatch',
  'the fenced transition still rejects a stale optimistic version'
);
select lives_ok(
  $$
    select private.save_execution_plan(
      '70000000-0000-4000-8000-000000000110',
      (select lease_token from second_claim),
      '{"steps":[{"id":"research","agentId":"20000000-0000-4000-8000-000000000100","objective":"Research","completionCriteria":"Return evidence","dependsOn":[]}]}'::jsonb
    )
  $$,
  'the current token can persist the durable plan'
);

select throws_ok(
  $$
    select private.start_execution_step(
      '70000000-0000-4000-8000-000000000110',
      (select lease_token from first_claim),
      'research'
    )
  $$,
  '55000',
  'queue lease lost',
  'the old token cannot start a step'
);
select results_eq(
  $$
    select status, output
    from public.run_steps
    where run_id = '60000000-0000-4000-8000-000000000110'
  $$,
  $$values ('pending'::text, null::text)$$,
  'a stale step start leaves no partial durable mutation'
);
select is(
  (select count(*)::integer from public.run_events where run_id = '60000000-0000-4000-8000-000000000110' and event_type = 'step_started'),
  0,
  'a stale step start leaves no partial event'
);

select lives_ok(
  $$
    select private.start_execution_step(
      '70000000-0000-4000-8000-000000000110',
      (select lease_token from second_claim),
      'research'
    )
  $$,
  'the current token can start a step'
);
select lives_ok(
  $$
    select private.complete_execution_step(
      '70000000-0000-4000-8000-000000000110',
      (select lease_token from second_claim),
      'research',
      'Durable evidence'
    )
  $$,
  'the current token can complete a step'
);

select private.save_execution_attempt_audit(
  '70000000-0000-4000-8000-000000000110',
  (select lease_token from second_claim),
  'planning', 0, null, 'succeeded', array['audit'], 0,
  array[]::uuid[], '[]'::jsonb, 0, 20, 1, 'gpt-5', 'planning', 20, 0, 4
);
select private.save_execution_attempt_audit(
  '70000000-0000-4000-8000-000000000110',
  (select lease_token from second_claim),
  'planning', 0, null, 'succeeded', array['audit'], 0,
  array[]::uuid[], '[]'::jsonb, 0, 20, 1, 'gpt-5', 'planning', 20, 0, 4
);

select is(
  (select count(*)::integer from public.retrieval_logs where run_id = '60000000-0000-4000-8000-000000000110' and request_key = 'planning'),
  1,
  'a repeated callback within one claim writes one retrieval row'
);
select is(
  (select count(*)::integer from public.usage_records where run_id = '60000000-0000-4000-8000-000000000110' and request_key = 'planning'),
  1,
  'a repeated callback within one claim writes one usage row'
);

select throws_ok(
  $$
    select private.save_execution_attempt_audit(
      '70000000-0000-4000-8000-000000000110',
      (select lease_token from second_claim),
      'atomic-failure', 0, null, 'succeeded', array['audit'], 0,
      array[]::uuid[], '[]'::jsonb, 0, 20, 1, 'gpt-5', 'invalid', 20, 0, 4
    )
  $$,
  '23514',
  null,
  'an invalid usage row rolls back its paired retrieval row'
);
select is(
  (select count(*)::integer from public.retrieval_logs where run_id = '60000000-0000-4000-8000-000000000110' and request_key = 'atomic-failure'),
  0,
  'a failed audit pair leaves no retrieval row'
);

update public.queue_items
set lease_expires_at = now() - interval '1 minute'
where id = '70000000-0000-4000-8000-000000000110';

create temp table third_claim as
select id, lease_token, execution_id
from private.claim_queue_item('same-worker', 60);

select private.save_execution_attempt_audit(
  '70000000-0000-4000-8000-000000000110',
  (select lease_token from third_claim),
  'planning', 0, null, 'succeeded', array['audit'], 0,
  array[]::uuid[], '[]'::jsonb, 0, 20, 1, 'gpt-5', 'planning', 20, 0, 4
);

select is(
  (select count(*)::integer from public.retrieval_logs where run_id = '60000000-0000-4000-8000-000000000110' and request_key = 'planning'),
  2,
  'the same real request after reclaim gets a distinct audit row'
);
select is(
  (select count(distinct execution_id)::integer from public.usage_records where run_id = '60000000-0000-4000-8000-000000000110' and request_key = 'planning'),
  2,
  'audit identity is namespaced by execution claim'
);

select throws_ok(
  $$
    select private.complete_queue_item(
      '70000000-0000-4000-8000-000000000110',
      (select lease_token from second_claim)
    )
  $$,
  '55000',
  'queue lease lost',
  'a stale token cannot complete the queue item'
);

update public.runs
set status = 'completed'
where id = '60000000-0000-4000-8000-000000000110';
select lives_ok(
  $$
    select private.acknowledge_terminal_queue_item(
      '70000000-0000-4000-8000-000000000110',
      (select lease_token from third_claim)
    )
  $$,
  'a reclaimed completed run is idempotently acknowledged'
);
select is(
  (select status from public.queue_items where id = '70000000-0000-4000-8000-000000000110'),
  'completed',
  'completed and cancelled runs acknowledge queue work as completed'
);

insert into public.queue_items (
  id,
  owner_id,
  run_id,
  idempotency_key
) values (
  '70000000-0000-4000-8000-000000000111',
  '10000000-0000-4000-8000-000000000100',
  '60000000-0000-4000-8000-000000000110',
  'run:60000000-0000-4000-8000-000000000110:terminal-failed'
);
create temp table failed_claim as
select id, lease_token
from private.claim_queue_item('same-worker', 60);
update public.runs
set status = 'failed'
where id = '60000000-0000-4000-8000-000000000110';
select lives_ok(
  $$
    select private.acknowledge_terminal_queue_item(
      '70000000-0000-4000-8000-000000000111',
      (select lease_token from failed_claim)
    )
  $$,
  'a reclaimed failed run is idempotently acknowledged'
);
select is(
  (select status from public.queue_items where id = '70000000-0000-4000-8000-000000000111'),
  'dead',
  'a failed run acknowledges queue work as dead'
);

select ok(
  has_function_privilege(
    'service_role',
    'private.transition_execution_run(uuid, uuid, integer, text, jsonb)',
    'EXECUTE'
  ),
  'service_role can execute the fenced transition function'
);
select ok(
  not has_function_privilege(
    'authenticated',
    'private.transition_execution_run(uuid, uuid, integer, text, jsonb)',
    'EXECUTE'
  ),
  'authenticated cannot execute the fenced transition function'
);
select ok(
  not has_function_privilege(
    'anon',
    'private.transition_execution_run(uuid, uuid, integer, text, jsonb)',
    'EXECUTE'
  ),
  'anon cannot execute the fenced transition function'
);
select ok(
  not has_function_privilege(
    'public',
    'private.transition_execution_run(uuid, uuid, integer, text, jsonb)',
    'EXECUTE'
  ),
  'PUBLIC cannot execute the fenced transition function'
);
select ok(
  has_function_privilege(
    'service_role',
    'private.acknowledge_terminal_queue_item(uuid, uuid)',
    'EXECUTE'
  ),
  'service_role can acknowledge terminal work'
);
select ok(
  not has_function_privilege(
    'authenticated',
    'private.acknowledge_terminal_queue_item(uuid, uuid)',
    'EXECUTE'
  ),
  'authenticated cannot acknowledge terminal work'
);
select ok(
  not has_function_privilege(
    'anon',
    'private.acknowledge_terminal_queue_item(uuid, uuid)',
    'EXECUTE'
  ),
  'anon cannot acknowledge terminal work'
);
select ok(
  not has_function_privilege(
    'public',
    'private.acknowledge_terminal_queue_item(uuid, uuid)',
    'EXECUTE'
  ),
  'PUBLIC cannot acknowledge terminal work'
);

select * from finish();
rollback;
