create function private.complete_queue_item(
  p_queue_item_id uuid,
  p_worker_id text
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  claimed_item public.queue_items;
begin
  select *
  into claimed_item
  from public.queue_items
  where id = p_queue_item_id
  for update;

  if not found
    or claimed_item.status <> 'leased'
    or claimed_item.lease_owner is distinct from p_worker_id
    or claimed_item.lease_expires_at is null
    or claimed_item.lease_expires_at <= now()
  then
    raise exception 'queue lease lost' using errcode = '55000';
  end if;

  update public.queue_items
  set
    status = 'completed',
    lease_owner = null,
    lease_expires_at = null,
    updated_at = now()
  where id = p_queue_item_id;
end;
$$;

create function private.reschedule_queue_item(
  p_queue_item_id uuid,
  p_worker_id text,
  p_available_at timestamptz
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  claimed_item public.queue_items;
begin
  select *
  into claimed_item
  from public.queue_items
  where id = p_queue_item_id
  for update;

  if not found
    or claimed_item.status <> 'leased'
    or claimed_item.lease_owner is distinct from p_worker_id
    or claimed_item.lease_expires_at is null
    or claimed_item.lease_expires_at <= now()
  then
    raise exception 'queue lease lost' using errcode = '55000';
  end if;

  update public.queue_items
  set
    status = 'queued',
    available_at = p_available_at,
    lease_owner = null,
    lease_expires_at = null,
    updated_at = now()
  where id = p_queue_item_id;
end;
$$;

create function private.dead_queue_item(
  p_queue_item_id uuid,
  p_worker_id text
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  claimed_item public.queue_items;
begin
  select *
  into claimed_item
  from public.queue_items
  where id = p_queue_item_id
  for update;

  if not found
    or claimed_item.status <> 'leased'
    or claimed_item.lease_owner is distinct from p_worker_id
    or claimed_item.lease_expires_at is null
    or claimed_item.lease_expires_at <= now()
  then
    raise exception 'queue lease lost' using errcode = '55000';
  end if;

  update public.queue_items
  set
    status = 'dead',
    lease_owner = null,
    lease_expires_at = null,
    updated_at = now()
  where id = p_queue_item_id;
end;
$$;

revoke all on function private.complete_queue_item(uuid, text)
  from public, anon, authenticated;
revoke all on function private.reschedule_queue_item(uuid, text, timestamptz)
  from public, anon, authenticated;
revoke all on function private.dead_queue_item(uuid, text)
  from public, anon, authenticated;
grant execute on function private.complete_queue_item(uuid, text) to service_role;
grant execute on function private.reschedule_queue_item(uuid, text, timestamptz)
  to service_role;
grant execute on function private.dead_queue_item(uuid, text) to service_role;
