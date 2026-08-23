# Agent OS Release Blockers Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Close the five remaining Important Agent OS MVP release blockers with fail-closed model parameters, atomic control settlement, authoritative cancellable leases, leak-free polling, and terminal-safe queue disposition.

**Architecture:** Keep OpenAI calls outside transactions and preserve the existing fenced Supabase queue. Move pause/cancel settlement into one private worker RPC, make PostgreSQL return authoritative lease duration, propagate cancellation through the persistence port, and make exhausted handling return an explicit queue disposition.

**Tech Stack:** Node.js 24, TypeScript 5, Vitest, postgres.js, Supabase CLI/PostgreSQL/pgTAP, OpenAI Responses API adapter.

**Spec:** `docs/superpowers/specs/2026-08-18-agent-os-release-blockers-design.md`

## Global Constraints

- OpenAI remains the only model provider; model identifiers remain user-defined data.
- Only explicitly recognized GPT-4.1/GPT-4o text models receive `temperature`; every unknown model fails closed by omitting it.
- Worker mutations remain fenced by queue item ID plus opaque lease token.
- Any transaction touching queue and Run rows locks queue first, then the owner-matched Run.
- New worker functions remain in `private`, use `SECURITY INVOKER`, use `search_path = ''`, and grant execution only to `service_role`.
- No live OpenAI request is permitted.
- Per user direction, execute only the six focused verification groups. Do not run the complete TypeScript suite, complete pgTAP suite, production builds, or Chrome E2E.

---

### Task 1: Fail-Closed OpenAI Temperature Capability

**Files:**

- Modify: `packages/model-runtime/src/openai-runtime.test.ts`
- Modify: `packages/model-runtime/src/openai-runtime.ts`

**Interfaces:**

- Consumes: `GenerateRequest.temperature?: number` and `GenerateRequest.model: string`.
- Produces: `supportsTemperature(model: string): boolean` whose default for unknown identifiers is `false`.

- [ ] **Step 1: Write the failing parameter-matrix test**

Add a table-driven test that exercises the real request body. The production mutation it catches is replacing the positive allowlist with a negative reasoning-model check that lets a new model through.

```ts
it.each([
  ["gpt-4.1", true],
  ["gpt-4.1-mini-2025-04-14", true],
  ["gpt-4o", true],
  ["gpt-4o-mini-2024-07-18", true],
  ["gpt-5.6", false],
  ["gpt-5.6-sol", false],
  ["gpt-5.3-codex", false],
  ["o4-mini", false],
  ["future-openai-model", false],
] as const)(
  "applies fail-closed temperature capability for %s",
  async (model, supported) => {
    const client = new ScriptedClient([
      response(JSON.stringify({ answer: "Bounded" })),
    ]);

    await new OpenAIRuntime(client).generate({
      purpose: "execution",
      model,
      temperature: 0.35,
      maxOutputTokens: 777,
      messages: [],
      schema: ResultSchema,
    });

    expect(client.requests[0]?.body).toMatchObject({ max_output_tokens: 777 });
    if (supported) {
      expect(client.requests[0]?.body).toMatchObject({ temperature: 0.35 });
    } else {
      expect(client.requests[0]?.body).not.toHaveProperty("temperature");
    }
  },
);
```

- [ ] **Step 2: Run the matrix and confirm RED**

Run:

```powershell
npm test -- --run packages/model-runtime/src/openai-runtime.test.ts -t "fail-closed temperature capability"
```

Expected: FAIL for at least `gpt-5.6`, `gpt-5.6-sol`, `gpt-5.3-codex`, or the unknown identifier because the current negative regex sends `temperature`.

- [ ] **Step 3: Replace the negative regex with a positive allowlist**

Use one anchored expression that recognizes only the approved aliases and optional dated snapshots:

