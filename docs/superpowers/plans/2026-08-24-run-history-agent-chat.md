# Run History and Agent Collaboration Chat Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add discoverable task history and a durable, token-efficient, read-only multi-Agent collaboration conversation to every Run.

**Architecture:** Extend the existing frozen Run snapshot and fenced Supabase execution path with append-only `run_messages`. The worker performs one Coordinator review per step, optionally requests one revision, and persists human-readable messages without replaying complete chat history into later prompts. The Next.js control plane reads owner-scoped history and incrementally streams both lifecycle events and collaboration messages.

**Tech Stack:** TypeScript 5.9, Next.js 16 App Router, React 19, Zod 4, postgres.js, Supabase/PostgreSQL with pgTAP, Vitest, Playwright.

**Spec:** `docs/superpowers/specs/2026-08-24-run-history-agent-chat-design.md`

## Global Constraints

- Chat is read-only; users do not inject messages into active Runs.
- Each execution step has exactly one Coordinator review and at most one revision.
- Full chat content is persisted for humans but never replayed wholesale to a model.
- No raw provider requests, system prompts, chain-of-thought, credentials, or unredacted diagnostics are stored in chat.
- All worker message mutations are fenced by queue-item ID plus opaque lease token.
- Worker database functions remain in `private`, `SECURITY INVOKER`, `search_path = ''`, and executable only by `service_role`.
- Worker transactions lock queue row before owner-matched Run row.
- Browser roles may select owner-scoped messages through RLS and may not mutate them.
- Preserve the user's existing `apps/web/next-env.d.ts` change; do not stage or overwrite it.

---

### Task 1: Collaboration domain and runtime contracts

**Files:**

- Modify: `packages/domain/src/orchestrator.ts`
- Modify: `packages/domain/src/orchestrator.test.ts`
- Modify: `packages/model-runtime/src/model-runtime.ts`
- Modify: `packages/model-runtime/src/fake-runtime.test.ts`
- Modify: `packages/persistence/src/ports.ts`

**Interfaces:**

- Produces: `AgentStepResultSchema` with `{ output, summary }`.
- Produces: `CoordinatorReviewSchema` with `{ decision, feedback, summary }`.
- Produces: model request class `review` across `GenerateRequest`, `ModelAttempt`, and persisted `UsageRecord`.

- [ ] **Step 1: Write failing domain and FakeRuntime tests**

```ts
expect(
  AgentStepResultSchema.parse({
    output: "Evidence",
    summary: "Evidence found",
  }),
).toEqual({ output: "Evidence", summary: "Evidence found" });
expect(() => AgentStepResultSchema.parse({ output: "Evidence" })).toThrow();
expect(
  CoordinatorReviewSchema.parse({
    decision: "revise",
    feedback: "Add a primary source",
    summary: "Primary source missing",
  }),
).toMatchObject({ decision: "revise" });
```

Add a FakeRuntime request with `purpose: "review"` and assert the attempt callback receives `requestClass: "review"`.

- [ ] **Step 2: Run RED tests**

Run: `npm test -- --run packages/domain/src/orchestrator.test.ts packages/model-runtime/src/fake-runtime.test.ts -t "summary|review"`

Expected: FAIL because the schemas and request class do not exist.

- [ ] **Step 3: Implement the contracts**

```ts
export const AgentStepResultSchema = z.object({
  output: z.string().trim().min(1),
  summary: z.string().trim().min(1).max(2_000),
});

export const CoordinatorReviewSchema = z.object({
  decision: z.enum(["accept", "revise"]),
  feedback: z.string().trim().min(1).max(4_000),
  summary: z.string().trim().min(1).max(2_000),
});
```

Add `review` to every request-class union in the runtime and persistence port.

- [ ] **Step 4: Run GREEN tests**

Run: `npm test -- --run packages/domain/src/orchestrator.test.ts packages/model-runtime/src/fake-runtime.test.ts -t "summary|review"`

Expected: PASS.

- [ ] **Step 5: Commit**

