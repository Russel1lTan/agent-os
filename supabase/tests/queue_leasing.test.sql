begin;

create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;

select plan(16);

insert into auth.users (id, email)
values ('10000000-0000-4000-8000-000000000010', 'queue-owner@example.com');

insert into public.profiles (id, display_name)
values ('10000000-0000-4000-8000-000000000010', 'Queue Owner');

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
  '20000000-0000-4000-8000-000000000010',
  '10000000-0000-4000-8000-000000000010',
  'Queue Coordinator',
  'Coordinates queue tests',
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
  '30000000-0000-4000-8000-000000000010',
  '10000000-0000-4000-8000-000000000010',
  'Queue Team',
  'Exercises queue behavior',
  'Process sequentially.',
  '20000000-0000-4000-8000-000000000010',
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
  '10000000-0000-4000-8000-000000000010',
  '30000000-0000-4000-8000-000000000010',
  '20000000-0000-4000-8000-000000000010',
  'Coordinate',
  0,
  true
);

set constraints all immediate;

insert into public.tasks (id, owner_id, team_id, goal)
values (
  '50000000-0000-4000-8000-000000000010',
  '10000000-0000-4000-8000-000000000010',
  '30000000-0000-4000-8000-000000000010',
  'Test durable queue claims'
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
  '60000000-0000-4000-8000-000000000010',
  '10000000-0000-4000-8000-000000000010',
  '50000000-0000-4000-8000-000000000010',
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
  '70000000-0000-4000-8000-000000000010',
  '10000000-0000-4000-8000-000000000010',
  '60000000-0000-4000-8000-000000000010',
  'run:60000000-0000-4000-8000-000000000010:planning'
);

select is(
  (
    select id
    from private.claim_queue_item('worker-a', 60)
  ),
  '70000000-0000-4000-8000-000000000010'::uuid,
  'the first worker claims the available item'
);

select is_empty(
  $$select id from private.claim_queue_item('worker-b', 60)$$,
  'a leased item cannot be claimed by another worker'
);

select results_eq(
  $$
    select lease_owner, status
    from public.queue_items
    where id = '70000000-0000-4000-8000-000000000010'
  $$,
  $$values ('worker-a'::text, 'leased'::text)$$,
  'claiming records the lease owner and status'
);

update public.queue_items
set lease_expires_at = now() - interval '1 minute';

select is(
  (
    select id
    from private.claim_queue_item('worker-b', 60)
  ),
  '70000000-0000-4000-8000-000000000010'::uuid,
  'an expired lease can be reclaimed'
);

select throws_ok(
  $$select private.complete_queue_item(
    '70000000-0000-4000-8000-000000000010',
    'worker-a'
  )$$,
  '55000',
  'queue lease lost',
  'a worker that no longer owns the lease cannot complete the item'
);

select lives_ok(
  $$select private.reschedule_queue_item(
    '70000000-0000-4000-8000-000000000010',
    'worker-b',
    now() + interval '5 minutes'
  )$$,
  'the current lease owner can reschedule the item'
);

select results_eq(
  $$
    select status, lease_owner, lease_expires_at is null
    from public.queue_items
    where id = '70000000-0000-4000-8000-000000000010'
  $$,
  $$values ('queued'::text, null::text, true)$$,
  'rescheduling clears lease ownership'
);

update public.queue_items
set available_at = now();

select is(
  (
    select id
    from private.claim_queue_item('worker-c', 60)
  ),
  '70000000-0000-4000-8000-000000000010'::uuid,
  'a rescheduled item becomes claimable at its available time'
);

update public.queue_items
set lease_expires_at = now() - interval '1 minute';

select throws_ok(
  $$select private.complete_queue_item(
    '70000000-0000-4000-8000-000000000010',
    'worker-c'
  )$$,
  '55000',
  'queue lease lost',
  'an expired lease cannot complete the item'
);

update public.queue_items
set lease_expires_at = now() + interval '1 minute';

select lives_ok(
  $$select private.complete_queue_item(
    '70000000-0000-4000-8000-000000000010',
    'worker-c'
  )$$,
  'the current unexpired lease owner can complete the item'
);

select results_eq(
  $$
    select status, lease_owner, lease_expires_at is null
    from public.queue_items
    where id = '70000000-0000-4000-8000-000000000010'
  $$,
  $$values ('completed'::text, null::text, true)$$,
  'completion clears lease ownership'
);

insert into public.queue_items (
  id,
  owner_id,
  run_id,
  idempotency_key
)
values (
  '70000000-0000-4000-8000-000000000011',
  '10000000-0000-4000-8000-000000000010',
  '60000000-0000-4000-8000-000000000010',
  'run:60000000-0000-4000-8000-000000000010:exhausted'
);

select is(
  (
    select id
    from private.claim_queue_item('worker-d', 60)
  ),
  '70000000-0000-4000-8000-000000000011'::uuid,
  'an exhausted item is leased before dead-lettering'
);

select lives_ok(
  $$select private.dead_queue_item(
    '70000000-0000-4000-8000-000000000011',
    'worker-d'
  )$$,
  'the current lease owner can dead-letter the item'
);

select results_eq(
  $$
    select status, lease_owner, lease_expires_at is null
    from public.queue_items
    where id = '70000000-0000-4000-8000-000000000011'
  $$,
  $$values ('dead'::text, null::text, true)$$,
  'dead-lettering clears lease ownership'
);

select throws_ok(
  $$
    select private.transition_run(
      '60000000-0000-4000-8000-000000000010',
      99,
      'planning',
      '{"type":"planning_started"}'
    )
  $$,
  '40001',
  'run version mismatch',
  'a stale run version cannot transition'
);

select lives_ok(
  $$
    select private.transition_run(
      '60000000-0000-4000-8000-000000000010',
      0,
      'planning',
      '{"type":"planning_started"}'
    )
  $$,
  'the expected run version transitions atomically'
);

select * from finish();
rollback;
