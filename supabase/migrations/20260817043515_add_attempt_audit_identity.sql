alter table public.retrieval_logs
  add column request_key text,
  add column attempt_index integer,
  add column outcome text;

update public.retrieval_logs
set request_key = 'legacy:' || id::text,
    attempt_index = 0,
    outcome = 'succeeded'
where request_key is null;

alter table public.retrieval_logs
  alter column request_key set not null,
  alter column attempt_index set not null,
  alter column outcome set not null,
  add constraint retrieval_logs_attempt_index_check check (attempt_index >= 0),
  add constraint retrieval_logs_outcome_check check (outcome in ('succeeded', 'schema_invalid', 'policy', 'provider_error')),
  add constraint retrieval_logs_attempt_identity_key unique (owner_id, run_id, request_key, attempt_index);

alter table public.usage_records
  add column request_key text,
  add column attempt_index integer,
  add column outcome text;

update public.usage_records
set request_key = 'legacy:' || id::text,
    attempt_index = 0,
    outcome = 'succeeded'
where request_key is null;

alter table public.usage_records
  alter column request_key set not null,
  alter column attempt_index set not null,
  alter column outcome set not null,
  add constraint usage_records_attempt_index_check check (attempt_index >= 0),
  add constraint usage_records_outcome_check check (outcome in ('succeeded', 'schema_invalid', 'policy', 'provider_error')),
  add constraint usage_records_attempt_identity_key unique (owner_id, run_id, request_key, attempt_index);

create function private.save_attempt_audit(
  p_owner_id uuid,
  p_run_id uuid,
  p_request_key text,
  p_attempt_index integer,
  p_step_id uuid,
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
set search_path = ''
as $$
begin
  if not exists (
    select 1 from public.runs
    where id = p_run_id and owner_id = p_owner_id
  ) then
    raise exception 'attempt audit run ownership mismatch' using errcode = '42501';
  end if;

  if p_step_id is not null and not exists (
    select 1 from public.run_steps
    where id = p_step_id and run_id = p_run_id and owner_id = p_owner_id
  ) then
    raise exception 'attempt audit step ownership mismatch' using errcode = '42501';
  end if;

  insert into public.retrieval_logs (
    owner_id, run_id, step_id, request_key, attempt_index, outcome,
    query_terms, candidate_count, selected_memory_ids, rejection_reasons,
    memory_tokens, task_tokens, duration_ms
  ) values (
    p_owner_id, p_run_id, p_step_id, p_request_key, p_attempt_index, p_outcome,
    p_query_terms, p_candidate_count, p_selected_memory_ids, p_rejection_reasons,
    p_memory_tokens, p_task_tokens, p_duration_ms
  ) on conflict (owner_id, run_id, request_key, attempt_index) do nothing;

  insert into public.usage_records (
    owner_id, run_id, step_id, request_key, attempt_index, outcome,
    model, request_class, input_tokens, cached_input_tokens, output_tokens
  ) values (
    p_owner_id, p_run_id, p_step_id, p_request_key, p_attempt_index, p_outcome,
    p_model, p_request_class, p_input_tokens, p_cached_input_tokens, p_output_tokens
  ) on conflict (owner_id, run_id, request_key, attempt_index) do nothing;
end;
$$;

revoke all on function private.save_attempt_audit(
  uuid, uuid, text, integer, uuid, text, text[], integer, uuid[], jsonb,
  integer, integer, integer, text, text, integer, integer, integer
) from public, anon, authenticated;

grant execute on function private.save_attempt_audit(
  uuid, uuid, text, integer, uuid, text, text[], integer, uuid[], jsonb,
  integer, integer, integer, text, text, integer, integer, integer
) to service_role;
