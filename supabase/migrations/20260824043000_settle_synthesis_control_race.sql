create or replace function private.complete_execution_run_with_message(
  p_queue_item_id uuid, p_lease_token uuid, p_run_id uuid, p_output text,
  p_message jsonb
)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_claim public.queue_items;
  v_run public.runs;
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
  if length(btrim(coalesce(p_output, ''))) = 0 then
    raise exception 'final output is required' using errcode = '23514';
  end if;
  if jsonb_typeof(p_message) is distinct from 'object' then
    raise exception 'execution message must be an object' using errcode = '23514';
  end if;

  select * into v_existing_message from public.run_messages
  where run_id = v_run.id and message_key = p_message ->> 'messageKey'
  for update;

  if v_run.status = 'completed' then
    if v_run.final_output is not distinct from p_output
      and found
      and v_existing_message.step_id is not distinct from nullif(p_message ->> 'stepId', '')::uuid
      and v_existing_message.sender_kind = p_message ->> 'senderKind'
      and v_existing_message.sender_agent_id is not distinct from nullif(p_message ->> 'senderAgentId', '')::uuid
      and v_existing_message.recipient_agent_ids = coalesce(array(select jsonb_array_elements_text(coalesce(p_message -> 'recipientAgentIds', '[]'::jsonb))::uuid), '{}'::uuid[])
      and v_existing_message.message_type = p_message ->> 'messageType'
      and v_existing_message.content = p_message ->> 'content'
      and v_existing_message.summary = p_message ->> 'summary'
      and v_existing_message.metadata = coalesce(p_message -> 'metadata', '{}'::jsonb)
    then return;
    end if;

    raise exception 'completed run retry conflicts' using errcode = '55000';
  end if;

  if v_run.status in ('pause_requested', 'cancel_requested') then
    raise exception 'run version mismatch' using errcode = '40001';
  end if;

  if v_run.status not in ('planning', 'ready', 'running', 'synthesizing') then
    raise exception 'execution run is not active' using errcode = '55000';
  end if;
  if found then
    raise exception 'completed run retry conflicts' using errcode = '55000';
  end if;

  insert into public.run_messages (
    owner_id, run_id, step_id, message_key, sender_kind, sender_agent_id,
    recipient_agent_ids, message_type, content, summary, metadata
  ) values (
    v_run.owner_id, v_run.id, nullif(p_message ->> 'stepId', '')::uuid,
    p_message ->> 'messageKey', p_message ->> 'senderKind',
    nullif(p_message ->> 'senderAgentId', '')::uuid,
    coalesce(array(select jsonb_array_elements_text(coalesce(p_message -> 'recipientAgentIds', '[]'::jsonb))::uuid), '{}'::uuid[]),
    p_message ->> 'messageType', p_message ->> 'content', p_message ->> 'summary',
    coalesce(p_message -> 'metadata', '{}'::jsonb)
  );

  update public.runs set
    status = 'completed',
    final_output = p_output,
    version = version + 1,
    completed_at = coalesce(completed_at, now()),
    updated_at = now()
  where id = v_run.id and owner_id = v_run.owner_id;

  insert into public.run_events (owner_id, run_id, event_type, payload)
  values (v_run.owner_id, v_run.id, 'run_completed', jsonb_build_object('status', 'completed'));
end;
$$;
