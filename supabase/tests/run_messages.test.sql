begin;

create extension if not exists pgtap with schema extensions;
set local search_path = public, private, extensions;

select plan(50);

insert into auth.users (id, email)
values
  ('10000000-0000-4000-8000-000000000120', 'message-owner@example.com'),
  ('10000000-0000-4000-8000-000000000121', 'other-message-owner@example.com');

insert into public.profiles (id, display_name)
values
  ('10000000-0000-4000-8000-000000000120', 'Message Owner'),
  ('10000000-0000-4000-8000-000000000121', 'Other Message Owner');

insert into public.agents (
  id, owner_id, name, description, system_prompt, model_config, memory_policy
)
values (
  '20000000-0000-4000-8000-000000000120',
  '10000000-0000-4000-8000-000000000120',
  'Message Agent',
  '',
  'Keep collaboration durable.',
  '{"provider":"openai","model":"gpt-5","temperature":0.2,"maxOutputTokens":100}',
  '{"allowedScopes":["global"],"budgetPercent":15}'
);

set constraints all deferred;
insert into public.teams (
  id, owner_id, name, description, instructions, coordinator_agent_id, memory_budget_percent
)
values (
  '30000000-0000-4000-8000-000000000120',
  '10000000-0000-4000-8000-000000000120',
  'Message Team',
  '',
  'Persist collaboration.',
  '20000000-0000-4000-8000-000000000120',
  15
);
insert into public.team_members (
  owner_id, team_id, agent_id, responsibility, position, can_receive_delegation
)
values (
  '10000000-0000-4000-8000-000000000120',
  '30000000-0000-4000-8000-000000000120',
  '20000000-0000-4000-8000-000000000120',
  'Coordinate durable messages',
  0,
  true
);
set constraints all immediate;

insert into public.tasks (id, owner_id, team_id, goal)
values (
  '40000000-0000-4000-8000-000000000120',
  '10000000-0000-4000-8000-000000000120',
  '30000000-0000-4000-8000-000000000120',
  'Persist a fenced collaboration transcript'
);

insert into public.runs (
  id, owner_id, task_id, config_snapshot, plan, input_token_budget, memory_budget_percent, status
)
values (
  '60000000-0000-4000-8000-000000000120',
  '10000000-0000-4000-8000-000000000120',
  '40000000-0000-4000-8000-000000000120',
  '{}',
  '{"steps":[]}'::jsonb,
  1000,
  15,
  'running'
);

insert into public.run_steps (
  id, owner_id, run_id, assignee_agent_id, position, kind, objective,
  completion_criteria, plan_step_key
)
values (
  '50000000-0000-4000-8000-000000000120',
  '10000000-0000-4000-8000-000000000120',
  '60000000-0000-4000-8000-000000000120',
  '20000000-0000-4000-8000-000000000120',
  0,
  'execution',
  'Find primary evidence',
  'Return a concise evidence summary',
  'research'
), (
  '50000000-0000-4000-8000-000000000121',
  '10000000-0000-4000-8000-000000000120',
  '60000000-0000-4000-8000-000000000120',
  '20000000-0000-4000-8000-000000000120',
  1,
  'execution',
  'Verify primary evidence',
  'Accept the durable result',
  'verification'), (
  '50000000-0000-4000-8000-000000000122',
  '10000000-0000-4000-8000-000000000120',
  '60000000-0000-4000-8000-000000000120',
  '20000000-0000-4000-8000-000000000120',
  2,
  'execution',
  'Recover a legacy result',
  'Use only its bounded summary',
  'legacy'
);

update public.run_steps
set status = 'completed', output = repeat('legacy-output-', 300)
where id = '50000000-0000-4000-8000-000000000122';

insert into public.queue_items (
  id, owner_id, run_id, status, lease_owner, lease_token, execution_id,
  lease_expires_at, idempotency_key
)
values (
  '70000000-0000-4000-8000-000000000120',
  '10000000-0000-4000-8000-000000000120',
  '60000000-0000-4000-8000-000000000120',
  'leased',
  'message-worker',
  '90000000-0000-4000-8000-000000000120',
  'a0000000-0000-4000-8000-000000000120',
  now() + interval '5 minutes',
  'run:60000000-0000-4000-8000-000000000120:messages'
);