```powershell
git add -- packages/domain/src/orchestrator.ts packages/domain/src/orchestrator.test.ts packages/model-runtime/src/model-runtime.ts packages/model-runtime/src/fake-runtime.test.ts packages/persistence/src/ports.ts
git commit -m "feat: define agent collaboration contracts"
```

### Task 2: Append-only, fenced collaboration persistence

**Files:**

- Create with CLI: `supabase/migrations/*_run_messages.sql`
- Create: `supabase/tests/run_messages.test.sql`

**Interfaces:**

- Consumes: existing `queue_items.lease_token`, Run owner fence, and queue-row-then-run-row lock order.
- Produces: `public.run_messages` and private RPCs `append_execution_message`, `complete_execution_step_with_message`, and `complete_execution_run_with_message`.

- [ ] **Step 1: Generate the migration path using Supabase CLI**

Run: `npx supabase migration new run_messages`

Expected: one new timestamped migration ending `_run_messages.sql`. Use that exact generated path for every later step and commit.

- [ ] **Step 2: Write failing pgTAP coverage**

Create `supabase/tests/run_messages.test.sql` with fixtures for two owners, one leased queue item, one Run step, and these assertions:

```sql
select has_table('public', 'run_messages');
select throws_ok(
  $$update public.run_messages set content = 'changed'$$,
  '55000', 'run messages are append-only',
  'messages cannot be edited'
);
select ok(has_function_privilege(
  'service_role',
  'private.append_execution_message(uuid, uuid, uuid, jsonb)',
  'EXECUTE'
));
select ok(not has_function_privilege(
  'authenticated',
  'private.append_execution_message(uuid, uuid, uuid, jsonb)',
  'EXECUTE'
));
```

Also assert owner RLS, duplicate `message_key` idempotency, stale-token rollback, atomic step completion plus result message, and atomic Run completion plus final message.

- [ ] **Step 3: Run RED database test**

Run: `npx supabase db reset`

Run: `npx supabase test db supabase/tests/run_messages.test.sql`

Expected: FAIL because `run_messages` is absent.

- [ ] **Step 4: Implement migration**

Create the table and owner-aware constraints described by the spec. Add an append-only trigger. Implement the three private functions with this common fence shape:

```sql
select * into v_claim
from public.queue_items
where id = p_queue_item_id
for update;

if v_claim.status <> 'leased'
   or v_claim.lease_token <> p_lease_token
   or v_claim.lease_expires_at <= statement_timestamp() then
  raise exception 'queue lease lost' using errcode = '55000';
end if;

select * into v_run
from public.runs
where id = v_claim.run_id and owner_id = v_claim.owner_id
for update;
```

Insert messages with `on conflict (run_id, message_key) do nothing`. Revoke mutation privileges from browser roles, grant only owner-scoped `SELECT`, enable RLS, revoke function execution from `PUBLIC`, `anon`, and `authenticated`, then grant functions to `service_role`.

- [ ] **Step 5: Run GREEN database test**

Run: `npx supabase db reset`

Run: `npx supabase test db supabase/tests/run_messages.test.sql`

Expected: PASS.

- [ ] **Step 6: Commit**

```powershell
git add -- supabase/migrations supabase/tests/run_messages.test.sql
git commit -m "feat: persist fenced agent conversations"
```

### Task 3: Worker store message API

**Files:**

- Modify: `apps/worker/src/execute-run.ts`
- Modify: `apps/worker/src/supabase-execution-store.ts`
- Modify: `apps/worker/src/supabase-execution-store.test.ts`
- Modify: every worker/web test double implementing `ExecuteRunStore`

**Interfaces:**

- Produces: `ExecutionMessage` and the three store methods from the spec.
- Consumes: Task 2 private RPC signatures.

- [ ] **Step 1: Write failing store tests**

Assert exact parameter forwarding and JSON serialization for:

```ts
await store.appendMessage(fence, RUN_ID, message);
await store.completeStepWithMessage(
  fence,
  RUN_ID,
  STEP_ID,
  "accepted",
  message,
);
await store.completeRunWithMessage(fence, RUN_ID, "final", message);
```

Verify the SQL uses `$4::text::jsonb`/`$5::text::jsonb` with `JSON.stringify(message)` so arbitrary message text is parameterized rather than interpolated.

- [ ] **Step 2: Run RED store tests**

Run: `npm test -- --run apps/worker/src/supabase-execution-store.test.ts -t "execution message|message atomically"`

Expected: FAIL because the store methods are missing.

- [ ] **Step 3: Implement store methods and update test doubles**

```ts
export type ExecutionMessage = Readonly<{
  messageKey: string;
  stepId: string | null;
  senderKind: "coordinator" | "agent" | "system";
  senderAgentId: string | null;
  recipientAgentIds: string[];
  messageType:
    | "planning"
    | "delegation"
    | "result"
    | "review"
    | "revision"
    | "handoff"
    | "synthesis"
    | "final";
  content: string;
  summary: string;
  metadata: Record<string, unknown>;
}>;
```

All production methods call only private fenced RPCs. Test doubles store messages in insertion order and de-duplicate by `messageKey`.

- [ ] **Step 4: Run GREEN store tests**

Run: `npm test -- --run apps/worker/src/supabase-execution-store.test.ts -t "execution message|message atomically"`

Expected: PASS.

- [ ] **Step 5: Commit**

```powershell
git add -- apps/worker/src apps/web/src/lib/run-data.ts
git commit -m "feat: add execution conversation store"
```

### Task 4: Real multi-Agent review and revision flow

**Files:**

- Modify: `apps/worker/src/execute-run.ts`
- Modify: `apps/worker/src/execute-run.test.ts`
- Modify: `apps/worker/src/memory-context.test.ts`

**Interfaces:**

- Consumes: `CoordinatorReviewSchema`, `ExecutionMessage`, and Task 3 store methods.
- Produces: deterministic planning/delegation/result/review/revision/synthesis/final message order.

- [ ] **Step 1: Write failing orchestration tests**

Use a two-Agent snapshot and FakeRuntime responses in this order:

```ts
[
  { steps: [researchStep, editorialStep] },
  { output: "Draft evidence", summary: "Evidence summary" },
  { decision: "revise", feedback: "Cite the date", summary: "Date missing" },
  { output: "Dated evidence", summary: "Dated evidence summary" },
  { output: "Edited answer", summary: "Edited answer summary" },
  { decision: "accept", feedback: "Ready", summary: "Accepted" },
  { output: "Final answer" },
];
```

Assert sender IDs, recipient IDs, stable keys, one revision only, accepted revised output, and review usage records. Inspect FakeRuntime requests and assert the Editor sees the accepted dependency summary but not unrelated full chat or system prompts from other Agents.

- [ ] **Step 2: Run RED orchestration tests**

Run: `npm test -- --run apps/worker/src/execute-run.test.ts apps/worker/src/memory-context.test.ts -t "collaboration|review|revision|summary-only"`

Expected: FAIL because review and messages are absent.

- [ ] **Step 3: Implement minimal collaboration orchestration**

Persist planning after `savePlan`, delegation before each Agent call, the initial result, Coordinator review, one revision when requested, accepted output atomically with the final Agent result message, synthesis start, and final output atomically with the final message.

Use request keys `step:{id}:execution:0`, `step:{id}:review`, and `step:{id}:execution:1`. The revision prompt contains only objective, criteria, previous output, and review feedback. Never loop after the second result.

- [ ] **Step 4: Run GREEN orchestration tests and focused recovery regression**

Run: `npm test -- --run apps/worker/src/execute-run.test.ts apps/worker/src/memory-context.test.ts -t "collaboration|review|revision|summary-only|reuses durable completed steps"`

Expected: PASS.

- [ ] **Step 5: Commit**

