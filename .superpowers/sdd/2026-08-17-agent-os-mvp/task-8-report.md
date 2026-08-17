# Task 8 Report — Task Submission, Run Timeline, and Controls

## Implementation

- Added `/tasks/new`, run detail pages, owner-authenticated Server Actions, optimistic run controls, token breakdown, timeline, Realtime subscription with owner-RLS filtering, and cursor-poll fallback.
- Added `SECURITY DEFINER` public RPCs for atomic task/run submission and version-checked controls. This is the intentional exception to `SECURITY INVOKER`: invoker functions would require granting authenticated users direct durable-table writes. Both functions have `search_path = ''`, derive ownership only from `auth.uid()`, validate active owner-owned configuration, revoke PUBLIC/anon execution, and grant only `authenticated`.
- Added deterministic fake workflow coverage with no OpenAI call.
- Added pgTAP coverage for anonymous denial, cross-owner create/control denial, atomic invalid-input rollback, snapshot/event/queue creation, idempotent initial queue key, and stale versions.

## RED / GREEN

RED:

```text
npm test -- --run apps/web/src/features/runs/run-timeline.test.tsx
FAIL Failed to resolve import "./run-timeline"
```

```text
npm test -- --run apps/web/src/features/runs/run-timeline.test.tsx
FAIL Failed to resolve import "./run-controls"
```

```text
npm run e2e -- tests/e2e/run-workflow.spec.ts
FAIL Failed to resolve import "./fake-workflow"
```

GREEN:

```text
npm test -- --run apps/web
4 files passed, 13 tests passed

npm run e2e -- tests/e2e/run-workflow.spec.ts
1 file passed, 1 test passed

npm run lint --workspace @agent-os/web
exit 0

npm run typecheck
exit 0

npm run build --workspace @agent-os/web
Compiled successfully; TypeScript passed; routes include /tasks/new, /runs/[runId], and /api/runs/[runId]/events
```

## Database verification

`npx supabase migration list --local`, `npx supabase db reset`, `npx supabase test db`, and `npx supabase db lint --level warning` were attempted with escalation. They could not connect because Docker Desktop's Linux engine pipe was unavailable and Postgres `127.0.0.1:54322` refused connections. The CLI-created migration is `20260817030915_submit_and_control_runs.sql`.

## Files changed

- `apps/web/src/app/(app)/tasks/new/page.tsx`
- `apps/web/src/app/(app)/runs/[runId]/page.tsx`
- `apps/web/src/app/api/runs/[runId]/events/route.ts`
- `apps/web/src/features/tasks/*`, `apps/web/src/features/runs/*`
- `apps/web/src/lib/run-data.ts`, `apps/web/src/lib/supabase/client.ts`
- `apps/web/src/app/(app)/layout.tsx`, `apps/web/src/app/globals.css`
- `supabase/migrations/20260817030915_submit_and_control_runs.sql`
- `supabase/tests/run_submission_rpc.test.sql`
- `tests/e2e/*`, `vitest.e2e.config.ts`, `package.json`

## Self-review and concerns

- Confirmed no direct durable-table grants were added for `authenticated`; durable writes are only through narrow RPCs.
- Confirmed `run_events` is added to `supabase_realtime` idempotently and client fallback activates on loss/no public credentials.
- The requested E2E command is runnable and deterministic, but it is a jsdom workflow test rather than a genuine Playwright browser/server-action/reload test. A local Supabase/Docker runtime and browser harness are needed to close that compliance gap.
- pgTAP/lint remain unexecuted due unavailable Docker/DB; re-run them after Docker Desktop starts.

## Review fix follow-up

- Removed the accidental leading `+` from the CLI-created migration; `supabase db reset` applied it successfully.
- Added timeline assignee/attempt rendering, stale-control refresh coverage, serialized/deduplicated event cursor updates, and `router.refresh()` reconciliation after incoming events so server run state/controls/steps/output update.
- Team selection now displays and initializes the selected team's configured memory allowance, retaining the 15% default before selection and warning only above 15%.
- `npx supabase test db`: PASS (5 files, 73 tests). `npx supabase db lint --level warning`: no schema errors.
- Web tests (14), deterministic E2E (1), typecheck, lint, and build passed after the fixes. The E2E remains jsdom rather than browser Playwright; a real browser/server-action harness is still outstanding.

## Browser E2E follow-up

- Replaced the jsdom workflow with Playwright. It starts the real Next app in `AGENT_OS_DEMO_MODE=1`, submits the actual `/tasks/new` form through its Server Action, invokes a demo-only non-production completion endpoint, reloads `/runs/[runId]`, and verifies the persisted completed output.
- Demo runs now use a typed `globalThis` singleton so the runtime survives Next module boundaries. The completion endpoint returns 404 unless demo mode is enabled and the process is not production.
- `npm run e2e -- tests/e2e/run-workflow.spec.ts`: PASS (1 browser test).

## Event stream and frozen attribution follow-up

- Event transport now latches concurrent notifications, drains all full 100-event pages, deduplicates by sequence, and resets the polling handle after stopping so later disconnects restart fallback polling.
- Historical assignees are resolved from each run's immutable `config_snapshot` rather than mutable `agents` rows.
- Focused timeline tests, typecheck, lint, and production build passed.

## Subscription race and portability follow-up

- Subscription now performs cursor catch-up before polling stops, while disposed callbacks cannot revive polling after cleanup.
- Playwright configuration uses managed Chromium by default; an executable may be supplied with `PLAYWRIGHT_EXECUTABLE_PATH` only when required by the host.
- Web suite (14), browser E2E (1), typecheck, lint, and build passed.

## Final lifecycle follow-up

- Polling now stops after subscription catch-up only while the channel is still subscribed; cleanup marks the no-client fallback disposed before cancelling it.
- Root lint/build forwarding and all requested verification commands passed.
