alter table public.queue_items
  add column lease_token uuid,
  add column execution_id uuid,
  add constraint queue_items_lease_metadata_check check (
    (status = 'leased' and lease_token is not null and execution_id is not null)
    or (status <> 'leased' and lease_token is null)
  );

alter table public.runs
  add column plan jsonb;

alter table public.run_steps
  add column plan_step_key text,
  add column dependency_keys text[] not null default '{}';

update public.run_steps
set plan_step_key = id::text,
    dependency_keys = dependencies::text[]
where plan_step_key is null;

alter table public.run_steps
  alter column plan_step_key set not null,
  add constraint run_steps_run_plan_step_key unique (run_id, plan_step_key);

alter table public.retrieval_logs
  add column execution_id uuid;

update public.retrieval_logs
set execution_id = md5(
  owner_id::text || ':' || run_id::text || ':' || request_key || ':' || attempt_index::text
)::uuid
where execution_id is null;

alter table public.retrieval_logs
  alter column execution_id set not null,
  drop constraint retrieval_logs_attempt_identity_key,
  add constraint retrieval_logs_execution_attempt_identity_key unique (
    owner_id,
    run_id,
    execution_id,
    request_key,
    attempt_index
  );

alter table public.usage_records
  add column execution_id uuid;

update public.usage_records
set execution_id = md5(
  owner_id::text || ':' || run_id::text || ':' || request_key || ':' || attempt_index::text
)::uuid
where execution_id is null;

alter table public.usage_records
  alter column execution_id set not null,
  drop constraint usage_records_attempt_identity_key,
  add constraint usage_records_execution_attempt_identity_key unique (
    owner_id,
    run_id,
    execution_id,
    request_key,
    attempt_index
  );

drop function private.complete_queue_item(uuid, text);
drop function private.reschedule_queue_item(uuid, text, timestamptz);
drop function private.dead_queue_item(uuid, text);
drop function private.transition_run(uuid, integer, text, jsonb);
drop function private.save_attempt_audit(
  uuid, uuid, text, integer, uuid, text, text[], integer, uuid[], jsonb,
  integer, integer, integer, text, text, integer, integer, integer
);

create or replace function private.claim_queue_item(
  p_worker_id text,
  p_lease_seconds integer
)
returns setof public.queue_items
language sql
security invoker
set search_path = ''
as $$
  update public.queue_items q
  set
    status = 'leased',
    lease_owner = p_worker_id,
    lease_token = gen_random_uuid(),
    execution_id = gen_random_uuid(),
    lease_expires_at = now() + make_interval(secs => p_lease_seconds),
    attempt_count = q.attempt_count + 1,
    updated_at = now()
  where q.id = (
    select candidate.id
    from public.queue_items candidate
    where (
      (candidate.status = 'queued' and candidate.available_at <= now())
      or (
        candidate.status = 'leased'
        and candidate.lease_expires_at <= now()
      )
    )
    order by candidate.available_at, candidate.created_at
    limit 1
    for update skip locked
  )
  returning q.*;
$$;

create function private.transition_execution_run(
  p_queue_item_id uuid,
  p_lease_token uuid,
  p_expected_version integer,
  p_next_status text,
  p_event jsonb
)
returns public.runs
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_claim public.queue_items;
  v_run public.runs;
begin
  select * into v_claim
  from public.queue_items
  where id = p_queue_item_id
  for update;

  if not found
    or v_claim.status <> 'leased'
    or v_claim.lease_token is distinct from p_lease_token
    or v_claim.lease_expires_at is null
    or v_claim.lease_expires_at <= now()
  then
    raise exception 'queue lease lost' using errcode = '55000';
  end if;

  select * into v_run
  from public.runs
  where id = v_claim.run_id and owner_id = v_claim.owner_id
  for update;

  if not found or v_run.version <> p_expected_version then
    raise exception 'run version mismatch' using errcode = '40001';
  end if;

  update public.runs
  set
    status = p_next_status,
    version = version + 1,
    started_at = case
      when p_next_status = 'planning' then coalesce(started_at, now())
      else started_at
    end,
    completed_at = case
      when p_next_status in ('completed', 'failed', 'cancelled') then now()
      else completed_at
    end,
    updated_at = now()
  where id = v_run.id
  returning * into v_run;

  insert into public.run_events (
    owner_id,
    run_id,
    event_type,
    payload
  ) values (
    v_run.owner_id,
    v_run.id,
    coalesce(p_event ->> 'type', 'state_transition'),
    p_event
  );

  return v_run;
