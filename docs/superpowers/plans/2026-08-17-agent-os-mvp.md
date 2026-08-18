# Agent OS MVP Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build a single-user Agent OS in which configurable OpenAI agents form teams and complete durable sequential tasks with token-efficient explicit memory.

**Architecture:** An npm-workspace monorepo separates the Next.js control plane, a Node.js worker, pure domain packages, the OpenAI runtime adapter, and Supabase persistence. Domain behavior is developed against ports and deterministic fakes; Postgres and OpenAI adapters are added without coupling orchestration to infrastructure.

**Tech Stack:** Node.js 24 LTS, npm 11 workspaces, TypeScript 5, Next.js 16 App Router, React 19, Tailwind CSS, Zod, Vitest, Supabase Postgres/Auth/Realtime, official OpenAI JavaScript SDK, Playwright.

## Global Constraints

- The MVP is single-user, but every top-level record retains an `owner_id`.
- OpenAI is the only implemented model provider; application code calls `ModelRuntime`.
- Team execution is bounded and sequential; no cyclic delegation or parallel agent debates.
- Long-term memory is saved explicitly and never silently promoted from raw history.
- Memory and historical context use at most 15% of planned input tokens by default.
- Runs freeze Agent, Team, Skill, prompt, model, and budget snapshots.
- Configuration deletion is archival; historical runs and provenance remain intact.
- Worker operations are lease-based and idempotent.
- Use server-only credentials for privileged operations and never persist secrets in events.
- Each code task follows test-first development and ends in an independently reviewable commit.

---

## Planned File Structure

```text
apps/
  web/                         Next.js control plane and browser UI
    src/app/                   App Router pages and route handlers
    src/features/              Agent, Team, Task, Run, and Memory UI units
    src/lib/                   Server clients, auth, validation, and actions
  worker/                      Durable queue worker process
    src/main.ts                Process lifecycle and polling loop
    src/execute-run.ts         Run orchestration entry point
packages/
  domain/                      Pure types, validation, state machines, orchestration
    src/agent.ts
    src/team.ts
    src/run.ts
    src/orchestrator.ts
    src/memory.ts
  model-runtime/               Provider-neutral port, fake, and OpenAI adapter
    src/model-runtime.ts
    src/fake-runtime.ts
    src/openai-runtime.ts
  persistence/                 Repository ports and Supabase implementations
    src/ports.ts
    src/supabase/              Supabase repositories and queue leasing
supabase/
  migrations/                 Versioned schema and RLS policies
  tests/                      pgTAP database tests
  seed.sql                    One deterministic local user and example templates
tests/e2e/                    Playwright product workflows
```

---

### Task 1: Workspace Foundation and Run State Machine

**Files:**

- Create: `package.json`
- Create: `tsconfig.base.json`
- Create: `vitest.workspace.ts`
- Create: `packages/domain/package.json`
- Create: `packages/domain/tsconfig.json`
- Create: `packages/domain/src/run.ts`
- Create: `packages/domain/src/index.ts`
- Test: `packages/domain/src/run.test.ts`

**Interfaces:**

- Produces: `RunStatus`, `RunAction`, `RunState`, `transitionRun(state, action): RunState`.
- Produces: terminal-state and active-state predicates used by worker and UI tasks.

- [x] **Step 1: Create the workspace manifests and a failing state-machine test**

```ts
import { describe, expect, it } from "vitest";
import { transitionRun } from "./run";

describe("transitionRun", () => {
  it("moves a queued run through the successful path", () => {
    let run = { status: "queued", version: 0 } as const;
    run = transitionRun(run, { type: "START_PLANNING" });
    run = transitionRun(run, { type: "PLAN_READY" });
    run = transitionRun(run, { type: "START_RUNNING" });
    run = transitionRun(run, { type: "START_SYNTHESIS" });
    run = transitionRun(run, { type: "COMPLETE" });
    expect(run).toEqual({ status: "completed", version: 5 });
  });

  it("rejects an invalid transition", () => {
    expect(() =>
      transitionRun({ status: "queued", version: 2 }, { type: "COMPLETE" }),
    ).toThrow("Cannot COMPLETE from queued");
  });
});
```

- [x] **Step 2: Install dependencies and verify the focused test fails**

Run: `npm install && npm test -- --run packages/domain/src/run.test.ts`  
Expected: FAIL because `./run` does not exist.

- [x] **Step 3: Implement the typed transition table**