```powershell
git add -- apps/worker/src packages/domain/src packages/model-runtime/src packages/persistence/src
git commit -m "feat: orchestrate reviewed agent collaboration"
```

### Task 5: Discoverable task history

**Files:**

- Create: `apps/web/src/app/(app)/tasks/page.tsx`
- Create: `apps/web/src/features/tasks/run-history.tsx`
- Create: `apps/web/src/features/tasks/run-history.test.tsx`
- Modify: `apps/web/src/app/(app)/layout.tsx`
- Modify: `apps/web/src/app/(app)/tasks/new/page.tsx`
- Modify: `apps/web/src/lib/run-data.ts`
- Modify: `apps/web/src/lib/dashboard-health.test.ts`

**Interfaces:**

- Produces: `loadRunHistory(ownerId, { status, teamId })` returning at most 50 immutable `RunHistoryItem` rows.

- [ ] **Step 1: Write failing mapping and component tests**

Assert newest-first ordering, Team name from `config_snapshot`, token aggregation, owner filtering through query construction, status/Team filter links, empty state, `New task`, and `View run` URLs.

- [ ] **Step 2: Run RED history tests**

Run: `npm test -- --run apps/web/src/features/tasks/run-history.test.tsx apps/web/src/lib/dashboard-health.test.ts -t "run history|task history"`

Expected: FAIL because history types and components are absent.

- [ ] **Step 3: Implement history read model and page**

Query `runs` with `tasks!inner(goal)`, `usage_records`, and the frozen snapshot. Aggregate usage per Run in the mapper, cap at 50, and validate search parameters before applying filters. Point the sidebar `Tasks` link to `/tasks`; keep `/tasks/new` as the form route and add `Back to tasks`.

- [ ] **Step 4: Run GREEN history tests**

Run: `npm test -- --run apps/web/src/features/tasks/run-history.test.tsx apps/web/src/lib/dashboard-health.test.ts -t "run history|task history"`

Expected: PASS.

- [ ] **Step 5: Commit**

```powershell
git add -- apps/web/src/app apps/web/src/features/tasks apps/web/src/lib/run-data.ts apps/web/src/lib/dashboard-health.test.ts
git commit -m "feat: add task run history"
```

### Task 6: Collaboration chat and incremental activity UI

**Files:**

- Create: `apps/web/src/features/runs/collaboration-chat.tsx`
- Create: `apps/web/src/features/runs/collaboration-chat.test.tsx`
- Create: `apps/web/src/features/runs/run-activity.tsx`
- Modify: `apps/web/src/features/runs/run-event-stream.tsx`
- Modify: `apps/web/src/features/runs/run-timeline.tsx`
- Modify: `apps/web/src/app/(app)/runs/[runId]/page.tsx`
- Modify: `apps/web/src/app/api/runs/[runId]/events/route.ts`
- Modify: `apps/web/src/lib/run-data.ts`
- Modify: `apps/web/src/app/globals.css`

**Interfaces:**

- Produces: `CollaborationMessage` mapped through frozen Agent identity.
- Produces: incremental API `{ events, messages }` with `eventCursor` and `messageCursor`.

- [ ] **Step 1: Write failing chat and cursor tests**

Render planning, delegation, result, review, revision, handoff, synthesis, and final messages. Assert Coordinator/Agent names and avatars, recipient labels, timestamps, expandable full content, summary preview, message ordering, and deduplication across incremental pages.

- [ ] **Step 2: Run RED UI tests**

Run: `npm test -- --run apps/web/src/features/runs/collaboration-chat.test.tsx apps/web/src/features/runs/run-timeline.test.tsx -t "collaboration|activity cursor"`

Expected: FAIL because collaboration components are absent.

- [ ] **Step 3: Implement read model, API, and UI**

Map `sender_agent_id` through `config_snapshot.agents`. Render Collaboration by default with a semantic message list and a Timeline tab/button. Extend polling and Realtime to fetch both tables, keeping independent monotonic cursors and deduplicating by sequence. Add responsive styles that do not widen the 390px viewport.