end;
$$;

create function private.save_execution_plan(
  p_queue_item_id uuid,
  p_lease_token uuid,
  p_plan jsonb
)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_claim public.queue_items;
  v_step jsonb;
  v_position bigint;
begin
  select * into v_claim
  from public.queue_items
  where id = p_queue_item_id
  for update;

  if not found
    or v_claim.status <> 'leased'
    or v_claim.lease_token is distinct from p_lease_token
    or v_claim.lease_expires_at is null
    or v_claim.lease_expires_at <= now()
  then
    raise exception 'queue lease lost' using errcode = '55000';
  end if;

  if jsonb_typeof(p_plan -> 'steps') is distinct from 'array'
    or jsonb_array_length(p_plan -> 'steps') = 0
  then
    raise exception 'execution plan requires steps' using errcode = '23514';
  end if;

  update public.runs
  set plan = p_plan, updated_at = now()
  where id = v_claim.run_id and owner_id = v_claim.owner_id;

  if not found then
    raise exception 'execution run not found' using errcode = '55000';
  end if;

  delete from public.run_steps
  where run_id = v_claim.run_id and owner_id = v_claim.owner_id;

  for v_step, v_position in
    select value, ordinality
    from jsonb_array_elements(p_plan -> 'steps') with ordinality
  loop
    insert into public.run_steps (
      owner_id,
      run_id,
      assignee_agent_id,
      position,
      kind,
      objective,
      completion_criteria,
      plan_step_key,
      dependency_keys
    ) values (
      v_claim.owner_id,
      v_claim.run_id,
      (v_step ->> 'agentId')::uuid,
      v_position - 1,
      'execution',
      v_step ->> 'objective',
      v_step ->> 'completionCriteria',
      v_step ->> 'id',
      coalesce(
        array(select jsonb_array_elements_text(v_step -> 'dependsOn')),
        '{}'::text[]
      )
    );
  end loop;

  update public.run_steps step
  set dependencies = coalesce((
    select array_agg(dependency.id order by dependency.position)
    from unnest(step.dependency_keys) dependency_key
    join public.run_steps dependency
      on dependency.run_id = step.run_id
      and dependency.plan_step_key = dependency_key
  ), '{}'::uuid[])
  where step.run_id = v_claim.run_id and step.owner_id = v_claim.owner_id;

  insert into public.run_events (owner_id, run_id, event_type, payload)
  values (
    v_claim.owner_id,
    v_claim.run_id,
    'plan_created',
    jsonb_build_object('stepCount', jsonb_array_length(p_plan -> 'steps'))
  );
end;
$$;

create function private.load_execution_recovery(
  p_queue_item_id uuid,
  p_lease_token uuid
)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_claim public.queue_items;
  v_plan jsonb;
begin
  select * into v_claim
  from public.queue_items
  where id = p_queue_item_id
  for update;

  if not found
    or v_claim.status <> 'leased'
    or v_claim.lease_token is distinct from p_lease_token
    or v_claim.lease_expires_at is null
    or v_claim.lease_expires_at <= now()
  then
    raise exception 'queue lease lost' using errcode = '55000';
  end if;

  select plan into v_plan
  from public.runs
  where id = v_claim.run_id and owner_id = v_claim.owner_id;

  if not found or v_plan is null then
    raise exception 'durable recovery state missing' using errcode = '55000';
  end if;

  return jsonb_build_object(
    'plan', v_plan,
    'steps', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'id', plan_step_key,
          'status', status,
          'output', output
        ) order by position
      )
      from public.run_steps
      where run_id = v_claim.run_id and owner_id = v_claim.owner_id
    ), '[]'::jsonb)
  );