```ts
const TEMPERATURE_CAPABLE_MODEL =
  /^(?:gpt-4\.1(?:-(?:mini|nano))?|gpt-4o(?:-mini)?)(?:-\d{4}-\d{2}-\d{2})?$/u;

function supportsTemperature(model: string): boolean {
  return TEMPERATURE_CAPABLE_MODEL.test(model.toLocaleLowerCase());
}
```

Do not add a fallback based on `gpt-`, `chat`, `mini`, `pro`, or absence of `reasoning`; those recreate the fail-open behavior.

- [ ] **Step 4: Run the focused matrix and confirm GREEN**

Run the Step 2 command. Expected: PASS, with output caps still present in every row.

- [ ] **Step 5: Commit the model fix**

```powershell
git add -- packages/model-runtime/src/openai-runtime.ts packages/model-runtime/src/openai-runtime.test.ts
git commit -m "fix: fail closed on model sampling capability"
```

---

### Task 2: Leak-Free Worker Poll Delay

**Files:**

- Modify: `apps/worker/src/main.test.ts`
- Modify: `apps/worker/src/main.ts`

**Interfaces:**

- Consumes: `runWorkerLoop({ signal, pollMinMs, pollMaxMs, iteration })`.
- Produces: a polling delay that owns at most one abort listener while active and zero after resolving.

- [ ] **Step 1: Write the failing listener-lifecycle test**

Import `getEventListeners` from `node:events`. Exercise `runWorkerLoop` with its real default wait, fake timers, and repeated idle iterations. The production mutation it catches is omitting listener removal from the normal timeout path.

```ts
it("removes each completed poll-delay abort listener", async () => {
  vi.useFakeTimers();
  const controller = new AbortController();
  const iteration = vi.fn(async () => ({ status: "idle" as const }));
  const loop = runWorkerLoop({
    signal: controller.signal,
    pollMinMs: 100,
    pollMaxMs: 100,
    iteration,
  });

  await vi.advanceTimersByTimeAsync(350);
  expect(iteration.mock.calls.length).toBeGreaterThanOrEqual(4);
  expect(getEventListeners(controller.signal, "abort")).toHaveLength(1);

  controller.abort();
  await loop;
  expect(getEventListeners(controller.signal, "abort")).toHaveLength(0);
  vi.useRealTimers();
});
```

Move `vi.useRealTimers()` to an existing or new `afterEach` so timer restoration also happens when an assertion fails.

- [ ] **Step 2: Run the listener test and confirm RED**

```powershell
npm test -- --run apps/worker/src/main.test.ts -t "completed poll-delay abort listener"
```

Expected: FAIL because completed delays leave several once-listeners attached until abort.

- [ ] **Step 3: Give the delay one idempotent completion path**

Replace the anonymous abort callback with a named handler and shared completion closure:

```ts
await new Promise<void>((resolveWait) => {
  let settled = false;
  let timer: ReturnType<typeof setTimeout>;
  const finish = () => {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    signal.removeEventListener("abort", onAbort);
    resolveWait();
  };
  const onAbort = () => finish();
  timer = setTimeout(finish, delayMs);
  signal.addEventListener("abort", onAbort, { once: true });
});
```

- [ ] **Step 4: Run the focused listener test and confirm GREEN**

Run the Step 2 command. Expected: PASS with one active listener during the current wait and zero after shutdown.

- [ ] **Step 5: Commit the polling fix**

```powershell
git add -- apps/worker/src/main.ts apps/worker/src/main.test.ts
git commit -m "fix: release worker poll listeners"
```

---

### Task 3: Authoritative Lease Windows and Cancellable Renewal

**Files:**

- Modify: `packages/persistence/src/ports.ts`
- Modify: `packages/persistence/src/supabase/sql-executor.ts`
- Modify: `packages/persistence/src/supabase/queue-repository.ts`
- Modify: `packages/persistence/src/supabase/queue-repository.test.ts`
- Modify: `apps/worker/src/recovery.ts`
- Modify: `apps/worker/src/recovery.test.ts`
- Modify: `apps/worker/src/main.test.ts`
- Modify: `apps/worker/src/execute-run.test.ts`
- Modify: `apps/worker/src/memory-context.test.ts`
- Modify: `apps/worker/src/control-race.integration.test.ts`
- Modify: `apps/web/src/lib/run-data.ts`

