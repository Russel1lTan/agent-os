# Agent OS MVP — final review fix report

Date: 2026-08-18

Branch: `feature/agent-os-mvp`

Starting implementation HEAD: `62995fc`

## Outcome

All ten external-review findings were verified against the implementation before changes. All ten were technically valid; no pushback was justified. Findings 1–5, 7, 8, and 10 have focused GREEN automated evidence in this environment. Finding 9's tooling contract is GREEN, while the required mechanical full-workspace rewrite is delegated to the root session because Prettier's Windows replace operation was sandbox-blocked. Finding 6 has a committed 390px browser regression and a constrained CSS fix, but its rendered GREEN run is likewise delegated because the Next development server could not acquire its lock in this sandbox.

No live OpenAI request was made.

## Finding-by-finding technical evaluation

### 1. Deployable worker lifecycle — confirmed and fixed

Evaluation: `apps/worker/src/main.ts` composed repositories and exposed one recovery iteration, but there was no executable process lifecycle, environment validation, bounded pool, polling loop, shutdown path, production build/start script, or no-network executable smoke.

RED evidence: four newly added lifecycle assertions failed against the original entry point/package contract (bounded server-only configuration, polling/backoff, executable smoke, and production lifecycle composition).

Implementation:

- Added Zod-validated server-only worker configuration with bounded pool, lease, polling, retry, and attempt settings.
- Kept database/OpenAI secrets behind private fields so configuration serialization cannot expose credential values.
- Composed a bounded Postgres executor, `SupabaseQueueRepository`, OpenAI Responses runtime, fenced execution store, memory repository, and atomic audit repository.
- Added bounded exponential idle/error backoff, retry exhaustion handling, safe structured/redacted logs, signal propagation, and deterministic connection shutdown.
- Added `build`, `start`, and no-network `smoke` worker scripts; root build now includes the worker; CI runs the worker smoke after build.
- Kept provider calls outside database transactions. All durable writes remain per-operation fenced calls.

GREEN evidence: the worker main focused suite passed 11 tests; the later real-DB worker/persistence run passed 63 tests across 13 files. Production TypeScript typecheck passed. The production emit/smoke still requires the root environment because sandboxed `tsc -b` could not write `dist`/`.tsbuildinfo`.

### 2. Skills/model settings were inert — confirmed and fixed

Evaluation: execution sent agent system prompts but did not apply immutable skill links/instructions, temperature, or max-output limits.

RED evidence: new execution/runtime assertions observed missing ordered skill messages and missing OpenAI request parameters.

Implementation:

- Builds the instruction stack exclusively from the immutable run snapshot: agent system prompt first, then linked snapshot skills sorted by `position`.
- Rejects a dangling snapshot skill link rather than reading mutable current definitions.
- Extends `GenerateRequest` with `temperature` and `maxOutputTokens`, validates both, and maps them to Responses API `temperature` and `max_output_tokens`.
- Conservatively omits temperature for known reasoning model families that do not accept it while preserving the output limit.

GREEN evidence: combined execution, memory, and OpenAI runtime focused tests passed 31 assertions, including ordered snapshot instructions, parameter validation/mapping, and reasoning-model omission.

### 3. Control races could strand/dead-letter runs — confirmed and fixed

Evaluation: requested states present when a queue claim started were not consumed; optimistic run-version conflicts surfaced as generic failures; a pause/cancel committed while a model call was in flight could be retried/dead-lettered; cancelling a paused run queued terminal work with no legal recovery path.

RED evidence: six control/terminal focused assertions initially failed. The new two-connection test demonstrated a control commit from session B while the worker's model call in session A was gated.

Implementation:

- Consumes `pause_requested`/`cancel_requested` immediately after loading a claimed run and at safe boundaries before/after model work.
- Translates only SQLSTATE `40001` plus the known `run version mismatch` message to `RunVersionConflictError`; unrelated serialization errors remain visible.
- On a transition conflict, reloads and consumes the requested control instead of treating it as an execution failure.
- Changes paused cancellation to an immediate terminal `cancelled` transition/event without inserting new queue work.
- Adds a real-Postgres, two-connection concurrency regression that gates the model call, commits pause from a second executor, and verifies a paused run plus completed compatible queue item rather than a raw conflict/dead letter.

GREEN evidence: control/terminal focused tests passed 17 assertions; selected pgTAP passed 70 assertions across the three modified SQL suites; the real-DB race test passed.

### 4. Lease liveness/provider deadline — confirmed and fixed

Evaluation: a long model call could outlive the fixed lease; there was no renewal RPC/repository method, authoritative renewed deadline, or abort before lease expiry.

RED evidence: four lease/heartbeat focused assertions failed before implementation (renewal, lost-renewal fencing, hung renewal deadline, and shutdown interruption).

Implementation:

- Added fenced `private.renew_queue_item(queue_item_id, lease_token, lease_seconds)` and repository `renew` support.
- Renewal locks the queue row and requires a currently leased, matching, unexpired opaque token; it returns the authoritative database deadline.
- Recovery renews at one-third of the lease, resets its deadline from the database result, and passes one `AbortSignal` through the executor to OpenAI.
- Renewal rejection/reclaim aborts local execution as typed lease loss without mutating the queue; a hung renewal aborts at the last authoritative expiry; process shutdown interrupts without reschedule/dead-letter mutation.

GREEN evidence: lease repository/recovery focused runs passed 20 assertions, including fake-timer delayed work and reclaim races; the modified queue-leasing pgTAP suite passed as part of the 70-assertion selected SQL run.

### 5. Demo production boundary — confirmed and fixed

Evaluation: demo behavior was checked inconsistently, and some data/proxy paths honored `AGENT_OS_DEMO_MODE=1` even in production.

RED evidence: new production-flag tests failed because the central non-production module/branch did not exist and proxy/repository code bypassed Supabase.

Implementation:

- Added one central `isDemoMode()` which requires both `AGENT_OS_DEMO_MODE === "1"` and `NODE_ENV !== "production"`.
- Applied it consistently to authentication, Supabase proxy, definition repositories, run data, memory/dashboard-backed data, and the demo completion route.
- Removed duplicate production checks so the boundary has one implementation.

GREEN evidence: the focused demo boundary group passed 4 tests; the later combined web fix run passed 7 tests across 5 files. Production-mode proxy and definition-repository assertions prove Supabase is invoked when the demo flag is accidentally present.

### 6. 390px mobile overflow — confirmed and fixed, rendered verification pending

Evaluation: the narrow sidebar brand plus a no-wrap, min-content navigation could exceed the viewport. This matches the external review measurement (approximately 407px document width for a 375px client area).

RED evidence: the external rendered measurement is accepted as the RED observation. A Playwright regression now asserts exact equality of `documentElement.scrollWidth` and `clientWidth` at a 390x844 viewport and keeps primary navigation/Memory reachable.

Implementation:

- Adds `min-width: 0`/explicit width constraints at shell, sidebar, navigation, memory-list, and audit-detail boundaries.
- Allows narrow navigation wrapping, removes auto-margin pressure, makes fixed brand/icon elements non-growing, and hides only the brand text below 540px.
- Does not mask defects with global `overflow-x: hidden`.

Current evidence: TypeScript and ESLint are GREEN and `tests/e2e/mobile-shell.spec.ts` is committed. Rendered GREEN is not claimed: `npm run dev --workspace @agent-os/web -- --port 3100` reached startup but failed to acquire the Next lock with `Access Denied` in this sandbox. Root must run the focused Playwright command below.

### 7. Retrieval-audit details — confirmed and fixed

Evaluation: structured selected IDs/rejection reasons were persisted but the UI only rendered aggregate counts; the web mapping exposed rejection data as `unknown`.

RED evidence: two new data/UI assertions failed before structured normalization and rendering existed.