end;
$$;

create function private.start_execution_step(
  p_queue_item_id uuid,
  p_lease_token uuid,
  p_plan_step_key text
)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_claim public.queue_items;
  v_step public.run_steps;
begin
  select * into v_claim
  from public.queue_items
  where id = p_queue_item_id
  for update;

  if not found
    or v_claim.status <> 'leased'
    or v_claim.lease_token is distinct from p_lease_token
    or v_claim.lease_expires_at is null
    or v_claim.lease_expires_at <= now()
  then
    raise exception 'queue lease lost' using errcode = '55000';
  end if;

  select * into v_step
  from public.run_steps
  where run_id = v_claim.run_id
    and owner_id = v_claim.owner_id
    and plan_step_key = p_plan_step_key
  for update;

  if not found then
    raise exception 'execution step not found' using errcode = '55000';
  end if;

  update public.run_steps
  set
    status = 'running',
    attempt_count = attempt_count + 1,
    output = null,
    error = null,
    updated_at = now()
  where id = v_step.id;

  insert into public.run_events (
    owner_id,
    run_id,
    step_id,
    event_type,
    payload
  ) values (
    v_claim.owner_id,
    v_claim.run_id,
    v_step.id,
    'step_started',
    jsonb_build_object('stepId', p_plan_step_key)
  );
end;
$$;

create function private.complete_execution_step(
  p_queue_item_id uuid,
  p_lease_token uuid,
  p_plan_step_key text,
  p_output text
)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_claim public.queue_items;
  v_step public.run_steps;
begin
  select * into v_claim
  from public.queue_items
  where id = p_queue_item_id
  for update;

  if not found
    or v_claim.status <> 'leased'
    or v_claim.lease_token is distinct from p_lease_token
    or v_claim.lease_expires_at is null
    or v_claim.lease_expires_at <= now()
  then
    raise exception 'queue lease lost' using errcode = '55000';
  end if;

  if length(btrim(coalesce(p_output, ''))) = 0 then
    raise exception 'completed step output is required' using errcode = '23514';
  end if;

  select * into v_step
  from public.run_steps
  where run_id = v_claim.run_id
    and owner_id = v_claim.owner_id
    and plan_step_key = p_plan_step_key
  for update;

  if not found then
    raise exception 'execution step not found' using errcode = '55000';
  end if;

  update public.run_steps
  set status = 'completed', output = p_output, updated_at = now()
  where id = v_step.id;

  insert into public.run_events (
    owner_id,
    run_id,
    step_id,
    event_type,
    payload
  ) values (
    v_claim.owner_id,
    v_claim.run_id,
    v_step.id,
    'step_completed',
    jsonb_build_object('stepId', p_plan_step_key)
  );
end;
$$;

create function private.save_execution_final_output(
  p_queue_item_id uuid,
  p_lease_token uuid,
  p_output text
)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_claim public.queue_items;
begin
  select * into v_claim
  from public.queue_items
  where id = p_queue_item_id
  for update;

  if not found
    or v_claim.status <> 'leased'
    or v_claim.lease_token is distinct from p_lease_token
    or v_claim.lease_expires_at is null
    or v_claim.lease_expires_at <= now()
  then
    raise exception 'queue lease lost' using errcode = '55000';
  end if;

  if length(btrim(coalesce(p_output, ''))) = 0 then
    raise exception 'final output is required' using errcode = '23514';
  end if;

  update public.runs
  set final_output = p_output, updated_at = now()
  where id = v_claim.run_id and owner_id = v_claim.owner_id;

  if not found then
    raise exception 'execution run not found' using errcode = '55000';
  end if;
end;
$$;