**Interfaces:**

- Produces: `LeaseWindow = { expiresAt: string; remainingMs: number }`.
- Changes: `QueueItem` gains required `leaseRemainingMs: number`.
- Changes: `QueueRepository.renew(id, token, seconds, signal?): Promise<LeaseWindow>`.
- Changes: `SqlExecutor.query(text, parameters?, { signal }?): Promise<readonly T[]>`.

- [ ] **Step 1: Write failing repository contract tests**

Update the claimed-row fixture with `lease_remaining_ms: 59_800`. Assert that `claim` returns `leaseRemainingMs: 59_800`. Change the renewal fixture to return both fields and assert the caller signal is forwarded through the third executor argument:

```ts
const controller = new AbortController();
executor.results.push([
  {
    lease_expires_at: "2026-08-17T01:02:00.000Z",
    lease_remaining_ms: 59_700,
  },
]);

await expect(
  repository.renew(
    CLAIMED_ROW.id,
    CLAIMED_ROW.lease_token,
    60,
    controller.signal,
  ),
).resolves.toEqual({
  expiresAt: "2026-08-17T01:02:00.000Z",
  remainingMs: 59_700,
});
expect(executor.queries.at(-1)?.options?.signal).toBe(controller.signal);
```

Extend the test executor's recorded query shape with `options?: SqlQueryOptions` rather than asserting on a mock function call.

- [ ] **Step 2: Write the failing hung-renewal test**

Give `QUEUE_ITEM` a literal `leaseRemainingMs: 30_000`. Override `renew` with a promise that rejects only when its signal aborts, and record that abort:

```ts
let renewalAborted = false;
queue.renew = async (_id, _token, _seconds, signal) =>
  await new Promise<never>((_resolve, reject) => {
    signal?.addEventListener(
      "abort",
      () => {
        renewalAborted = true;
        reject(signal.reason);
      },
      { once: true },
    );
  });
```

Advance fake timers by 24,000 ms. Expect `lease_lost`, `renewalAborted === true`, and no completed/dead queue mutation. The production mutation it catches is scheduling at the exact expiry or failing to abort a pending renewal.

- [ ] **Step 3: Run the repository and heartbeat tests and confirm RED**

```powershell
npm test -- --run packages/persistence/src/supabase/queue-repository.test.ts apps/worker/src/recovery.test.ts -t "authoritative|hung renewal|before.*expiry"
```

Expected: FAIL because the current port returns only a timestamp, uses the Worker clock, and does not pass a signal to renewal.

- [ ] **Step 4: Implement the lease window contracts**

Add these persistence types:

```ts
export type LeaseWindow = Readonly<{
  expiresAt: string;
  remainingMs: number;
}>;

export type SqlQueryOptions = Readonly<{ signal?: AbortSignal }>;
```

Add `leaseRemainingMs` to every literal typed as or passed as a persistence `QueueItem` in worker tests, persistence tests, and the demo queue item in `apps/web/src/lib/run-data.ts`. Do not modify `HealthQueueItem`, whose timestamp-only shape is an independent UI read model. Use a positive literal matching each fixture's lease duration; do not derive expected values with production helpers.

Change the claim query to calculate duration on the PostgreSQL clock:

```sql
select
  claimed.*,
  greatest(
    0,
    floor(extract(epoch from (claimed.lease_expires_at - clock_timestamp())) * 1000)
  )::integer as lease_remaining_ms
from private.claim_queue_item($1, $2) claimed
```

Change renewal to:

```sql
with renewed as (
  select private.renew_queue_item($1, $2, $3) as lease_expires_at
)
select
  lease_expires_at,
  greatest(
    0,
    floor(extract(epoch from (lease_expires_at - clock_timestamp())) * 1000)
  )::integer as lease_remaining_ms
from renewed
```

