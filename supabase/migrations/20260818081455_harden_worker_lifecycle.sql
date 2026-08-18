create function private.renew_queue_item(
  p_queue_item_id uuid,
  p_lease_token uuid,
  p_lease_seconds integer
)
returns timestamptz
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_claim public.queue_items;
begin
  if p_lease_seconds is null or p_lease_seconds not between 5 and 3600 then
    raise exception 'lease duration must be between 5 and 3600 seconds'
      using errcode = '22023';
  end if;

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
    lease_expires_at = now() + make_interval(secs => p_lease_seconds),
    updated_at = now()
  where id = v_claim.id
  returning * into v_claim;

  return v_claim.lease_expires_at;
end;
$$;

create function private.acknowledge_terminal_queue_item(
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

  if not found or v_run.status not in ('completed', 'failed', 'cancelled') then
    raise exception 'execution run is not terminal' using errcode = '55000';
  end if;

  update public.queue_items
  set
    status = case when v_run.status = 'failed' then 'dead' else 'completed' end,
    lease_owner = null,
    lease_token = null,
    lease_expires_at = null,
    updated_at = now()
  where id = v_claim.id;
end;
$$;

create or replace function public.control_run(
  p_run_id uuid,
  p_expected_version integer,
  p_action text
)
returns public.runs
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_owner_id uuid := (select auth.uid());
  v_run public.runs;
  v_status text;
  v_event text;
begin
  if v_owner_id is null then
    raise exception 'authentication required';
  end if;

  select * into v_run
  from public.runs
  where id = p_run_id and owner_id = v_owner_id
  for update;

  if not found then
    raise exception 'run not found';
  end if;
  if v_run.version <> p_expected_version then
    raise exception 'run version mismatch' using errcode = '40001';
  end if;

  if p_action = 'pause'
    and v_run.status in ('planning', 'ready', 'running')
  then
    v_status := 'pause_requested';
    v_event := 'pause_requested';
  elsif p_action = 'cancel' and v_run.status = 'paused' then
    v_status := 'cancelled';
    v_event := 'run_cancelled';
  elsif p_action = 'cancel'
    and v_run.status in ('queued', 'planning', 'ready', 'running')
  then
    v_status := 'cancel_requested';
    v_event := 'cancel_requested';
  elsif p_action = 'resume' and v_run.status = 'paused' then
    v_status := 'queued';
    v_event := 'run_resumed';
  else
    raise exception 'invalid run control';
  end if;

  update public.runs
  set
    status = v_status,
    version = version + 1,
    completed_at = case
      when v_status = 'cancelled' then now()
      else completed_at
    end,
    updated_at = now()
  where id = v_run.id and version = p_expected_version
  returning * into v_run;

  if not found then
    raise exception 'run version mismatch' using errcode = '40001';
  end if;

  insert into public.run_events (owner_id, run_id, event_type, payload)
  values (
    v_owner_id,
    v_run.id,
    v_event,
    jsonb_build_object(
      'action', p_action,
      'status', v_run.status,
      'version', v_run.version
    )
  );

  if p_action = 'resume' then
    insert into public.queue_items (owner_id, run_id, idempotency_key, payload)
    values (
      v_owner_id,
      v_run.id,
      'run:' || v_run.id::text || ':resume:' || v_run.version::text,
      jsonb_build_object('kind', 'run')
    )
    on conflict (idempotency_key) do nothing;
  end if;

  return v_run;
end;
$$;

alter function public.control_run(uuid, integer, text) owner to postgres;

revoke all on function private.renew_queue_item(uuid, uuid, integer)
  from public, anon, authenticated;
revoke all on function private.acknowledge_terminal_queue_item(uuid, uuid)
  from public, anon, authenticated;
revoke all on function public.control_run(uuid, integer, text)
  from public, anon, authenticated;

grant execute on function private.renew_queue_item(uuid, uuid, integer)
  to service_role;
grant execute on function private.acknowledge_terminal_queue_item(uuid, uuid)
  to service_role;
grant execute on function public.control_run(uuid, integer, text)
  to authenticated;
