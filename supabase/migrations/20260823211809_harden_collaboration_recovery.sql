-- Rolling-upgrade compatibility and typed collaboration/control race handling.

insert into public.run_messages (
  owner_id, run_id, step_id, message_key, sender_kind, sender_agent_id,
  recipient_agent_ids, message_type, content, summary, metadata
)
select
  step.owner_id,
  step.run_id,
  step.id,
  'step:' || step.plan_step_key || ':legacy-result',
  'agent',
  step.assignee_agent_id,
  '{}'::uuid[],
  'result',
  case
    when length(btrim(step.output)) <= 2000 then btrim(step.output)
    else left(btrim(step.output), 1999) || '…'
  end,
  case
    when length(btrim(step.output)) <= 2000 then btrim(step.output)
    else left(btrim(step.output), 1999) || '…'
  end,
  jsonb_build_object(
    'legacyCompatibility', true,
    'outputTruncated', length(btrim(step.output)) > 2000
  )
from public.run_steps step
where step.status = 'completed'
  and length(btrim(coalesce(step.output, ''))) > 0
  and not exists (
    select 1
    from public.run_messages message
    where message.run_id = step.run_id
      and message.step_id = step.id
      and message.message_type in ('result', 'revision')
  )
on conflict (run_id, message_key) do nothing;

create or replace function private.load_execution_recovery(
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
    or v_claim.lease_expires_at <= statement_timestamp()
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
          'id', step.plan_step_key,
          'durableId', step.id,
          'status', step.status,
          'output', step.output,
          'summary', coalesce((
            select message.summary
            from public.run_messages message
            where message.run_id = step.run_id
              and message.step_id = step.id
              and message.message_type in ('result', 'revision')
              and (
                message.content = step.output
                or message.metadata ->> 'legacyCompatibility' = 'true'
              )
            order by message.sequence desc
            limit 1
          ), case
            when step.status = 'completed'
              and length(btrim(coalesce(step.output, ''))) > 0
            then case
              when length(btrim(step.output)) <= 2000 then btrim(step.output)
              else left(btrim(step.output), 1999) || '…'
            end
            else null
          end)
        ) order by step.position
      )
      from public.run_steps step
      where step.run_id = v_claim.run_id and step.owner_id = v_claim.owner_id
    ), '[]'::jsonb),
    'messages', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'messageKey', message.message_key,
          'stepId', message.step_id,
          'senderKind', message.sender_kind,
          'senderAgentId', message.sender_agent_id,
          'recipientAgentIds', to_jsonb(message.recipient_agent_ids),
          'messageType', message.message_type,
          'content', message.content,
          'summary', message.summary,
          'metadata', message.metadata
        ) order by message.sequence
      )
      from public.run_messages message
      where message.run_id = v_claim.run_id
        and message.owner_id = v_claim.owner_id
    ), '[]'::jsonb)
  );
end;
$$;
create or replace function private.append_execution_message(
  p_queue_item_id uuid, p_lease_token uuid, p_run_id uuid, p_message jsonb
)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_claim public.queue_items;
  v_run public.runs;
  v_message_step_id uuid;
begin
  select * into v_claim from public.queue_items where id = p_queue_item_id for update;
  if not found
    or v_claim.status <> 'leased'
    or v_claim.lease_token is distinct from p_lease_token
    or v_claim.lease_expires_at is null
    or v_claim.lease_expires_at <= statement_timestamp()
  then raise exception 'queue lease lost' using errcode = '55000'; end if;

  select * into v_run from public.runs
  where id = v_claim.run_id and owner_id = v_claim.owner_id for update;
  if not found or v_run.id <> p_run_id then
    raise exception 'execution run not found' using errcode = '55000';
  end if;
  if v_run.status in ('pause_requested', 'cancel_requested') then
    raise exception 'run version mismatch' using errcode = '40001';
  end if;

  if v_run.status not in ('planning', 'ready', 'running', 'synthesizing') then
    raise exception 'execution run is not active' using errcode = '55000';
  end if;
  if jsonb_typeof(p_message) is distinct from 'object' then
    raise exception 'execution message must be an object' using errcode = '23514';
  end if;
  if nullif(p_message ->> 'stepId', '') is not null then
    v_message_step_id := (p_message ->> 'stepId')::uuid;
    if not exists (
      select 1 from public.run_steps
      where id = v_message_step_id and run_id = v_run.id and owner_id = v_run.owner_id
    ) then
      raise exception 'execution message step ownership mismatch' using errcode = '42501';
    end if;
  end if;

  insert into public.run_messages (
    owner_id, run_id, step_id, message_key, sender_kind, sender_agent_id,
    recipient_agent_ids, message_type, content, summary, metadata
  ) values (
    v_run.owner_id, v_run.id, v_message_step_id, p_message ->> 'messageKey',
    p_message ->> 'senderKind', nullif(p_message ->> 'senderAgentId', '')::uuid,
    coalesce(array(select jsonb_array_elements_text(coalesce(p_message -> 'recipientAgentIds', '[]'::jsonb))::uuid), '{}'::uuid[]),
    p_message ->> 'messageType', p_message ->> 'content', p_message ->> 'summary',
    coalesce(p_message -> 'metadata', '{}'::jsonb)
  ) on conflict (run_id, message_key) do nothing;