create function private.save_execution_attempt_audit(
  p_queue_item_id uuid,
  p_lease_token uuid,
  p_request_key text,
  p_attempt_index integer,
  p_plan_step_key text,
  p_outcome text,
  p_query_terms text[],
  p_candidate_count integer,
  p_selected_memory_ids uuid[],
  p_rejection_reasons jsonb,
  p_memory_tokens integer,
  p_task_tokens integer,
  p_duration_ms integer,
  p_model text,
  p_request_class text,
  p_input_tokens integer,
  p_cached_input_tokens integer,
  p_output_tokens integer
)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_claim public.queue_items;
  v_step_id uuid;
begin
  select * into v_claim
  from public.queue_items
  where id = p_queue_item_id
  for update;

  if not found
    or v_claim.status <> 'leased'
    or v_claim.lease_token is distinct from p_lease_token
    or v_claim.lease_expires_at is null
    or v_claim.lease_expires_at <= now()
    or v_claim.execution_id is null
  then
    raise exception 'queue lease lost' using errcode = '55000';
  end if;

  if p_plan_step_key is not null then
    select id into v_step_id
    from public.run_steps
    where run_id = v_claim.run_id
      and owner_id = v_claim.owner_id
      and plan_step_key = p_plan_step_key;

    if not found then
      raise exception 'attempt audit step ownership mismatch' using errcode = '42501';
    end if;
  end if;

  insert into public.retrieval_logs (
    owner_id, run_id, step_id, execution_id, request_key, attempt_index, outcome,
    query_terms, candidate_count, selected_memory_ids, rejection_reasons,
    memory_tokens, task_tokens, duration_ms
  ) values (
    v_claim.owner_id, v_claim.run_id, v_step_id, v_claim.execution_id,
    p_request_key, p_attempt_index, p_outcome, p_query_terms,
    p_candidate_count, p_selected_memory_ids, p_rejection_reasons,
    p_memory_tokens, p_task_tokens, p_duration_ms
  ) on conflict (
    owner_id, run_id, execution_id, request_key, attempt_index
  ) do nothing;

  insert into public.usage_records (
    owner_id, run_id, step_id, execution_id, request_key, attempt_index, outcome,
    model, request_class, input_tokens, cached_input_tokens, output_tokens
  ) values (
    v_claim.owner_id, v_claim.run_id, v_step_id, v_claim.execution_id,
    p_request_key, p_attempt_index, p_outcome, p_model, p_request_class,
    p_input_tokens, p_cached_input_tokens, p_output_tokens
  ) on conflict (
    owner_id, run_id, execution_id, request_key, attempt_index
  ) do nothing;
end;
$$;

create function private.complete_queue_item(
  p_queue_item_id uuid,
  p_lease_token uuid
)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_claim public.queue_items;
begin
  select * into v_claim
  from public.queue_items
  where id = p_queue_item_id
  for update;

  if not found
    or v_claim.status <> 'leased'
    or v_claim.lease_token is distinct from p_lease_token
    or v_claim.lease_expires_at is null
    or v_claim.lease_expires_at <= now()
  then
    raise exception 'queue lease lost' using errcode = '55000';
  end if;

  update public.queue_items
  set
    status = 'completed',
    lease_owner = null,
    lease_token = null,
    lease_expires_at = null,
    updated_at = now()
  where id = p_queue_item_id;
end;
$$;

create function private.pause_queue_item(
  p_queue_item_id uuid,
  p_lease_token uuid
)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
begin
  perform private.complete_queue_item(p_queue_item_id, p_lease_token);
end;
$$;

