# Task 10 implementation report

## Implemented

- Added `recovery.ts`: the sole worker-iteration boundary reuses durable queue claiming, preserves lease-loss behavior, emits safe terminal diagnostics, and reconstructs restart state from only completed, non-empty outputs.
- Added `redact.ts`: redacts API keys and bearer tokens, and maps terminal runtime failures to structured codes plus safe user summaries.
- Extended `executeClaimedRun` to resume `running` runs from durable plan/step state, skip completed steps, and reject dependencies without durable completed output. The memory selection path is unchanged, including its 15% cap.
- Added owner-scoped Dashboard health using real Supabase/demo run, queue, and usage data; it reuses the existing app shell and responsive layout.
- Added `.env.example`, development/deployment instructions, scoped Prettier checks, pinned Prettier, and CI covering lint/type/unit, Supabase reset/pgTAP, build, and fake-runtime Playwright workflows.

## RED evidence

`npm test -- --run apps/worker/src/recovery.test.ts` failed before implementation with `Cannot find module './recovery.js'`. A later executor restart regression failed with `Cannot START_PLANNING from running`, proving the pre-change worker could not resume a reclaimed run.

## GREEN/refactor evidence

- Focused recovery/worker suite: 17 tests passed.
- Restart execution now consumes the recovery-state helper; completed output is reused while `running` partial output is rerun.
- Restored original compact formatting in `globals.css` and `run-data.ts`, retaining only scoped Dashboard additions.

## Verification

- `npm run format:check` — pass.
- `npm run lint` — pass.
- `npm run typecheck` — pass.
- `npm test` — 86 passed, 2 skipped integration tests (no test database URL).
- `npx supabase db reset` — migrations and seed replayed successfully.
- `npx supabase test db` — 6 files, 83 tests, pass.
- `npm run build` — pass; `/dashboard` compiled as a dynamic route.
- `npm run e2e -- tests/e2e/recovery-workflow.spec.ts` — blocked: the installed Playwright Chromium executable is absent. The first sandboxed run also could not create Playwright/Next temporary files; elevated retry reached the concrete missing-browser diagnostic.

## Self-review and concerns

No RLS, grants, SECURITY DEFINER functions, schema, or memory budgeting behavior was weakened or changed. Secrets are redacted before terminal failure delivery. The Dashboard is backed by existing demo/Supabase data rather than placeholders. The remaining concern is the unavailable local Playwright browser, so the new browser workflow could not be executed locally; CI installs Chromium before running it.

## Review fix round 1

Root-cause review confirmed that durable run mutations have no lease identity: the database queue fence applies only at later queue operations. Restart code also copies its recovery output map, so rerun output cannot unblock a dependent. The audit RPC identifies attempts by reusable request key/index. These require a cohesive private lease-fenced mutation RPC plus production store implementation.

RED: added tests for `sb_secret_...`, a legacy service-role JWT, and ordinary text. `npm test -- --run apps/worker/src/recovery.test.ts` failed because the bare secret was returned. GREEN: added narrow key/JWT patterns; the same command passes 7/7. Remaining Critical/Important findings are not fixed in this partial round.

## Review fix round 1 — completion

### Root causes and RED evidence

- Lease ownership was represented only by reusable worker ID, and run/step/audit writes occurred outside the queue-row lock. `npx supabase test db supabase/tests/execution_fencing.test.sql` initially failed because `queue_items.lease_token` did not exist. The queue repository RED test likewise showed that claimed rows did not map a lease token or execution ID.
- The executor copied the recovery output map and always entered the queued planning path. `npm test -- --run apps/worker/src/execute-run.test.ts` failed four recovery cases: the rerun dependency could not unblock its dependent, and persisted `planning`, `ready`, and `synthesizing` runs attempted illegal `START_PLANNING` transitions.
- No production adapter implemented the fenced durable-write contract. `npm test -- --run apps/worker/src/supabase-execution-store.test.ts` failed with a missing-module error.
- Attempt uniqueness had no claim namespace. The audit repository RED test failed against the old unfenced RPC/API, and the pgTAP replay case proved a same-request callback after reclaim could not be distinguished from the prior real request.
- Dashboard health equated configuration with health. The new health test initially failed because observed `healthy`, `degraded`, and `unknown` states and owner-scoped evidence did not exist.
- The unquoted Prettier script failed under a POSIX shell with `syntax error near unexpected token '('`. The fake-runtime recovery browser test initially expected three recovered steps but observed only one, proving it was still a normal happy-path demo.

### GREEN implementation