Map both queries to `LeaseWindow` and reject missing, non-finite, or negative duration data as an invalid database response.

- [ ] **Step 5: Make postgres.js queries cancellation-aware**

In `createPostgresExecutor`, reject a pre-aborted signal before starting. Retain the pending postgres.js query so its documented `.cancel()` method can be called:

```ts
const pending = sql.unsafe<T[]>(text, [
  ...parameters,
] as postgres.ParameterOrJSON<never>[]);
const onAbort = () => pending.cancel();
options.signal?.addEventListener("abort", onAbort, { once: true });
try {
  return await pending;
} finally {
  options.signal?.removeEventListener("abort", onAbort);
}
```

Pass `{ signal }` from `SupabaseQueueRepository.renew`. Keep the option optional so existing repositories need no call-site changes.

- [ ] **Step 6: Schedule deadline from DB duration with a safety margin**

Remove the Worker-clock subtraction. Use:

```ts
function safetyDeadlineMs(remainingMs: number): number {
  if (remainingMs <= 0) return 0;
  const marginMs = Math.max(1, Math.min(5_000, Math.floor(remainingMs / 5)));
  return Math.max(0, remainingMs - marginMs);
}
```

Schedule the initial deadline from `item.leaseRemainingMs`. Give the renewal its own `AbortController`; combine shutdown/deadline by aborting that controller from `abortExecution`. Pass its signal to `queue.renew`, replace the deadline from the returned `remainingMs`, and ensure successful execution also aborts/cleans the renewal before returning.

- [ ] **Step 7: Run the focused lease verification and confirm GREEN**

Run the Step 3 command. Also run the existing completed-step recovery assertions only:

```powershell
npm test -- --run apps/worker/src/recovery.test.ts apps/worker/src/execute-run.test.ts -t "reuses completed steps|partial output|hung renewal|before.*deadline|reclaimed"
```

Expected: PASS; no live database or OpenAI call is made in these unit tests.

- [ ] **Step 8: Commit the lease fix**

```powershell
git add -- packages/persistence/src apps/worker/src apps/web/src/lib/run-data.ts
git commit -m "fix: use cancellable authoritative leases"
```

---

### Task 4: Atomic Pause and Cancel Settlement

**Files:**

- Create via Supabase CLI: the timestamped migration whose basename ends in `_settle_execution_control.sql`
- Modify: `supabase/tests/queue_leasing.test.sql`
- Modify: `apps/worker/src/supabase-execution-store.ts`
- Modify: `apps/worker/src/supabase-execution-store.test.ts`
- Modify: `apps/worker/src/execute-run.ts`
- Modify: `apps/worker/src/execute-run.test.ts`
- Modify: `apps/worker/src/control-race.integration.test.ts`

**Interfaces:**

- Produces SQL: `private.settle_execution_control(uuid, uuid)`.
- Produces TypeScript: `settleRequestedControl(fence): Promise<{ action: "pause" | "cancel"; state: RunState } | null>`.
- Removes from `ExecuteRunStore`: `getRequestedControl` and `pauseQueueItem`.

- [ ] **Step 1: Create the migration file using the CLI**

The CLI contract has already been checked with `npx supabase migration new --help`. Run:

```powershell
npx supabase migration new settle_execution_control
```

Do not invent the timestamped migration filename.

- [ ] **Step 2: Write failing store and real-race tests**

First add a store test expecting one call to:

```sql
select * from private.settle_execution_control($1, $2)
```

with only the fence values, returning either no row or `{ run_status, run_version, control_action }`.

Upgrade `control-race.integration.test.ts` so the control connection commits `pause_requested` while the model is gated. Install a test-only queue-update trigger that raises on the first `completed` update. After releasing the model:

```ts
await workerExecutor.query(`
  create or replace function public.agent_os_test_fail_control_settlement()
  returns trigger
  language plpgsql
  as $trigger$
  begin
    if new.id = '${QUEUE_ID}'::uuid and new.status = 'completed' then
      raise exception 'forced queue settlement failure';
    end if;
    return new;
  end;
  $trigger$;
  create trigger agent_os_test_fail_control_settlement
  before update on public.queue_items
  for each row execute function public.agent_os_test_fail_control_settlement();
`);
```

Add cleanup that executes both statements even after a failed assertion:

```ts
await workerExecutor.query(`
  drop trigger if exists agent_os_test_fail_control_settlement
    on public.queue_items;
  drop function if exists public.agent_os_test_fail_control_settlement();
`);
```

Define read helpers with literal SQL, for example:

```ts
const readRunStatus = async () =>
  (
    await workerExecutor.query<{ status: string }>(
      "select status from public.runs where id = $1",
      [RUN_ID],
    )
  )[0]?.status;
const readQueueStatus = async () =>
  (
    await workerExecutor.query<{ status: string }>(
      "select status from public.queue_items where id = $1",
      [QUEUE_ID],
    )
  )[0]?.status;
const countRunPausedEvents = async () =>
  Number(
    (
      await workerExecutor.query<{ count: string }>(
        "select count(*)::text as count from public.run_events where run_id = $1 and event_type = 'run_paused'",
        [RUN_ID],
      )
    )[0]?.count ?? "0",
  );
```

```ts
await expect(execution).rejects.toThrow(/forced queue settlement failure/u);
await expect(readRunStatus()).resolves.toBe("pause_requested");
await expect(readQueueStatus()).resolves.toBe("leased");
await expect(countRunPausedEvents()).resolves.toBe(0);
```

Drop the trigger, execute the same claimed item again, and assert:

```ts
await expect(secondExecution).resolves.toBeUndefined();
await expect(readRunStatus()).resolves.toBe("paused");
await expect(readQueueStatus()).resolves.toBe("completed");
await expect(readLeaseMetadata()).resolves.toEqual({
  leaseOwner: null,
  leaseToken: null,
  leaseExpiresAt: null,
});
await expect(countRunPausedEvents()).resolves.toBe(1);
```

The production mutation it catches is splitting Run transition and queue completion into separate transactions.

- [ ] **Step 3: Run the focused tests and confirm RED**

Apply the current migration set if needed, then run only the relevant tests:

```powershell
npm test -- --run apps/worker/src/supabase-execution-store.test.ts -t "settles requested control"
$env:AGENT_OS_TEST_DATABASE_URL='postgresql://postgres:postgres@127.0.0.1:54322/postgres'
npm test -- --run apps/worker/src/control-race.integration.test.ts -t "atomic pause settlement"
```

Expected: store test fails because the method/RPC is absent; the real race fails because the old two-transaction path leaves `paused + leased` after the forced queue-update error.

- [ ] **Step 4: Implement the private atomic RPC**

Put the following behavior in the generated migration. Use output column names that do not collide with table columns:

```sql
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
```

- [ ] **Step 5: Add focused pgTAP privilege assertions**

Increase `select plan(20)` to `select plan(24)` and add four `has_function_privilege` assertions proving `service_role` can execute while `authenticated`, `anon`, and `public` cannot. Do not run the whole pgTAP directory.

- [ ] **Step 6: Wire the atomic store method into execution**

Map the RPC result to:

```ts
{
  action: row.control_action,
  state: { status: row.run_status, version: row.run_version },
}
```

Return `null` for no row. Translate SQLSTATE `55000` through the existing queue-lease translator. Replace `stopIfRequested` with one `settleRequestedControl` call; remove the separate transition, pause, and queue-complete operations from that helper. Keep normal run transitions unchanged.

- [ ] **Step 7: Apply and run only the focused database/control verification**

```powershell
npx supabase db reset
npx supabase test db supabase/tests/queue_leasing.test.sql
$env:AGENT_OS_TEST_DATABASE_URL='postgresql://postgres:postgres@127.0.0.1:54322/postgres'
npm test -- --run apps/worker/src/control-race.integration.test.ts apps/worker/src/supabase-execution-store.test.ts -t "atomic pause settlement|settles requested control"
```