end;
$$;

create or replace function private.complete_execution_step_with_message(
  p_queue_item_id uuid, p_lease_token uuid, p_run_id uuid, p_step_id uuid,
  p_output text, p_message jsonb
)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_claim public.queue_items;
  v_run public.runs;
  v_step public.run_steps;
  v_existing_message public.run_messages;
begin
  select * into v_claim from public.queue_items where id = p_queue_item_id for update;
  if not found
    or v_claim.status <> 'leased'
    or v_claim.lease_token is distinct from p_lease_token
    or v_claim.lease_expires_at is null
    or v_claim.lease_expires_at <= statement_timestamp()
  then raise exception 'queue lease lost' using errcode = '55000'; end if;

  select * into v_run from public.runs
  where id = v_claim.run_id and owner_id = v_claim.owner_id for update;
  if not found or v_run.id <> p_run_id then
    raise exception 'execution run not found' using errcode = '55000';
  end if;
  if v_run.status in ('pause_requested', 'cancel_requested') then
    raise exception 'run version mismatch' using errcode = '40001';
  end if;

  if v_run.status not in ('planning', 'ready', 'running', 'synthesizing') then
    raise exception 'execution run is not active' using errcode = '55000';
  end if;
  if length(btrim(coalesce(p_output, ''))) = 0 then
    raise exception 'completed step output is required' using errcode = '23514';
  end if;
  if jsonb_typeof(p_message) is distinct from 'object'
    or nullif(p_message ->> 'stepId', '') is distinct from p_step_id::text
    or p_message ->> 'content' is distinct from p_output
  then
    raise exception 'completed step message must identify its step' using errcode = '23514';
  end if;

  select * into v_step from public.run_steps
  where id = p_step_id and run_id = v_run.id and owner_id = v_run.owner_id for update;
  if not found then raise exception 'execution step not found' using errcode = '55000'; end if;

  select * into v_existing_message from public.run_messages
  where run_id = v_run.id and message_key = p_message ->> 'messageKey'
  for update;

  if found then
    if v_existing_message.step_id is distinct from v_step.id
      or v_existing_message.sender_kind is distinct from p_message ->> 'senderKind'
      or v_existing_message.sender_agent_id is distinct from nullif(p_message ->> 'senderAgentId', '')::uuid
      or v_existing_message.recipient_agent_ids is distinct from coalesce(array(select jsonb_array_elements_text(coalesce(p_message -> 'recipientAgentIds', '[]'::jsonb))::uuid), '{}'::uuid[])
      or v_existing_message.message_type is distinct from p_message ->> 'messageType'
      or v_existing_message.content is distinct from p_message ->> 'content'
      or v_existing_message.summary is distinct from p_message ->> 'summary'
      or v_existing_message.metadata is distinct from coalesce(p_message -> 'metadata', '{}'::jsonb)
    then
      raise exception 'completed step retry conflicts' using errcode = '55000';
    end if;

    if v_step.status = 'completed' then
      if v_step.output is not distinct from p_output then return; end if;
      raise exception 'completed step retry conflicts' using errcode = '55000';
    end if;
  else
    if v_step.status = 'completed' then
      if v_step.output is distinct from p_output then
        raise exception 'completed step retry conflicts' using errcode = '55000';
      end if;
      insert into public.run_messages (
        owner_id, run_id, step_id, message_key, sender_kind, sender_agent_id,
        recipient_agent_ids, message_type, content, summary, metadata
      ) values (
        v_run.owner_id, v_run.id, v_step.id, p_message ->> 'messageKey',
        p_message ->> 'senderKind', nullif(p_message ->> 'senderAgentId', '')::uuid,
        coalesce(array(select jsonb_array_elements_text(coalesce(p_message -> 'recipientAgentIds', '[]'::jsonb))::uuid), '{}'::uuid[]),
        p_message ->> 'messageType', p_message ->> 'content', p_message ->> 'summary',
        coalesce(p_message -> 'metadata', '{}'::jsonb)
      );
      return;
    end if;

    insert into public.run_messages (
      owner_id, run_id, step_id, message_key, sender_kind, sender_agent_id,
      recipient_agent_ids, message_type, content, summary, metadata
    ) values (
      v_run.owner_id, v_run.id, v_step.id, p_message ->> 'messageKey',
      p_message ->> 'senderKind', nullif(p_message ->> 'senderAgentId', '')::uuid,
      coalesce(array(select jsonb_array_elements_text(coalesce(p_message -> 'recipientAgentIds', '[]'::jsonb))::uuid), '{}'::uuid[]),
      p_message ->> 'messageType', p_message ->> 'content', p_message ->> 'summary',
      coalesce(p_message -> 'metadata', '{}'::jsonb)
    );
  end if;

  update public.run_steps set status = 'completed', output = p_output, updated_at = now()
  where id = v_step.id;
  insert into public.run_events (owner_id, run_id, step_id, event_type, payload)
  values (v_run.owner_id, v_run.id, v_step.id, 'step_completed',
    jsonb_build_object('stepId', v_step.plan_step_key));
end;
$$;
