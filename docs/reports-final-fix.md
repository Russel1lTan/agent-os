# Final Agent Collaboration Fix Report

Date: 2026-08-24
Base: `b735759`
Implementation commits: `24e0ef2`, `411c3d8`

## Outcome

All seven final review findings are fixed across the domain contracts, worker/store, Supabase RPCs and migration, demo control plane, history UI, and Chrome regression suite. Existing lease fencing, append-only/RLS protection, retry idempotency, one-review/one-revision behavior, summary-only dependency context, and terminal settlement remain covered.

## Finding resolution

1. **Transient collaboration persistence failures**
   - Added a narrowly classified worker persistence error for SQL serialization/deadlock/connection exhaustion, SQLSTATE class `08`, and known transport codes/messages.
   - The store still maps lease loss and typed run-version conflicts first; deterministic validation such as `23514` is not retryable.
   - Recovery reschedules retryable persistence failures with the current lease token and backoff instead of exhausting/dead-lettering them.

2. **Append/step pause-cancel races**
   - `private.append_execution_message` and `private.complete_execution_step_with_message` now raise the same typed `40001 / run version mismatch` signal already used by final completion.
   - The Supabase store maps that signal to `RunVersionConflictError`.
   - The exported orchestration boundary catches the conflict, settles the authoritative requested control, and atomically releases/completes the queue item.
   - Real two-connection integration tests cover append+pause and step+cancel; the cancelled step remains pending with null output.

3. **Rolling-upgrade recovery**
   - The migration backfills bounded legacy result messages for completed steps without result/revision messages.
   - `load_execution_recovery` supplies a bounded 2,000-character fallback summary for completions that occur during rollout.
   - Runtime fallback detects both missing messages and migration-created legacy messages, appends an idempotent compatibility message when needed, and replaces downstream legacy full output with the bounded summary.
   - Running and synthesizing recovery tests cover both null-summary and SQL-fallback-summary states.

4. **Demo mutation owner isolation**
   - Demo completion now authenticates with `requireOwnerId` and passes `ownerId` into the mutation.
   - Demo completion and control both require `run.ownerId === ownerId`.
   - Unit and Chrome E2E coverage prove cross-owner denial. The E2E owner header is applied to the entire browser context so page actions and API requests share one identity.

5. **History facets on empty results**
   - Added a separate owner-scoped, unfiltered facet query/read model.
   - Empty filtered histories retain all available owner statuses and frozen teams.
   - Status/team links toggle their own selected facet while preserving the other; `All` resets both.

6. **390px mobile history filters**
   - History filters now wrap, allow long labels to break, and remain bounded by their container.
   - Chrome E2E verifies `flex-wrap: wrap` and no document-level horizontal overflow at a 390px viewport.

7. **Model/output/persistence contract alignment**
   - Shared collaboration content and summary maxima are 100,000 and 2,000 characters.
   - Agent and synthesis structured outputs reject content above the persistence envelope before a message write.
   - Agent model configuration/form input is bounded at 25,000 output tokens.
   - Domain and pgTAP tests cover exact-boundary acceptance and one-over rejection.

## RED evidence

- Domain boundary tests initially failed because 100,001-character agent/synthesis outputs and a 25,001-token model configuration were accepted.
- Store/recovery tests initially failed because append/step `40001` errors were raw, transport/serialization errors were not mapped retryable, and transient writes exhausted instead of rescheduling.
- Orchestration race tests initially rejected with raw `RunVersionConflictError`; legacy running/synthesizing recovery failed with `missing durable accepted summary`.
- The rollout fallback-summary variant initially produced no compatibility message, proving that a completion during deployment could still replay legacy full output.
- Web tests initially failed because facets were derived from filtered results and cross-owner demo control returned `{ ok: true }`.
- Chrome E2E initially exposed page-only owner headers causing authenticated completion `404`; the fixture was corrected to browser-context scope.
- The default parallel E2E run exposed the known process-local demo-state limitation; the suite is now deliberately serial and deterministic.

## GREEN evidence

Focused:

- Domain content/model envelope: 3 passed.
- Worker transient/conflict mapping and retry scheduling: 8 passed.
- Orchestration append/step races and rolling-upgrade recovery: 4 passed; extended legacy fallback: 2 passed.
- Real two-connection database races: 2 passed.
- History/demo web files: 20 passed, including 7 history facet tests.
- Focused `run_messages` pgTAP: 50 passed.

Fresh release matrix after commits:

| Gate                                      | Result                                                  |
| ----------------------------------------- | ------------------------------------------------------- |
| `npm run format:check`                    | PASS                                                    |
| `npm run lint`                            | PASS                                                    |
| `npm run typecheck`                       | PASS                                                    |
| `AGENT_OS_TEST_DATABASE_URL=... npm test` | PASS — 38 files, 207 tests                              |
| `npx supabase test db`                    | PASS — 8 files, 178 tests                               |
| `npm run build`                           | PASS — worker and Next.js production build              |
| installed-Chrome `npm run e2e`            | PASS — 5 tests, including owner denial and 390px layout |
| `git diff --check`                        | PASS                                                    |

The in-app Browser connection was attempted first as required, but its runtime could not start because the managed Windows sandbox helper returned `helper_unknown_error`. Browser validation therefore used the repository Playwright suite with installed Chrome at `C:\Program Files\Google\Chrome\Application\chrome.exe`; no browser dependency was downloaded.

## Security and repository audit

- Private RPCs remain `SECURITY INVOKER` with an empty `search_path` and existing service-role-only grants.
- Queue-row then owner-matched Run-row locking and opaque lease-token fencing remain intact.
- `run_messages` stays append-only, owner-RLS protected, parameterized, and idempotent by `(run_id, message_key)`.
- Cross-owner demo mutations return not-found semantics without revealing Run existence.
- No raw model prompts, chain-of-thought, credentials, or unredacted diagnostics were added to chat persistence.
- The pre-existing user change in `apps/web/next-env.d.ts` was never staged, reverted, or committed.