Implementation:

- Normalizes database JSON to non-empty `{ id, reason }` string pairs and independently validates query/selected-ID arrays.
- Renders keyboard-accessible `<details>` with selected IDs, structured rejection reasons, and explicit empty states.
- Uses overflow-safe wrapping for IDs/reasons.

GREEN evidence: the audit data/component focused group passed 3 tests; it is included in the later 5-file/7-test web run.

### 8. Candidate count semantics — confirmed and fixed

Evaluation: `RetrievalResult.candidateCount` was calculated after scope/eligibility filtering, while the persisted audit contract and UI wording treated it as total fetched candidates.

RED evidence: the regression expected 5 fetched candidates but observed the eligible subset.

Implementation: candidate count is captured from the full repository result before rejection filtering; rejection reasons continue to account for ineligible/budget-excluded items, preserving the persisted audit contract.

GREEN evidence: the focused memory-context assertion passes and was included in the 31-test runtime/memory run.

### 9. Comprehensive format coverage — confirmed and contract fixed; mechanical rewrite pending

Evaluation: root format scripts manually enumerated files, allowing maintained source to escape format verification.

RED evidence:

- The new tooling contract initially failed because `.prettierignore` did not exist and scripts were hand-enumerated.
- `npm run format:check` with the comprehensive command found approximately 75 currently unformatted maintained files, confirming the prior coverage gap.

Implementation:

- Replaced scripts with `prettier --write . --ignore-unknown` and `prettier --check . --ignore-unknown`.
- Added explicit exclusions for `node_modules`, `.next`, `dist`, coverage, Playwright/test reports, `.superpowers`, `.worktrees`, Supabase temporary state, TypeScript build info, and `package-lock.json`.
- Added a focused contract test that locks the broad command and every important generated/non-maintained exclusion.

GREEN evidence: `npm test -- --run apps/worker/src/tooling.test.ts` passed 1 file/1 test; full typecheck passed afterward.

Pending mechanical action: a sandboxed `npm run format` completed discovery but every needed rewrite failed with EPERM. An escalated retry produced no stdout and was interrupted after 1345.6 seconds. No partial file writes remained. Root must run `npm run format`, review/commit the mechanical changes, then run `npm run format:check`.

### 10. Terminal reclaim acknowledgement — confirmed and fixed

Evaluation: a crash after terminal run transition but before queue completion left reclaim with no idempotent terminal acknowledgement path.

RED evidence: reclaimed completed/cancelled/failed run tests and SQL acknowledgement assertions failed before the store/RPC existed.

Implementation:

- Claimed terminal runs skip all model work and invoke a fenced `private.acknowledge_terminal_queue_item` RPC.
- The RPC locks queue then run, verifies active unexpired token and matching owner/run, and permits only terminal run states.
- Compatible completed/cancelled work becomes queue `completed`; failed work becomes `dead`; lease fields are cleared atomically.
- Already-complete idempotency keys also complete the currently claimed queue item rather than returning with it leased.

GREEN evidence: parameterized terminal execution tests pass for all three terminal states and modified execution-fencing pgTAP passes as part of the selected 70 assertions.

## Migration, RLS, privilege, and locking review

Migration: `supabase/migrations/20260818081455_harden_worker_lifecycle.sql`, created first with `npx supabase migration new harden_worker_lifecycle` after consulting Supabase CLI help.