select has_table('public', 'run_messages', 'run messages are stored durably');
select has_column('public', 'run_messages', 'sequence', 'messages have a monotonic sequence');
select has_column('public', 'run_messages', 'message_key', 'messages have stable idempotency keys');

select ok(has_function_privilege(
  'service_role',
  'private.append_execution_message(uuid, uuid, uuid, jsonb)',
  'EXECUTE'
), 'service_role can append fenced messages');
select ok(not has_function_privilege(
  'authenticated',
  'private.append_execution_message(uuid, uuid, uuid, jsonb)',
  'EXECUTE'
), 'authenticated cannot append fenced messages');
select ok(not has_function_privilege(
  'anon',
  'private.append_execution_message(uuid, uuid, uuid, jsonb)',
  'EXECUTE'
), 'anon cannot append fenced messages');
select ok(not has_function_privilege(
  'public',
  'private.append_execution_message(uuid, uuid, uuid, jsonb)',
  'EXECUTE'
), 'PUBLIC cannot append fenced messages');

select lives_ok(
  $$select private.append_execution_message(
    '70000000-0000-4000-8000-000000000120',
    '90000000-0000-4000-8000-000000000120',
    '60000000-0000-4000-8000-000000000120',
    '{"messageKey":"plan:summary","stepId":null,"senderKind":"coordinator","senderAgentId":"20000000-0000-4000-8000-000000000120","recipientAgentIds":["20000000-0000-4000-8000-000000000120"],"messageType":"planning","content":"The team will find primary evidence.","summary":"Plan evidence search.","metadata":{}}'::jsonb
  )$$,
  'the current lease can append a collaboration message'
);
select is(
  (select count(*)::integer from public.run_messages where run_id = '60000000-0000-4000-8000-000000000120' and message_key = 'plan:summary'),
  1,
  'the appended message belongs to the fenced Run'
);

select lives_ok(
  $$select private.append_execution_message(
    '70000000-0000-4000-8000-000000000120',
    '90000000-0000-4000-8000-000000000120',
    '60000000-0000-4000-8000-000000000120',
    '{"messageKey":"plan:summary","stepId":null,"senderKind":"coordinator","senderAgentId":"20000000-0000-4000-8000-000000000120","recipientAgentIds":[],"messageType":"planning","content":"Retry must not duplicate the message.","summary":"Duplicate plan.","metadata":{}}'::jsonb
  )$$,
  'repeating a stable message key is idempotent'
);
select is(
  (select count(*)::integer from public.run_messages where run_id = '60000000-0000-4000-8000-000000000120' and message_key = 'plan:summary'),
  1,
  'a duplicate message key creates no second message'
);

select lives_ok(
  $$select private.append_execution_message(
    '70000000-0000-4000-8000-000000000120',
    '90000000-0000-4000-8000-000000000120',
    '60000000-0000-4000-8000-000000000120',
    '{"messageKey":"step:verification:result:0","stepId":"50000000-0000-4000-8000-000000000121","senderKind":"agent","senderAgentId":"20000000-0000-4000-8000-000000000120","recipientAgentIds":[],"messageType":"result","content":"Verified evidence.","summary":"Verified evidence summary.","metadata":{"attempt":0}}'::jsonb
  )$$,
  'an Agent result may be visible before Coordinator review finishes'
);
select lives_ok(
  $$select private.complete_execution_step_with_message(
    '70000000-0000-4000-8000-000000000120',
    '90000000-0000-4000-8000-000000000120',
    '60000000-0000-4000-8000-000000000120',
    '50000000-0000-4000-8000-000000000121',
    'Verified evidence.',
    '{"messageKey":"step:verification:result:0","stepId":"50000000-0000-4000-8000-000000000121","senderKind":"agent","senderAgentId":"20000000-0000-4000-8000-000000000120","recipientAgentIds":[],"messageType":"result","content":"Verified evidence.","summary":"Verified evidence summary.","metadata":{"attempt":0}}'::jsonb
  )$$,
  'atomic acceptance reuses an identical pre-persisted result'
);
select is(
  (select status from public.run_steps where id = '50000000-0000-4000-8000-000000000121'),
  'completed',
  'the pre-persisted result completes its durable step'
);
select is(
  (select count(*)::integer
   from public.run_events
   where run_id = '60000000-0000-4000-8000-000000000120'
     and step_id = '50000000-0000-4000-8000-000000000121'
     and event_type = 'step_completed'),
  1,
  'accepting a pre-persisted result emits exactly one completion event'
);