```ts
export type RunStatus =
  | "queued"
  | "planning"
  | "ready"
  | "running"
  | "synthesizing"
  | "pause_requested"
  | "paused"
  | "cancel_requested"
  | "waiting_for_approval"
  | "completed"
  | "failed"
  | "cancelled";

export type RunAction =
  | { type: "START_PLANNING" }
  | { type: "PLAN_READY" }
  | { type: "START_RUNNING" }
  | { type: "START_SYNTHESIS" }
  | { type: "REQUEST_PAUSE" }
  | { type: "PAUSE" }
  | { type: "RESUME" }
  | { type: "REQUEST_CANCEL" }
  | { type: "CANCEL" }
  | { type: "REQUEST_APPROVAL" }
  | { type: "APPROVE" }
  | { type: "COMPLETE" }
  | { type: "FAIL" };

export type RunState = { status: RunStatus; version: number };

const transitions: Record<RunAction["type"], readonly RunStatus[]> = {
  START_PLANNING: ["queued"],
  PLAN_READY: ["planning"],
  START_RUNNING: ["ready"],
  START_SYNTHESIS: ["running"],
  REQUEST_PAUSE: ["planning", "ready", "running"],
  PAUSE: ["pause_requested"],
  RESUME: ["paused"],
  REQUEST_CANCEL: ["queued", "planning", "ready", "running", "paused"],
  CANCEL: ["cancel_requested"],
  REQUEST_APPROVAL: ["planning", "running"],
  APPROVE: ["waiting_for_approval"],
  COMPLETE: ["synthesizing"],
  FAIL: [
    "planning",
    "ready",
    "running",
    "synthesizing",
    "waiting_for_approval",
  ],
};
```

Map actions to target states in `transitionRun`, reject sources outside the table, and increment `version` exactly once.

- [x] **Step 4: Run domain tests and type checking**

Run: `npm test -- --run packages/domain/src/run.test.ts && npm run typecheck`  
Expected: both commands PASS.

- [x] **Step 5: Commit the foundation**

```bash
git add package.json package-lock.json tsconfig.base.json vitest.workspace.ts packages/domain
git commit -m "feat: add run state machine foundation"
```

---

### Task 2: Agent, Skill, Team, and Immutable Snapshot Domain

**Files:**

- Create: `packages/domain/src/agent.ts`
- Create: `packages/domain/src/team.ts`
- Create: `packages/domain/src/snapshot.ts`
- Modify: `packages/domain/src/index.ts`
- Test: `packages/domain/src/team.test.ts`
- Test: `packages/domain/src/snapshot.test.ts`

**Interfaces:**

- Consumes: no infrastructure; uses Zod schemas only.
- Produces: `Agent`, `Skill`, `Team`, `TeamMember`, `RunSnapshot` schemas and inferred types.
- Produces: `validateTeam(team, agents): Team` and `createRunSnapshot(input): Readonly<RunSnapshot>`.

- [x] **Step 1: Write failing tests for Coordinator membership and snapshot isolation**

```ts
it("requires the coordinator to be an eligible team member", () => {
  expect(() => validateTeam(teamWithIneligibleCoordinator, agents)).toThrow(
    "Coordinator must be an eligible team member",
  );
});

it("does not change when editable configuration changes", () => {
  const snapshot = createRunSnapshot({ team, agents, skills });
  agents[0].name = "Renamed";
  expect(snapshot.agents[0].name).toBe("Researcher");
  expect(Object.isFrozen(snapshot)).toBe(true);
});
```

- [x] **Step 2: Run focused tests and confirm missing exports fail**

Run: `npm test -- --run packages/domain/src/team.test.ts packages/domain/src/snapshot.test.ts`  
Expected: FAIL because schemas and functions are not defined.

- [x] **Step 3: Implement schemas and deterministic snapshots**

Use UUID strings, `ownerId`, `archivedAt: string | null`, ordered Skill and member links, model identifier, temperature, max-output tokens, and `memoryBudgetPercent` constrained to integers from 0 through 50. `createRunSnapshot` must deep-clone, sort links by `position`, include `schemaVersion: 1`, and recursively freeze the result.

- [x] **Step 4: Verify domain behavior**

Run: `npm test -- --run packages/domain/src/team.test.ts packages/domain/src/snapshot.test.ts && npm run typecheck`  
Expected: PASS.

- [x] **Step 5: Commit domain configuration**

```bash
git add packages/domain
git commit -m "feat: model dynamic agents and teams"
```

---

### Task 3: Token-Budgeted Memory Retrieval