- [ ] **Step 4: Run GREEN UI tests**

Run: `npm test -- --run apps/web/src/features/runs/collaboration-chat.test.tsx apps/web/src/features/runs/run-timeline.test.tsx -t "collaboration|activity cursor"`

Expected: PASS.

- [ ] **Step 5: Commit**

```powershell
git add -- apps/web/src/app apps/web/src/features/runs apps/web/src/lib/run-data.ts
git commit -m "feat: show live agent collaboration"
```

### Task 7: Deterministic multi-Agent demo

**Files:**

- Modify: `apps/web/src/lib/run-data.ts`
- Modify: `apps/web/src/lib/dashboard-health.test.ts`
- Modify: `tests/e2e/run-workflow.spec.ts`

**Interfaces:**

- Consumes: production `executeClaimedRun` collaboration path.
- Produces: demo Run history plus at least two Agent senders and one review/revision exchange.

- [ ] **Step 1: Extend E2E and demo unit tests first**

The browser test must create a task, complete it, navigate to `/tasks`, reopen it via `View run`, see `Research lead`, `Editor`, review and revision content, switch to Timeline, and see final output/token usage.

- [ ] **Step 2: Run RED demo tests**

Run: `npm test -- --run apps/web/src/lib/dashboard-health.test.ts -t "multi-agent demo history"`

Run: `npm run e2e -- tests/e2e/run-workflow.spec.ts`

Expected: FAIL because demo completion remains single-Agent and `/tasks` history is absent from the old flow.

- [ ] **Step 3: Implement demo snapshot and responses**

Store the selected Team snapshot on the demo Run, configure FakeRuntime with the two-Agent plan, one revision, accepted editorial step, and synthesis, then call the production worker orchestration. Keep state keyed by demo owner.

- [ ] **Step 4: Run GREEN demo tests**

Run the same focused unit and Playwright commands. Expected: PASS.

- [ ] **Step 5: Commit**

```powershell
git add -- apps/web/src/lib/run-data.ts apps/web/src/lib/dashboard-health.test.ts tests/e2e/run-workflow.spec.ts
git commit -m "feat: demonstrate multi-agent collaboration"
```

### Task 8: Integrated verification and documentation

**Files:**

- Modify: `docs/development.md`
- Modify: `docs/deployment.md`

**Interfaces:**

- Consumes: all prior tasks.
- Produces: documented local workflow and release evidence.

- [ ] **Step 1: Document local use**

Document `/tasks`, Run Collaboration/Timeline tabs, read-only chat, one-review limit, token-summary policy, and the difference between demo and real OpenAI mode.

- [ ] **Step 2: Run focused feature matrix**

```powershell
npm test -- --run packages/domain/src/orchestrator.test.ts packages/model-runtime/src/fake-runtime.test.ts apps/worker/src/execute-run.test.ts apps/worker/src/memory-context.test.ts apps/worker/src/supabase-execution-store.test.ts apps/web/src/features/tasks/run-history.test.tsx apps/web/src/features/runs/collaboration-chat.test.tsx apps/web/src/features/runs/run-timeline.test.tsx
npx supabase db reset
npx supabase test db supabase/tests/run_messages.test.sql
npm run e2e -- tests/e2e/run-workflow.spec.ts
```

Expected: PASS.

- [ ] **Step 3: Run branch release checks**

```powershell
npm run format:check
npm run lint
npm run typecheck
npm test
npx supabase test db
npm run build
npm run e2e
```

Expected: PASS, with database integration tests using `AGENT_OS_TEST_DATABASE_URL` when required.

- [ ] **Step 4: Review security and generated artifacts**

Confirm `run_messages` RLS/grants, no secrets in fixtures or UI payloads, `git diff --check`, regenerated package `dist` through build, and no accidental change to `apps/web/next-env.d.ts`.

- [ ] **Step 5: Commit documentation**

```powershell
git add -- docs/development.md docs/deployment.md
git commit -m "docs: explain agent collaboration history"
```