select throws_ok(
  $$update public.run_messages set content = 'changed'$$,
  '55000',
  'run messages are append-only',
  'messages cannot be edited'
);

select lives_ok(
  $$select private.complete_execution_step_with_message(
    '70000000-0000-4000-8000-000000000120',
    '90000000-0000-4000-8000-000000000120',
    '60000000-0000-4000-8000-000000000120',
    '50000000-0000-4000-8000-000000000120',
    'Primary evidence dated 2026-08-24.',
    '{"messageKey":"step:research:result:1","stepId":"50000000-0000-4000-8000-000000000120","senderKind":"agent","senderAgentId":"20000000-0000-4000-8000-000000000120","recipientAgentIds":[],"messageType":"result","content":"Primary evidence dated 2026-08-24.","summary":"Dated primary evidence.","metadata":{"revision":1}}'::jsonb
  )$$,
  'step completion commits its accepted result message atomically'
);
select is(
  (select status from public.run_steps where id = '50000000-0000-4000-8000-000000000120'),
  'completed',
  'the accepted step is completed'
);
select is(
  (select count(*)::integer from public.run_messages where run_id = '60000000-0000-4000-8000-000000000120' and message_key = 'step:research:result:1'),
  1,
  'the completed step has its accepted result message'
);
select lives_ok(
  $$select private.complete_execution_step_with_message(
    '70000000-0000-4000-8000-000000000120',
    '90000000-0000-4000-8000-000000000120',
    '60000000-0000-4000-8000-000000000120',
    '50000000-0000-4000-8000-000000000120',
    'Primary evidence dated 2026-08-24.',
    '{"messageKey":"step:research:result:1","stepId":"50000000-0000-4000-8000-000000000120","senderKind":"agent","senderAgentId":"20000000-0000-4000-8000-000000000120","recipientAgentIds":[],"messageType":"result","content":"Primary evidence dated 2026-08-24.","summary":"Dated primary evidence.","metadata":{"revision":1}}'::jsonb
  )$$,
  'an identical completed-step retry is harmless'
);
select is(
  (select count(*)::integer from public.run_events where run_id = '60000000-0000-4000-8000-000000000120' and step_id = '50000000-0000-4000-8000-000000000120' and event_type = 'step_completed'),
  1,
  'an identical completed-step retry does not duplicate its event'
);
select throws_ok(
  $$select private.complete_execution_step_with_message(
    '70000000-0000-4000-8000-000000000120',
    '90000000-0000-4000-8000-000000000120',
    '60000000-0000-4000-8000-000000000120',
    '50000000-0000-4000-8000-000000000120',
    'Conflicting retry output.',
    '{"messageKey":"step:research:result:1","stepId":"50000000-0000-4000-8000-000000000120","senderKind":"agent","senderAgentId":"20000000-0000-4000-8000-000000000120","recipientAgentIds":[],"messageType":"result","content":"Conflicting retry output.","summary":"Conflicting output.","metadata":{"revision":1}}'::jsonb
  )$$,
  '55000',
  'completed step retry conflicts',
  'a conflicting completed-step retry cannot overwrite its accepted result'
);
select is(
  (select output from public.run_steps where id = '50000000-0000-4000-8000-000000000120'),
  'Primary evidence dated 2026-08-24.',
  'a conflicting completed-step retry leaves the accepted output unchanged'
);