**Files:**

- Create: `packages/domain/src/memory.ts`
- Modify: `packages/domain/src/index.ts`
- Test: `packages/domain/src/memory.test.ts`

**Interfaces:**

- Produces: `MemoryItem`, `RetrievalRequest`, `RetrievalResult`.
- Produces: `calculateMemoryBudget(plannedInputTokens, percent): number`.
- Produces: `selectMemories(items, request): RetrievalResult`.

- [x] **Step 1: Write failing budget, scoping, ranking, and packing tests**

```ts
it("never gives memory more than the default 15 percent", () => {
  expect(calculateMemoryBudget(20_000)).toBe(3_000);
});

it("filters scope before ranking and never overfills", () => {
  const result = selectMemories(fixtures, {
    ownerId: OWNER_ID,
    allowedScopes: [{ type: "team", id: TEAM_ID }],
    queryTerms: ["australia", "resume"],
    plannedInputTokens: 1_000,
    budgetPercent: 15,
    now: "2026-08-17T00:00:00.000Z",
  });
  expect(result.selected.every((item) => item.ownerId === OWNER_ID)).toBe(true);
  expect(result.usedTokens).toBeLessThanOrEqual(150);
  expect(result.candidateCount).toBe(2);
});
```

- [x] **Step 2: Run the focused memory test and verify failure**

Run: `npm test -- --run packages/domain/src/memory.test.ts`  
Expected: FAIL because memory functions do not exist.

- [x] **Step 3: Implement the low-cost retrieval funnel**

Normalize query terms, filter owner and scope, remove archived items, calculate lexical term overlap, combine scores as `0.55 * relevance + 0.30 * importance + 0.15 * recency`, sort deterministically by score then ID, deduplicate identical normalized summaries, and greedily pack items without splitting them. Return the rejection reason `budget_exceeded`, `scope_mismatch`, `duplicate`, or `irrelevant` for every non-selected candidate.

- [x] **Step 4: Run memory and complete domain tests**

Run: `npm test -- --run packages/domain && npm run typecheck`  
Expected: PASS and coverage includes a zero-budget request.

- [x] **Step 5: Commit memory budgeting**

```bash
git add packages/domain
git commit -m "feat: add token-budgeted memory retrieval"
```

---

### Task 4: Supabase Schema, RLS, Queue Leasing, and Database Tests

**Files:**

- Create: `supabase/config.toml`
- Create: `supabase/migrations/202608170001_initial_agent_os.sql`
- Create: `supabase/tests/agent_os_schema.test.sql`
- Create: `supabase/tests/agent_os_rls.test.sql`
- Create: `supabase/tests/queue_leasing.test.sql`
- Create: `supabase/seed.sql`
- Create: `packages/persistence/package.json`
- Create: `packages/persistence/src/ports.ts`
- Create: `packages/persistence/src/index.ts`

**Interfaces:**

- Consumes: IDs, snapshots, Run statuses, and memory records from `@agent-os/domain`.
- Produces: `AgentRepository`, `TeamRepository`, `RunRepository`, `MemoryRepository`, and `QueueRepository` ports.
- Produces SQL functions: `claim_queue_item(worker_id text, lease_seconds int)` and `transition_run(run_id uuid, expected_version int, next_status text, event jsonb)`.

- [x] **Step 1: Write pgTAP tests before the migration**

Assert required tables exist, foreign keys prevent orphan members, exactly one Coordinator is enforced by a deferred constraint trigger, RLS blocks a second authenticated user, archived definitions retain run snapshots, only one worker can claim a queue item, expired leases are reclaimable, and stale run versions cannot transition.

- [x] **Step 2: Run database tests and confirm schema failure**

Run: `npx supabase start && npx supabase test db`  
Expected: FAIL because the application tables and functions do not exist. If Docker is unavailable, record this environment blocker and continue only with SQL static review until Docker is installed.

- [x] **Step 3: Implement migration, policies, functions, and deterministic seed**

Use UUID primary keys, `timestamptz`, JSONB snapshots, explicit checks for statuses and budget percentages, append-only protection on `run_events`, `(owner_id, id)` ownership indexes, queue indexes on `(status, available_at)`, and unique idempotency keys. RLS policies use `(select auth.uid()) = owner_id`. Worker functions are restricted to `service_role`.

- [x] **Step 4: Run reset, pgTAP, and database lint**

Run: `npx supabase db reset && npx supabase test db && npx supabase db lint --level warning`  
Expected: PASS with zero warnings from application objects.

