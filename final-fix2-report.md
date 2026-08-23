# Persisted Collaboration Plan Boundary Report

Date: 2026-08-24
Base: `1aca8ab`
Implementation commit: `fix: bound persisted collaboration plans`

## Outcome

Coordinator plans are now rejected before execution whenever any generated stable collaboration key would exceed the database's 200-character message-key envelope or the exact worker planning transcript would exceed the 100,000-character message-content envelope. The database caps were not weakened.

## Contract alignment

- Added shared collaboration persistence maxima for message content (100,000) and message keys (200).
- Derived the maximum Coordinator step ID (181) from the real `step:<id>:legacy-result` envelope, the longest stable key produced by execution and rolling-upgrade recovery.
- The same bounded ID schema now governs step IDs and dependency references; dependencies are capped at the maximum seven prior steps in an eight-step plan.
- Step objective and completion criteria remain individually capped at 10,000 characters.
- Coordinator plans additionally validate the complete serialized planning message, using the same exported formatter called by the worker.
- Every step-scoped stable message/request key is now built through one typed helper for delegation, initial execution/result, review, revision execution/result, and legacy recovery.

## RED evidence

The focused pre-implementation run produced the two intended failures:

- A 182-character schema-valid step ID generated `step:<id>:legacy-result` at 201 characters, but the plan schema accepted it.
- A schema-valid eight-step plan generated the real planning transcript at 100,001 characters, but the plan schema accepted it.

The exact accepted controls already passed: a 181-character ID generates a 200-character longest key, and the constructed maximum aggregate plan serializes to exactly 100,000 characters.

## GREEN evidence

Focused verification:

- Domain boundary plus complete execute-run collaboration suites: 2 files, 37 tests passed.
- Boundary coverage includes step ID 181/182, dependency ID and count 7/8, objective and criteria 10,000/10,001, and planning transcript 100,000/100,001.
- Existing planning replay, sequential collaboration, one-review/one-revision behavior, pause/cancel races, durable recovery, and legacy rolling-upgrade recovery remain green.
- Focused `run_messages` pgTAP: 1 file, 50 tests passed against the unchanged database caps.

Fresh release matrix:

| Gate                                      | Result                                     |
| ----------------------------------------- | ------------------------------------------ |
| `npm run format:check`                    | PASS                                       |
| `npm run lint`                            | PASS                                       |
| `npm run typecheck`                       | PASS                                       |
| `AGENT_OS_TEST_DATABASE_URL=... npm test` | PASS — 38 files, 210 tests                 |
| `npx supabase test db`                    | PASS — 8 files, 178 tests                  |
| `npm run build`                           | PASS — worker and Next.js production build |
| installed-Chrome `npm run e2e`            | PASS — 5 tests                             |
| `git diff --check`                        | PASS                                       |

## Repository and security audit

- No database cap, RLS policy, RPC privilege, lease fence, idempotency behavior, or control-race handling was weakened.
- Deterministic invalid plans fail at model/schema validation before any collaboration persistence call.
- Summary-only dependency handoffs and bounded legacy recovery remain unchanged.
- No prompt, credential, chain-of-thought, or unredacted diagnostic persistence was introduced.
- The pre-existing user change in `apps/web/next-env.d.ts` was not edited, staged, reverted, or committed.