select is(
  private.load_execution_recovery(
    '70000000-0000-4000-8000-000000000120',
    '90000000-0000-4000-8000-000000000120'
  ) #>> '{steps,0,durableId}',
  '50000000-0000-4000-8000-000000000120',
  'recovery returns the durable run_steps UUID separately from the plan key'
);
select is(
  private.load_execution_recovery(
    '70000000-0000-4000-8000-000000000120',
    '90000000-0000-4000-8000-000000000120'
  ) #>> '{steps,0,summary}',
  'Dated primary evidence.',
  'recovery returns the accepted structured summary instead of deriving it from output'
);
select ok(
  exists (
    select 1
    from jsonb_array_elements(
      private.load_execution_recovery(
        '70000000-0000-4000-8000-000000000120',
        '90000000-0000-4000-8000-000000000120'
      ) -> 'messages'
    ) message
    where message ->> 'messageKey' = 'step:verification:result:0'
      and message ->> 'stepId' = '50000000-0000-4000-8000-000000000121'
      and message ->> 'summary' = 'Verified evidence summary.'
  ),
  'recovery returns durable collaboration messages for phase replay'
);select is(
  private.load_execution_recovery(
    '70000000-0000-4000-8000-000000000120',
    '90000000-0000-4000-8000-000000000120'
  ) #>> '{steps,2,summary}',
  left(repeat('legacy-output-', 300), 1999) || '…',
  'recovery bounds the summary for legacy completed output without a message'
);

select lives_ok(
  $$select private.append_execution_message(
    '70000000-0000-4000-8000-000000000120',
    '90000000-0000-4000-8000-000000000120',
    '60000000-0000-4000-8000-000000000120',
    jsonb_build_object(
      'messageKey', 'content:boundary',
      'stepId', null,
      'senderKind', 'system',
      'senderAgentId', null,
      'recipientAgentIds', jsonb_build_array(),
      'messageType', 'handoff',
      'content', repeat('x', 100000),
      'summary', 'Maximum content accepted.',
      'metadata', jsonb_build_object()
    )
  )$$,
  'the persistence contract accepts exactly 100000 message characters'
);
select throws_ok(
  $$select private.append_execution_message(
    '70000000-0000-4000-8000-000000000120',
    '90000000-0000-4000-8000-000000000120',
    '60000000-0000-4000-8000-000000000120',
    jsonb_build_object(
      'messageKey', 'content:overflow',
      'stepId', null,
      'senderKind', 'system',
      'senderAgentId', null,
      'recipientAgentIds', jsonb_build_array(),
      'messageType', 'handoff',
      'content', repeat('x', 100001),
      'summary', 'Overflow rejected.',
      'metadata', jsonb_build_object()
    )
  )$$,
  '23514',
  null,
  'the persistence contract rejects 100001 message characters'
);

update public.runs set status = 'pause_requested'
where id = '60000000-0000-4000-8000-000000000120';
select throws_ok(
  $$select private.append_execution_message(
    '70000000-0000-4000-8000-000000000120',
    '90000000-0000-4000-8000-000000000120',
    '60000000-0000-4000-8000-000000000120',
    '{"messageKey":"pause:append","stepId":null,"senderKind":"system","senderAgentId":null,"recipientAgentIds":[],"messageType":"handoff","content":"This must not append while paused.","summary":"Paused.","metadata":{}}'::jsonb
  )$$,
  '40001',
  'run version mismatch',
  'a pause request surfaces as an append control race'
);
select throws_ok(
  $$select private.complete_execution_step_with_message(
    '70000000-0000-4000-8000-000000000120',
    '90000000-0000-4000-8000-000000000120',
    '60000000-0000-4000-8000-000000000120',
    '50000000-0000-4000-8000-000000000120',
    'Paused overwrite.',
    '{"messageKey":"pause:step","stepId":"50000000-0000-4000-8000-000000000120","senderKind":"agent","senderAgentId":"20000000-0000-4000-8000-000000000120","recipientAgentIds":[],"messageType":"result","content":"Paused overwrite.","summary":"Paused.","metadata":{}}'::jsonb
  )$$,
  '40001',
  'run version mismatch',
  'a pause request surfaces as a step-completion control race'
);
select is(
  (select output from public.run_steps where id = '50000000-0000-4000-8000-000000000120'),
  'Primary evidence dated 2026-08-24.',
  'a pause request leaves accepted step output unchanged'
);