- [x] **Step 5: Commit the durable schema**

```bash
git add supabase packages/persistence
git commit -m "feat: add durable Agent OS schema"
```

---

### Task 5: Persistence Adapters and Durable Orchestrator with Fake Runtime

**Files:**

- Create: `packages/model-runtime/package.json`
- Create: `packages/model-runtime/src/model-runtime.ts`
- Create: `packages/model-runtime/src/fake-runtime.ts`
- Create: `packages/model-runtime/src/index.ts`
- Create: `packages/persistence/src/supabase/run-repository.ts`
- Create: `packages/persistence/src/supabase/queue-repository.ts`
- Create: `packages/domain/src/orchestrator.ts`
- Create: `apps/worker/package.json`
- Create: `apps/worker/src/execute-run.ts`
- Create: `apps/worker/src/main.ts`
- Test: `packages/domain/src/orchestrator.test.ts`
- Test: `apps/worker/src/execute-run.test.ts`

**Interfaces:**

- Produces: `ModelRuntime.generate<T>(request: GenerateRequest<T>): Promise<GenerateResult<T>>`.
- Produces: `planRun`, `executeNextStep`, and `synthesizeRun` orchestration functions.
- Produces: `executeClaimedRun(dependencies, queueItem): Promise<void>`.

- [x] **Step 1: Write a failing end-to-end worker test using in-memory repositories**

Configure a fake Coordinator response with two ordered steps, two member responses, and one synthesis response. Assert event order is `planning_started`, `plan_created`, two pairs of `step_started`/`step_completed`, `synthesis_started`, and `run_completed`; assert the final status is `completed` and repeated delivery of the same queue item adds no events.

- [x] **Step 2: Run the worker test and verify missing orchestration fails**

Run: `npm test -- --run apps/worker/src/execute-run.test.ts`  
Expected: FAIL because runtime and orchestration interfaces are absent.

- [x] **Step 3: Implement runtime port, deterministic fake, orchestration, and worker entry point**

Validate Coordinator plans with Zod: 1–8 steps, unique IDs, known eligible Agent IDs, dependencies only on earlier steps, and non-empty completion criteria. Commit each event and state transition transactionally. Check pause and cancellation requests between model calls. Classify retryable errors without sleeping inside domain code; enqueue `retry_wait` with `availableAt` instead.

- [x] **Step 4: Run worker, domain, and type tests**

Run: `npm test -- --run packages/domain apps/worker && npm run typecheck`  
Expected: PASS, including duplicate delivery, lost lease, invalid assignee, pause, cancel, and exhausted retry cases.

- [x] **Step 5: Commit durable fake-runtime execution**

```bash
git add apps/worker packages/domain packages/model-runtime packages/persistence
git commit -m "feat: orchestrate durable sequential runs"
```

---

### Task 6: OpenAI Runtime Adapter

**Files:**

- Create: `packages/model-runtime/src/openai-runtime.ts`
- Create: `packages/model-runtime/src/errors.ts`
- Modify: `packages/model-runtime/src/index.ts`
- Test: `packages/model-runtime/src/openai-runtime.test.ts`

**Interfaces:**

- Consumes: `ModelRuntime`, `GenerateRequest<T>`, Zod response schema, and abort signal.
- Produces: `OpenAIRuntime` with structured generation, usage normalization, cancellation, and retry classification.

- [x] **Step 1: Write failing adapter tests against a stubbed OpenAI client**

Assert model ID and layered messages are forwarded, structured output is parsed by the supplied Zod schema, usage maps into `{ inputTokens, cachedInputTokens, outputTokens }`, abort signals propagate, rate limits classify as retryable, authentication errors classify as terminal, and no API key appears in thrown diagnostics.

- [x] **Step 2: Run the adapter test and confirm failure**

Run: `npm test -- --run packages/model-runtime/src/openai-runtime.test.ts`  
Expected: FAIL because `OpenAIRuntime` does not exist.

- [x] **Step 3: Implement the official SDK adapter behind an injected client**

Keep SDK response types inside this file. Convert provider errors to `RuntimeError` with codes `rate_limited`, `transient_network`, `invalid_request`, `authentication`, `policy`, `cancelled`, or `invalid_output`. Permit one structured-output repair request; never retry authentication, policy, or invalid-request errors.

- [x] **Step 4: Run adapter and worker regression tests**

Run: `npm test -- --run packages/model-runtime apps/worker && npm run typecheck`  
Expected: PASS without making a live API request.