- Migration `20260817055442_fence_execution_claims.sql` was created with `npx supabase migration new fence_execution_claims` before editing. Every claim/reclaim now generates a fresh opaque `lease_token` and `execution_id`, including same-worker reclaim. Private SECURITY INVOKER functions lock the queue row and validate the exact token plus an unexpired lease in the same transaction before transitions/events, plan writes, step start/completion/output, final output, paired retrieval/usage audit, pause, and terminal queue writes. Old unfenced mutation functions were removed.
- Private functions use `search_path=''`; PUBLIC, `anon`, and `authenticated` execute are revoked; only `service_role` receives execute plus the required underlying table privileges. This follows current Supabase guidance to prefer invoker rights where table privileges suffice, set explicit search paths, and revoke the default PUBLIC function execute privilege.
- `ExecutionFence` is mandatory at the TypeScript mutation boundary. `QueueItem` carries both opaque IDs; queue terminal operations use the token. The production `SupabaseExecutionStore` is composed by `createProductionExecuteRunDependencies`, and its test verifies that every mutation starts with queue-item ID plus token. The demo store implements the same contract.
- Durable plan and logical step keys are persisted. Recovery loading is required and fenced. `planning` redoes planning, `ready` resumes the saved plan, `running` reuses only completed non-empty output while rerunning partial work in the same mutable map, and `synthesizing` redoes synthesis only from complete durable outputs.
- Attempt audit identity includes the claim `execution_id`: duplicate callbacks remain idempotent within a claim, while a real retry after reclaim records a new pair. Retrieval and usage are inserted by one function so invalid usage rolls back both rows.
- Dashboard health is based on recent owner-scoped run/queue/usage observations: recent durable activity is healthy, stale leases or recent failures are degraded, and no proof is unknown. Fake/server configuration is labeled separately. The restart demo persists a completed outline, a partial running research step, and a pending dependent review, then verifies that recovery skips/reruns/continues correctly.
- CI now quotes all formatter paths, starts and resets Supabase before the full test command, sets `AGENT_OS_TEST_DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:54322/postgres`, runs the integration-inclusive Vitest suite, then pgTAP, build, Chromium installation, and fake-runtime E2E.
- Commit `3ff8d24` redaction behavior remains covered: Supabase `sb_secret_...` keys and legacy service-role JWTs are redacted while ordinary text stays readable.

### Database and workflow evidence

- Focused pgTAP after the fencing migration: `npx supabase test db supabase/tests/execution_fencing.test.sql` — 26/26 passed. It proved same-worker reclaim rotates both opaque IDs, stale transition/step/queue writes are rejected without partial events or rows, current-token writes succeed, invalid usage rolls back the retrieval pair, within-claim callbacks deduplicate, after-reclaim attempts create a distinct audit namespace, and function privileges exclude browser roles. A final optimistic-version-conflict assertion was then added, bringing the file plan to 27; the session's external elevated-command quota prevented a fresh Docker-backed rerun of that final assertion.
- Focused executor/store/health tests — 39/39 passed after the fixes.
- Real postgres.js queue and audit integration tests — 2/2 passed, including same-worker expiry/reclaim, typed old-token rejection, new-token completion, and fenced audit persistence.
- Full integration-inclusive command: `$env:AGENT_OS_TEST_DATABASE_URL='postgresql://postgres:postgres@127.0.0.1:54322/postgres'; npm test` — 25 files, 95 tests passed.
- `npm run typecheck` — passed, including the web workspace.
- `npm run lint` — passed.
- `npm run format:check` — passed; all scoped files match Prettier, and the quoted command is POSIX-executable.
- Chrome-backed E2E reached the three-step recovered state, durable outline, fresh research, reviewed research, and recovered final output. Its last run failed only because the final-output text matched both the rendered paragraph and a textarea; the locator was narrowed to `section.final-output`. A rerun after that selector-only fix was unavailable because the same external elevated-command quota was exhausted.
- `npm run build` was attempted but the sandbox denied opening `apps/web/.next/trace-build` with `EPERM`; the exhausted external elevated-command quota prevented a retry. This was an environment write denial rather than a TypeScript/compiler diagnostic.

### Self-review

- `rg` found no non-test consumer of `RunRepository.transition`, `appendEvent`, `NewRunEvent`, or `RunVersionConflictError`. `@agent-os/persistence` is a private `0.1.0` workspace package. Narrowing `RunRepository` to its used read-only contract was therefore intentional: keeping the removed methods would retain an exported unfenced durable-write path after the old database functions were removed. All execution writes now go through the required fenced production store, while the existing `findById` contract remains covered.
- The new React UI adds no client effects or duplicate request waterfalls; independent health queries run concurrently, remain owner-scoped, and preserve the accepted dashboard layout. The fake-runtime extension reuses the existing run-detail/timeline surfaces and introduces no image assets.
- No browser role gained a durable-write privilege, no memory budget behavior changed, and no partial output can satisfy a dependency. `progress.md` was not edited.

### Remaining verification concern

The only unclosed verification is a fresh local rerun of the now-27-case focused pgTAP file, the selector-corrected Chrome E2E, and production build. Their prior runs either passed the core behavior or failed only at the documented environment/selector boundary; CI is configured to execute all three from a clean Supabase/Chromium environment.

Implementation commit: `08de63a` (`fix: fence durable execution claims`). The evidence/report update is committed separately so the implementation commit remains independently reviewable.