select throws_ok(
  $$select private.complete_execution_run_with_message(
    '70000000-0000-4000-8000-000000000120',
    '90000000-0000-4000-8000-000000000120',
    '60000000-0000-4000-8000-000000000120',
    'Paused final output.',
    '{"messageKey":"run:paused-final","stepId":null,"senderKind":"coordinator","senderAgentId":"20000000-0000-4000-8000-000000000120","recipientAgentIds":[],"messageType":"final","content":"Paused final output.","summary":"Paused.","metadata":{}}'::jsonb
  )$$,
  '40001',
  'run version mismatch',
  'a pause request surfaces as a final-completion control race'
);

update public.runs set status = 'cancel_requested'
where id = '60000000-0000-4000-8000-000000000120';
select throws_ok(
  $$select private.complete_execution_run_with_message(
    '70000000-0000-4000-8000-000000000120',
    '90000000-0000-4000-8000-000000000120',
    '60000000-0000-4000-8000-000000000120',
    'Cancelled final output.',
    '{"messageKey":"run:cancelled-final","stepId":null,"senderKind":"coordinator","senderAgentId":"20000000-0000-4000-8000-000000000120","recipientAgentIds":[],"messageType":"final","content":"Cancelled final output.","summary":"Cancelled.","metadata":{}}'::jsonb
  )$$,
  '40001',
  'run version mismatch',
  'a cancel request surfaces as a final-completion control race'
);
select is(
  (select status from public.runs where id = '60000000-0000-4000-8000-000000000120'),
  'cancel_requested',
  'a final retry cannot change a cancel request to completed'
);

update public.runs set status = 'running'
where id = '60000000-0000-4000-8000-000000000120';

select lives_ok(
  $$select private.complete_execution_run_with_message(
    '70000000-0000-4000-8000-000000000120',
    '90000000-0000-4000-8000-000000000120',
    '60000000-0000-4000-8000-000000000120',
    'Final answer cites the primary evidence.',
    '{"messageKey":"run:final","stepId":null,"senderKind":"coordinator","senderAgentId":"20000000-0000-4000-8000-000000000120","recipientAgentIds":[],"messageType":"final","content":"Final answer cites the primary evidence.","summary":"Final answer ready.","metadata":{}}'::jsonb
  )$$,
  'run completion commits its final message atomically'
);
select results_eq(
  $$select status, final_output from public.runs where id = '60000000-0000-4000-8000-000000000120'$$,
  $$values ('completed'::text, 'Final answer cites the primary evidence.'::text)$$,
  'the Run completion persists the final output'
);
select is(
  (select count(*)::integer from public.run_messages where run_id = '60000000-0000-4000-8000-000000000120' and message_key = 'run:final'),
  1,
  'the completed Run has its final message'
);
select lives_ok(
  $$select private.complete_execution_run_with_message(
    '70000000-0000-4000-8000-000000000120',
    '90000000-0000-4000-8000-000000000120',
    '60000000-0000-4000-8000-000000000120',
    'Final answer cites the primary evidence.',
    '{"messageKey":"run:final","stepId":null,"senderKind":"coordinator","senderAgentId":"20000000-0000-4000-8000-000000000120","recipientAgentIds":[],"messageType":"final","content":"Final answer cites the primary evidence.","summary":"Final answer ready.","metadata":{}}'::jsonb
  )$$,
  'an identical completed-Run retry is harmless'
);
select is(
  (select count(*)::integer from public.run_events where run_id = '60000000-0000-4000-8000-000000000120' and event_type = 'run_completed'),
  1,
  'an identical completed-Run retry does not duplicate its event'
);select throws_ok(
  $$select private.complete_execution_run_with_message(
    '70000000-0000-4000-8000-000000000120',
    '90000000-0000-4000-8000-000000000120',
    '60000000-0000-4000-8000-000000000120',
    'Final answer cites the primary evidence.',
    '{"messageKey":"run:terminal-new-final","stepId":null,"senderKind":"coordinator","senderAgentId":"20000000-0000-4000-8000-000000000120","recipientAgentIds":[],"messageType":"final","content":"Final answer cites the primary evidence.","summary":"Final answer ready.","metadata":{}}'::jsonb
  )$$,
  '55000',
  'completed run retry conflicts',
  'a completed Run cannot append a new final message key'
);
select is(
  (select count(*)::integer from public.run_messages where run_id = '60000000-0000-4000-8000-000000000120' and message_key = 'run:terminal-new-final'),
  0,
  'a completed Run leaves no new final message behind'
);
select throws_ok(
  $$select private.complete_execution_run_with_message(
    '70000000-0000-4000-8000-000000000120',
    '90000000-0000-4000-8000-000000000120',
    '60000000-0000-4000-8000-000000000120',
    'Conflicting final output.',
    '{"messageKey":"run:final","stepId":null,"senderKind":"coordinator","senderAgentId":"20000000-0000-4000-8000-000000000120","recipientAgentIds":[],"messageType":"final","content":"Conflicting final output.","summary":"Conflicting final.","metadata":{}}'::jsonb
  )$$,
  '55000',
  'completed run retry conflicts',
  'a conflicting completed-Run retry cannot overwrite its accepted output'
);
select is(
  (select final_output from public.runs where id = '60000000-0000-4000-8000-000000000120'),
  'Final answer cites the primary evidence.',
  'a conflicting completed-Run retry leaves final output unchanged'
);
select throws_ok(
  $$select private.append_execution_message(
    '70000000-0000-4000-8000-000000000120',
    '90000000-0000-4000-8000-000000000120',
    '60000000-0000-4000-8000-000000000120',
    '{"messageKey":"completed:append","stepId":null,"senderKind":"system","senderAgentId":null,"recipientAgentIds":[],"messageType":"handoff","content":"This must not append after completion.","summary":"Completed.","metadata":{}}'::jsonb
  )$$,
  '55000',
  'execution run is not active',
  'a completed Run fences further collaboration appends'
);