- [x] **Step 5: Commit the OpenAI adapter**

```bash
git add packages/model-runtime package.json package-lock.json
git commit -m "feat: add OpenAI model runtime"
```

---

### Task 7: Next.js Control Plane for Agents, Skills, and Teams

**Files:**

- Create: `apps/web/` using Next.js App Router with TypeScript and Tailwind.
- Create: `apps/web/src/lib/supabase/server.ts`
- Create: `apps/web/src/lib/auth.ts`
- Create: `apps/web/src/features/agents/actions.ts`
- Create: `apps/web/src/features/agents/agent-form.tsx`
- Create: `apps/web/src/features/skills/skill-form.tsx`
- Create: `apps/web/src/features/teams/team-form.tsx`
- Create: `apps/web/src/app/(app)/agents/page.tsx`
- Create: `apps/web/src/app/(app)/skills/page.tsx`
- Create: `apps/web/src/app/(app)/teams/page.tsx`
- Test: `apps/web/src/features/teams/team-form.test.tsx`

**Interfaces:**

- Consumes: domain schemas and persistence ports.
- Produces: owner-scoped Server Actions for create, edit, duplicate, archive, and restore.
- Produces accessible Agent, Skill, and Team builders.

- [x] **Step 1: Write failing component and action tests**

Assert validation errors remain beside their fields, a Coordinator can only be selected from eligible members, member ordering survives submission, duplication creates a new ID and appends `Copy` to the name, archival removes the record from the active list, and restore makes it visible again.

- [x] **Step 2: Run focused UI tests and verify failure**

Run: `npm test -- --run apps/web/src/features/teams/team-form.test.tsx`  
Expected: FAIL because the web app and component are absent.

- [x] **Step 3: Implement the application shell, forms, and owner-scoped actions**

Use server components for list pages and client components only for interactive forms. Parse every action payload with the shared Zod schema, derive `ownerId` from the authenticated server session, never accept it from form data, and return a typed `{ ok, fieldErrors, formError }` result.

- [x] **Step 4: Run UI tests, lint, and production build**

Run: `npm test -- --run apps/web && npm run lint --workspace apps/web && npm run build --workspace apps/web`  
Expected: PASS.

- [x] **Step 5: Commit builders**

```bash
git add apps/web package.json package-lock.json
git commit -m "feat: add agent and team builders"
```

---

### Task 8: Task Submission, Run Timeline, and Controls

**Files:**

- Create: `apps/web/src/features/tasks/task-form.tsx`
- Create: `apps/web/src/features/tasks/actions.ts`
- Create: `apps/web/src/features/runs/run-timeline.tsx`
- Create: `apps/web/src/features/runs/run-controls.tsx`
- Create: `apps/web/src/features/runs/token-usage.tsx`
- Create: `apps/web/src/app/(app)/tasks/new/page.tsx`
- Create: `apps/web/src/app/(app)/runs/[runId]/page.tsx`
- Create: `apps/web/src/app/api/runs/[runId]/events/route.ts`
- Test: `apps/web/src/features/runs/run-timeline.test.tsx`
- Test: `tests/e2e/run-workflow.spec.ts`

**Interfaces:**

- Consumes: Run repository, immutable snapshot creator, queue repository, and Realtime/event stream.
- Produces: task creation and Run controls with optimistic-version checks.

- [ ] **Step 1: Write failing run-page and browser workflow tests**

Assert task submission creates one Task, one queued Run, one frozen snapshot, and one idempotent queue item. Assert timeline events render in sequence, retry state is distinct from failure, pause and cancel disable invalid actions, stale version controls reload state, and browser refresh retains all completed steps.

- [ ] **Step 2: Run focused tests and verify missing UI fails**

Run: `npm test -- --run apps/web/src/features/runs/run-timeline.test.tsx`  
Expected: FAIL because timeline and controls do not exist.

- [ ] **Step 3: Implement task creation, event updates, controls, and token breakdown**

Create Task, Run, snapshot, initial event, and queue item in one database transaction. Subscribe to owner-scoped events and fall back to cursor-based polling after connection loss. Show memory/history input, remaining task input, cached input, output, and the memory percentage; warn only when the user explicitly configured a value above 15%.

- [ ] **Step 4: Run component, E2E, lint, and build checks**

Run: `npm test -- --run apps/web && npm run e2e -- tests/e2e/run-workflow.spec.ts && npm run lint && npm run build`  
Expected: PASS using the fake runtime worker.