Expected: the 24 focused pgTAP assertions pass; the forced first settlement rolls back both records; the second settlement ends with one paused event and no leased orphan.

- [ ] **Step 8: Commit the atomic-control fix**

```powershell
git add -- supabase/migrations supabase/tests/queue_leasing.test.sql apps/worker/src/execute-run.ts apps/worker/src/execute-run.test.ts apps/worker/src/supabase-execution-store.ts apps/worker/src/supabase-execution-store.test.ts apps/worker/src/control-race.integration.test.ts
git commit -m "fix: settle worker controls atomically"
```

---

### Task 5: Terminal-Safe Exhaustion and Reclaim

**Files:**

- Create: `apps/worker/src/exhaustion.ts`
- Create: `apps/worker/src/exhaustion.test.ts`
- Modify: `apps/worker/src/recovery.ts`
- Modify: `apps/worker/src/recovery.test.ts`
- Modify: `apps/worker/src/main.ts`
- Modify: `apps/worker/src/main.test.ts`

**Interfaces:**

- Produces: `ExhaustedDisposition = "dead" | "handled"`.
- Changes: `WorkerIterationDependencies.onExhausted(item, error): Promise<ExhaustedDisposition>`.
- Produces: `handleExhaustedRun(store, item, error): Promise<ExhaustedDisposition>`.
- Consumes only `Pick<ExecuteRunStore, "findRun" | "transition" | "acknowledgeTerminalQueueItem">`, keeping the handler independently testable without a full execution-store double.
- Adds result: `{ status: "acknowledged"; queueItemId: string }` when exhausted handling has already settled terminal queue work.

- [ ] **Step 1: Write failing recovery disposition tests**

Add one test where `execute` throws a non-retryable error and `onExhausted` returns `handled`. Assert `queue.deadItems` remains empty and the iteration result is `acknowledged`.

Add a second test where terminal acknowledgement throws a transient non-lease error. Assert the iteration rejects and `queue.deadItems` remains empty. Then reclaim the same logical item with a fresh queue fixture whose terminal acknowledgement succeeds; assert the second iteration returns `acknowledged` and still never dead-letters.

The production mutation these tests catch is unconditionally calling `queue.dead` after the exhausted callback.

- [ ] **Step 2: Write failing production-handler tests**

In `exhaustion.test.ts`, use a small real fake implementing `ExecuteRunStore` behavior rather than a function-call-only mock.

Test these literal outcomes:

```ts
expect(await handleExhaustedRun(terminalStore, QUEUE_ITEM, safeError)).toBe(
  "handled",
);
expect(terminalStore.acknowledgedStatuses).toEqual(["completed"]);
expect(terminalStore.transitions).toEqual([]);
```

For an active `running` Run, expect one fenced `FAIL` transition and disposition `dead`. For an acknowledgement error, expect rejection and no transition.

- [ ] **Step 3: Run the focused tests and confirm RED**

```powershell
npm test -- --run apps/worker/src/recovery.test.ts apps/worker/src/exhaustion.test.ts -t "terminal|acknowledg|exhausted disposition"
```

Expected: FAIL because there is no explicit disposition and terminal-compatible callbacks are followed by `queue.dead`.

- [ ] **Step 4: Extract and implement the production exhausted handler**

Move `markExhaustedRunFailed` from `main.ts` to `exhaustion.ts` as `handleExhaustedRun`. Construct the fence before terminal branching. Keep logging in `main.ts`: its production callback calls `handleExhaustedRun`, logs only when the returned disposition is `dead`, and returns that disposition. Implement the terminal branch as:

```ts
if (["completed", "failed", "cancelled"].includes(run.state.status)) {
  await store.acknowledgeTerminalQueueItem(
    fence,
    run.state.status as "completed" | "failed" | "cancelled",
  );
  return "handled";
}
```