update public.queue_items
set lease_expires_at = now() - interval '1 minute'
where id = '70000000-0000-4000-8000-000000000120';
select throws_ok(
  $$select private.append_execution_message(
    '70000000-0000-4000-8000-000000000120',
    '90000000-0000-4000-8000-000000000120',
    '60000000-0000-4000-8000-000000000120',
    '{"messageKey":"stale:message","stepId":null,"senderKind":"system","senderAgentId":null,"recipientAgentIds":[],"messageType":"handoff","content":"This must not persist.","summary":"Stale.","metadata":{}}'::jsonb
  )$$,
  '55000',
  'queue lease lost',
  'a stale lease cannot append a message'
);
select is(
  (select count(*)::integer from public.run_messages where run_id = '60000000-0000-4000-8000-000000000120' and message_key = 'stale:message'),
  0,
  'a stale lease leaves no message behind'
);

set local role authenticated;
select set_config('request.jwt.claim.sub', '10000000-0000-4000-8000-000000000120', true);
select is(
  (select count(*)::integer from public.run_messages),
  5,
  'the owner can read their Run messages'
);
select set_config('request.jwt.claim.sub', '10000000-0000-4000-8000-000000000121', true);
select is(
  (select count(*)::integer from public.run_messages),
  0,
  'another owner cannot read the Run messages'
);
reset role;

select lives_ok(
  $$insert into public.usage_records (
    id, owner_id, run_id, execution_id, request_key, attempt_index, outcome,
    model, request_class, input_tokens, cached_input_tokens, output_tokens
  ) values (
    '80000000-0000-4000-8000-000000000120',
    '10000000-0000-4000-8000-000000000120',
    '60000000-0000-4000-8000-000000000120',
    'a0000000-0000-4000-8000-000000000120',
    'step:research:review', 0, 'succeeded', 'gpt-5', 'review', 10, 0, 1
  )$$,
  'review usage records are accepted'
);

select * from finish();
rollback;