create function private.reschedule_queue_item(
  p_queue_item_id uuid,
  p_lease_token uuid,
  p_available_at timestamptz
)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_claim public.queue_items;
begin
  select * into v_claim
  from public.queue_items
  where id = p_queue_item_id
  for update;

  if not found
    or v_claim.status <> 'leased'
    or v_claim.lease_token is distinct from p_lease_token
    or v_claim.lease_expires_at is null
    or v_claim.lease_expires_at <= now()
  then
    raise exception 'queue lease lost' using errcode = '55000';
  end if;

  update public.queue_items
  set
    status = 'queued',
    available_at = p_available_at,
    lease_owner = null,
    lease_token = null,
    lease_expires_at = null,
    updated_at = now()
  where id = p_queue_item_id;
end;
$$;

create function private.dead_queue_item(
  p_queue_item_id uuid,
  p_lease_token uuid
)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_claim public.queue_items;
begin
  select * into v_claim
  from public.queue_items
  where id = p_queue_item_id
  for update;

  if not found
    or v_claim.status <> 'leased'
    or v_claim.lease_token is distinct from p_lease_token
    or v_claim.lease_expires_at is null
    or v_claim.lease_expires_at <= now()
  then
    raise exception 'queue lease lost' using errcode = '55000';
  end if;

  update public.queue_items
  set
    status = 'dead',
    lease_owner = null,
    lease_token = null,
    lease_expires_at = null,
    updated_at = now()
  where id = p_queue_item_id;
end;
$$;

grant usage on schema private to service_role;
grant select, insert, update, delete on
  public.runs,
  public.run_steps,
  public.run_events,
  public.queue_items,
  public.retrieval_logs,
  public.usage_records
to service_role;
grant usage, select on all sequences in schema public to service_role;

revoke all on function private.claim_queue_item(text, integer)
  from public, anon, authenticated;
revoke all on function private.transition_execution_run(uuid, uuid, integer, text, jsonb)
  from public, anon, authenticated;
revoke all on function private.save_execution_plan(uuid, uuid, jsonb)
  from public, anon, authenticated;
revoke all on function private.load_execution_recovery(uuid, uuid)
  from public, anon, authenticated;
revoke all on function private.start_execution_step(uuid, uuid, text)
  from public, anon, authenticated;
revoke all on function private.complete_execution_step(uuid, uuid, text, text)
  from public, anon, authenticated;
revoke all on function private.save_execution_final_output(uuid, uuid, text)
  from public, anon, authenticated;
revoke all on function private.save_execution_attempt_audit(
  uuid, uuid, text, integer, text, text, text[], integer, uuid[], jsonb,
  integer, integer, integer, text, text, integer, integer, integer
) from public, anon, authenticated;
revoke all on function private.complete_queue_item(uuid, uuid)
  from public, anon, authenticated;
revoke all on function private.pause_queue_item(uuid, uuid)
  from public, anon, authenticated;
revoke all on function private.reschedule_queue_item(uuid, uuid, timestamptz)
  from public, anon, authenticated;
revoke all on function private.dead_queue_item(uuid, uuid)
  from public, anon, authenticated;

grant execute on function private.claim_queue_item(text, integer) to service_role;
grant execute on function private.transition_execution_run(uuid, uuid, integer, text, jsonb)
  to service_role;
grant execute on function private.save_execution_plan(uuid, uuid, jsonb)
  to service_role;
grant execute on function private.load_execution_recovery(uuid, uuid)
  to service_role;
grant execute on function private.start_execution_step(uuid, uuid, text)
  to service_role;
grant execute on function private.complete_execution_step(uuid, uuid, text, text)
  to service_role;
grant execute on function private.save_execution_final_output(uuid, uuid, text)
  to service_role;
grant execute on function private.save_execution_attempt_audit(
  uuid, uuid, text, integer, text, text, text[], integer, uuid[], jsonb,
  integer, integer, integer, text, text, integer, integer, integer
) to service_role;
grant execute on function private.complete_queue_item(uuid, uuid)
  to service_role;
grant execute on function private.pause_queue_item(uuid, uuid)
  to service_role;
grant execute on function private.reschedule_queue_item(uuid, uuid, timestamptz)
  to service_role;
grant execute on function private.dead_queue_item(uuid, uuid)
  to service_role;