- Both new `private` functions are `SECURITY INVOKER` with `search_path = ''` and schema-qualified durable tables.
- `PUBLIC`, `anon`, and `authenticated` execute are explicitly revoked from both worker-only functions; only `service_role` is granted execute.
- `public.control_run` remains a narrowly scoped `SECURITY DEFINER` RPC because authenticated clients do not receive direct durable-table write grants. It derives ownership from `auth.uid()`, locks the owner-scoped run row, checks expected version, uses an empty search path, and is executable only by `authenticated` after revoking `PUBLIC`/`anon`.
- Renewal locks exactly one queue row and checks status, opaque lease token, and expiry before extension.
- Terminal acknowledgement locks queue then its owner-scoped run, matching the worker's queue-first ownership path and avoiding opposite lock ordering.
- Paused cancellation performs one terminal run update/event and deliberately creates no terminal queue item.
- pgTAP includes positive `service_role` execution and negative authenticated/anon/PUBLIC privilege assertions, plus stale/expired-token and state guards.
- The migration was applied locally with `npx supabase migration up --local`; the selected modified pgTAP files passed 70 assertions. A fresh reset, full pgTAP, and DB lint remain in the root verification matrix.

## Commands and observed results

Completed in this implementation session:

- Baseline `npm test`: 25 files passed, 2 database integration files skipped; 103 tests passed, 2 skipped.
- `npm test -- --run apps/worker/src packages/persistence/src` with `AGENT_OS_TEST_DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:54322/postgres`: 13 files passed, 63 tests passed, including real-DB control concurrency.
- Selected modified pgTAP suites (`queue_leasing`, `execution_fencing`, `run_submission_rpc`): 3 files/70 assertions passed after local migration apply.
- `npm test -- --run apps/web/src/lib/demo-mode.test.ts apps/web/src/lib/supabase/proxy.test.ts apps/web/src/lib/definition-repositories.test.ts apps/web/src/lib/memory-data.test.ts apps/web/src/features/memory/memory-list.test.tsx`: 5 files passed, 7 tests passed.
- `npm test -- --run apps/worker/src/tooling.test.ts`: 1 file passed, 1 test passed.
- `npm run lint`: passed.
- `npm run typecheck`: passed after all committed code/tooling changes.
- `git diff --check` on each staged commit: passed.

Not claimed as complete in this environment:

- Comprehensive format rewrite/check: sandbox file-replace EPERM; escalated retry was interrupted without output or partial writes.
- Worker production emit/smoke: sandbox denied writes to `dist`/`.tsbuildinfo`.
- Next production build and rendered browser tests: Next lock/build writes were denied by the sandbox.
- Fresh Supabase reset, full pgTAP, and DB lint were intentionally left to root after the interruption directive.

## Exact root verification matrix

Run from the worktree root, with no live OpenAI call:

```powershell
npm run format
npm run format:check
npm run lint
npm run typecheck

npx supabase db reset --local
$env:AGENT_OS_TEST_DATABASE_URL = 'postgresql://postgres:postgres@127.0.0.1:54322/postgres'
npm test
npx supabase test db --local
npx supabase db lint --local --level warning

npm run build --workspace @agent-os/worker
npm run smoke --workspace @agent-os/worker
npm run build --workspace @agent-os/web
npx playwright test tests/e2e/mobile-shell.spec.ts
npm run e2e
```

After `npm run format`, review and commit only the expected mechanical formatting changes. The smoke command exercises the built worker CLI in `--smoke` mode and makes no database or OpenAI connection.

## Commits

- `1ca51db` — `fix: apply immutable runtime configuration` (findings 2 and 8)
- `b456d23` — `fix: harden worker lifecycle and control fencing` (findings 1, 3, 4, and 10; migration/RPCs)
- `f3bf1f0` — `fix: enforce production data boundaries and mobile audit UI` (findings 5, 6, and 7)
- `bb279be` — `chore: enforce comprehensive workspace formatting` (finding 9 plus root worker build wiring)

## Concerns/open verification

1. The committed format contract intentionally exposes pre-existing unformatted maintained files. The mechanical rewrite and its resulting commit are still required before `format:check` can be GREEN.
2. The 390px overflow regression must be observed in a real browser; no rendered GREEN claim is made from static CSS alone.
3. Worker emit/smoke, Next production build, fresh-reset full pgTAP/DB lint, and full Chrome E2E remain required root checks.
4. No live OpenAI request should be introduced during verification; use only the committed no-network worker smoke and fake/demo E2E runtime.
