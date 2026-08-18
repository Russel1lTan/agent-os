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
    v_status := case when v_run.plan is null then 'queued' else 'ready' end;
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
revoke all on function public.control_run(uuid, integer, text)
  from public, anon, authenticated;
grant execute on function public.control_run(uuid, integer, text)
  to authenticated;
