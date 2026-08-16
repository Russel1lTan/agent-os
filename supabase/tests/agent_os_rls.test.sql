begin;

create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;

select plan(4);

insert into auth.users (id, email)
values
  ('10000000-0000-4000-8000-000000000001', 'owner-one@example.com'),
  ('10000000-0000-4000-8000-000000000002', 'owner-two@example.com');

insert into public.profiles (id, display_name)
values
  ('10000000-0000-4000-8000-000000000001', 'Owner One'),
  ('10000000-0000-4000-8000-000000000002', 'Owner Two');

insert into public.agents (
  id,
  owner_id,
  name,
  description,
  system_prompt,
  model_config,
  memory_policy
)
values (
  '20000000-0000-4000-8000-000000000001',
  '10000000-0000-4000-8000-000000000001',
  'Owner One Agent',
  'Private agent',
  'Act privately.',
  '{"provider":"openai","model":"gpt-5","temperature":0.2,"maxOutputTokens":2000}',
  '{"allowedScopes":["global","agent","team"],"budgetPercent":15}'
);

set local role authenticated;
select set_config(
  'request.jwt.claim.sub',
  '10000000-0000-4000-8000-000000000001',
  true
);

select results_eq(
  'select count(*) from public.agents',
  array[1::bigint],
  'the owner can read their agent'
);

select set_config(
  'request.jwt.claim.sub',
  '10000000-0000-4000-8000-000000000002',
  true
);

select results_eq(
  'select count(*) from public.agents',
  array[0::bigint],
  'another owner cannot read the agent'
);

select results_eq(
  $$
    update public.agents
    set name = 'Hijacked'
    where id = '20000000-0000-4000-8000-000000000001'
    returning id
  $$,
  $$select null::uuid where false$$,
  'another owner cannot update the agent'
);

select throws_ok(
  $$
    insert into public.agents (
      id,
      owner_id,
      name,
      description,
      system_prompt,
      model_config,
      memory_policy
    )
    values (
      '20000000-0000-4000-8000-000000000002',
      '10000000-0000-4000-8000-000000000001',
      'Forged Agent',
      'Invalid ownership',
      'Act incorrectly.',
      '{"provider":"openai","model":"gpt-5","temperature":0.2,"maxOutputTokens":2000}',
      '{"allowedScopes":["global","agent","team"],"budgetPercent":15}'
    )
  $$,
  '42501',
  null,
  'another owner cannot insert for the first owner'
);

select * from finish();
rollback;