- [ ] **Step 5: Commit the runnable task experience**

```bash
git add apps/web tests/e2e package.json package-lock.json
git commit -m "feat: add durable run experience"
```

---

### Task 9: Explicit Memory Saving and Retrieval Audit

**Files:**

- Create: `packages/persistence/src/supabase/memory-repository.ts`
- Create: `apps/web/src/features/memory/save-memory-dialog.tsx`
- Create: `apps/web/src/features/memory/memory-list.tsx`
- Create: `apps/web/src/app/(app)/memory/page.tsx`
- Modify: `apps/worker/src/execute-run.ts`
- Test: `apps/worker/src/memory-context.test.ts`
- Test: `apps/web/src/features/memory/save-memory-dialog.test.tsx`
- Test: `tests/e2e/memory-workflow.spec.ts`

**Interfaces:**

- Consumes: `selectMemories`, Memory repository, Run events, and usage records.
- Produces: explicit save flow and persisted `RetrievalLog` for every model request.

- [ ] **Step 1: Write failing memory workflow and budget-regression tests**

Assert no completed Run creates memory automatically; saving requires an editable summary, scope, tags, importance, and provenance; a later Team Run retrieves only allowed scopes; retrieval uses no more than 15% by default; empty or irrelevant retrieval injects zero memory; and every request persists selected IDs, reasons, candidate count, used tokens, and task tokens.

- [ ] **Step 2: Run focused tests and verify failure**

Run: `npm test -- --run apps/worker/src/memory-context.test.ts apps/web/src/features/memory/save-memory-dialog.test.tsx`  
Expected: FAIL because adapters and UI do not exist.

- [ ] **Step 3: Implement explicit save, retrieval, and audit UI**

Generate no summary automatically in the MVP; prefill the dialog from the selected completed output and require user confirmation. At execution, pack selected memory after required prior outputs and before the current goal. Persist retrieval logs even when zero items are selected.

- [ ] **Step 4: Run domain, worker, UI, E2E, and build verification**

Run: `npm test && npm run e2e -- tests/e2e/memory-workflow.spec.ts && npm run lint && npm run build`  
Expected: PASS, including the 15% regression fixture.

- [ ] **Step 5: Commit explicit memory**

```bash
git add apps packages tests/e2e
git commit -m "feat: add explicit token-efficient memory"
```

---

### Task 10: Recovery, Security, and Deployment Readiness

**Files:**

- Create: `apps/worker/src/recovery.ts`
- Create: `apps/worker/src/redact.ts`
- Create: `apps/worker/src/recovery.test.ts`
- Create: `apps/web/src/app/(app)/dashboard/page.tsx`
- Create: `.env.example`
- Create: `docs/development.md`
- Create: `docs/deployment.md`
- Create: `.github/workflows/ci.yml`
- Modify: root workspace scripts.
- Test: `tests/e2e/recovery-workflow.spec.ts`

**Interfaces:**

- Consumes: durable queue, Run transitions, event stream, usage records, and OpenAI adapter.
- Produces: expired-lease recovery, secret-safe diagnostics, CI, and deployment documentation.

- [ ] **Step 1: Write failing recovery and redaction tests**

Assert expired work is reclaimed once, a worker with a lost lease cannot commit, completed steps are reused after restart, partial output cannot satisfy a dependency, API keys and bearer tokens are replaced with `[REDACTED]`, and terminal errors contain a safe user summary plus structured code.

- [ ] **Step 2: Run recovery tests and verify failure**

Run: `npm test -- --run apps/worker/src/recovery.test.ts`  
Expected: FAIL because recovery and redaction modules do not exist.

- [ ] **Step 3: Implement recovery, dashboard health, CI, and documented environment setup**

CI runs formatting checks, lint, type checking, unit/integration tests, Supabase reset and pgTAP with Docker, web build, and Playwright fake-runtime workflows. `.env.example` lists variable names only. Deployment docs describe separate web and worker processes, Supabase migrations, server-only secret placement, health checks, and rollback by application version without destructive database reset.

- [ ] **Step 4: Run the full release verification**

Run: `npm run format:check && npm run lint && npm run typecheck && npm test && npx supabase db reset && npx supabase test db && npm run build && npm run e2e`  
Expected: every command PASS; no live OpenAI request is required.

- [ ] **Step 5: Commit MVP readiness**

```bash
git add .github .env.example apps docs package.json package-lock.json tests
git commit -m "chore: prepare Agent OS MVP for deployment"
```
