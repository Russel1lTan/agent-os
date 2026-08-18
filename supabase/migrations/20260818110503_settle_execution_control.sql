create function private.settle_execution_control(
  p_queue_item_id uuid,
  p_lease_token uuid
)
returns table (
  run_status text,
  run_version integer,
  control_action text
)
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_claim public.queue_items;
  v_run public.runs;
  v_next_status text;
  v_event_type text;
  v_action text;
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

  if not found then
    raise exception 'execution run not found' using errcode = '55000';
  elsif v_run.status = 'pause_requested' then
    v_next_status := 'paused';
    v_event_type := 'run_paused';
    v_action := 'pause';
  elsif v_run.status = 'cancel_requested' then
    v_next_status := 'cancelled';
    v_event_type := 'run_cancelled';
    v_action := 'cancel';
  else
    return;
  end if;

  update public.runs
  set status = v_next_status,
      version = version + 1,
      completed_at = case when v_next_status = 'cancelled' then now() else completed_at end,
      updated_at = now()
  where id = v_run.id
  returning * into v_run;

  insert into public.run_events (owner_id, run_id, event_type, payload)
  values (
    v_run.owner_id,
    v_run.id,
    v_event_type,
    jsonb_build_object('action', v_action, 'status', v_run.status, 'version', v_run.version)
  );

  update public.queue_items
  set status = 'completed',
      lease_owner = null,
      lease_token = null,
      lease_expires_at = null,
      updated_at = now()
  where id = v_claim.id;

  return query select v_run.status::text, v_run.version, v_action;
end;
$$;

revoke all on function private.settle_execution_control(uuid, uuid)
  from public, anon, authenticated;
grant execute on function private.settle_execution_control(uuid, uuid)
  to service_role;