For executable non-terminal states, retain the fenced `FAIL` transition and safe log behavior, then return `dead`. Keep unsupported states as errors so the queue remains recoverable rather than being incorrectly dead-lettered.

- [ ] **Step 5: Make recovery honor the disposition**

Change the error tail to:

```ts
const disposition = await onExhausted(item, safeWorkerError(error));
if (disposition === "handled") {
  return { status: "acknowledged", queueItemId: item.id };
}
await queue.dead(item.id, item.leaseToken);
return { status: "dead", queueItemId: item.id };
```

Update all focused test callbacks to return an explicit literal. Do not catch errors thrown by `onExhausted`; propagation is what prevents the following `queue.dead` call.

- [ ] **Step 6: Run terminal and crash-recovery verification and confirm GREEN**

```powershell
npm test -- --run apps/worker/src/recovery.test.ts apps/worker/src/exhaustion.test.ts apps/worker/src/execute-run.test.ts -t "terminal|acknowledg|reclaim|reuses durable completed steps|partial output"
```

Expected: terminal acknowledgement failure never produces a dead item; later reclaim acknowledges successfully; completed steps are not repeated.

- [ ] **Step 7: Commit the exhaustion fix**

```powershell
git add -- apps/worker/src/exhaustion.ts apps/worker/src/exhaustion.test.ts apps/worker/src/recovery.ts apps/worker/src/recovery.test.ts apps/worker/src/main.ts apps/worker/src/main.test.ts
git commit -m "fix: preserve terminal work across acknowledgement errors"
```

---

### Task 6: Execute the User-Approved Focused Verification Matrix

**Files:**

- Modify only if evidence needs recording: `.superpowers/sdd/2026-08-17-agent-os-mvp/progress.md`

**Interfaces:**

- Consumes the five implementation commits.
- Produces a six-group verification record and scoped diff review.

- [ ] **Step 1: Verify the new-model parameter matrix**

```powershell
npm test -- --run packages/model-runtime/src/openai-runtime.test.ts -t "fail-closed temperature capability"
```

- [ ] **Step 2: Verify listener cleanup**

```powershell
npm test -- --run apps/worker/src/main.test.ts -t "completed poll-delay abort listener"
```

- [ ] **Step 3: Verify hung-renewal cancellation**

```powershell
npm test -- --run packages/persistence/src/supabase/queue-repository.test.ts apps/worker/src/recovery.test.ts -t "authoritative|hung renewal|before.*expiry"
```

- [ ] **Step 4: Verify the real two-connection pause race**

```powershell
npx supabase db reset
npx supabase test db supabase/tests/queue_leasing.test.sql
$env:AGENT_OS_TEST_DATABASE_URL='postgresql://postgres:postgres@127.0.0.1:54322/postgres'
npm test -- --run apps/worker/src/control-race.integration.test.ts -t "atomic pause settlement"
```

- [ ] **Step 5: Verify crash recovery**

```powershell
npm test -- --run apps/worker/src/recovery.test.ts apps/worker/src/execute-run.test.ts -t "reclaim|reuses durable completed steps|partial output"
```

- [ ] **Step 6: Verify terminal acknowledgement failure**

```powershell
npm test -- --run apps/worker/src/recovery.test.ts apps/worker/src/exhaustion.test.ts -t "terminal|acknowledg"
```

- [ ] **Step 7: Review only the scoped diff**

```powershell
git diff --check 6b5f1c2..HEAD
git diff --stat 6b5f1c2..HEAD
git status --short
```

Confirm no external integration, UI feature, provider, or unrelated formatting change appears. Do not run the excluded full TypeScript, full pgTAP, build, or Chrome commands.

- [ ] **Step 8: Record the ruling and focused evidence**

Append the six exact command outcomes to the SDD ledger. Record any residual finding with a `Ruling:` line and its cost if wrong. If all six groups pass and scoped review is clean, state that these five blockers are closed under the user-approved focused verification boundary; do not claim the excluded release matrix was rerun.
