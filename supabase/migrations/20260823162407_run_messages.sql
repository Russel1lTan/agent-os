create table public.run_messages (
  id uuid primary key default gen_random_uuid(),
  sequence bigint generated always as identity unique,
  owner_id uuid not null references auth.users(id) on delete cascade,
  run_id uuid not null,
  step_id uuid references public.run_steps(id) on delete set null,
  message_key text not null check (length(btrim(message_key)) between 1 and 200),
  sender_kind text not null check (sender_kind in ('coordinator', 'agent', 'system')),
  sender_agent_id uuid,
  recipient_agent_ids uuid[] not null default '{}',
  message_type text not null check (message_type in (
    'planning', 'delegation', 'result', 'review', 'revision', 'handoff', 'synthesis', 'final'
  )),
  content text not null check (length(btrim(content)) between 1 and 100000),
  summary text not null check (length(btrim(summary)) between 1 and 2000),
  metadata jsonb not null default '{}'::jsonb check (jsonb_typeof(metadata) = 'object'),
  created_at timestamptz not null default now(),
  constraint run_messages_run_owner_fkey foreign key (owner_id, run_id)
    references public.runs(owner_id, id) on delete cascade,
  constraint run_messages_sender_agent_owner_fkey foreign key (owner_id, sender_agent_id)
    references public.agents(owner_id, id),
  constraint run_messages_sender_shape_check check (
    (sender_kind = 'system' and sender_agent_id is null)
    or (sender_kind in ('coordinator', 'agent') and sender_agent_id is not null)
  ),
  constraint run_messages_run_message_key_key unique (run_id, message_key)
);

create index run_messages_owner_run_sequence_idx
  on public.run_messages(owner_id, run_id, sequence);
create index run_messages_step_id_idx on public.run_messages(step_id);
create index run_messages_sender_agent_id_idx on public.run_messages(sender_agent_id);

create function private.prevent_run_message_mutation()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  raise exception 'run messages are append-only' using errcode = '55000';
end;
$$;

create trigger run_messages_append_only
before update or delete on public.run_messages
for each row execute function private.prevent_run_message_mutation();

alter table public.run_messages enable row level security;
create policy run_messages_select_own on public.run_messages
for select to authenticated
using ((select auth.uid()) = owner_id);

revoke all on table public.run_messages from public, anon, authenticated;
grant select on table public.run_messages to authenticated;
grant select, insert on table public.run_messages to service_role;
grant usage, select on sequence public.run_messages_sequence_seq to service_role;

alter table public.usage_records
  drop constraint if exists usage_records_request_class_check,
  add constraint usage_records_request_class_check
    check (request_class in ('planning', 'execution', 'review', 'synthesis', 'repair'));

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
          'summary', (
            select message.summary
            from public.run_messages message
            where message.run_id = step.run_id
              and message.step_id = step.id
              and message.content = step.output
              and message.message_type in ('result', 'revision')
            order by message.sequence desc
            limit 1
          )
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

create function private.append_execution_message(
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

create function private.complete_execution_step_with_message(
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

create function private.complete_execution_run_with_message(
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

revoke all on function private.prevent_run_message_mutation() from public, anon, authenticated;
revoke all on function private.append_execution_message(uuid, uuid, uuid, jsonb)
  from public, anon, authenticated;
revoke all on function private.complete_execution_step_with_message(uuid, uuid, uuid, uuid, text, jsonb)
  from public, anon, authenticated;
revoke all on function private.complete_execution_run_with_message(uuid, uuid, uuid, text, jsonb)
  from public, anon, authenticated;
grant execute on function private.append_execution_message(uuid, uuid, uuid, jsonb)
  to service_role;
grant execute on function private.complete_execution_step_with_message(uuid, uuid, uuid, uuid, text, jsonb)
  to service_role;
grant execute on function private.complete_execution_run_with_message(uuid, uuid, uuid, text, jsonb)
  to service_role;

do $$
begin
  if not exists (
    select 1 from pg_publication_rel publication_relation
    join pg_publication publication on publication.oid = publication_relation.prpubid
    where publication.pubname = 'supabase_realtime'
      and publication_relation.prrelid = 'public.run_messages'::regclass
  ) then
    alter publication supabase_realtime add table public.run_messages;
  end if;
end;
$$;