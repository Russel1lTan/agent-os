# Agent OS Release Blockers Design

## Purpose

Close the five Important findings left by the Agent OS MVP final scoped review without expanding MVP product scope. The change hardens OpenAI request construction, durable control settlement, lease liveness, worker listener cleanup, and terminal queue disposition.

## Constraints

- Preserve the OpenAI-only provider boundary and user-defined model identifiers.
- Preserve the durable Supabase queue, per-claim lease fencing, owner scoping, sequential execution, and external-model-calls-outside-transactions rules.
- Keep privileged worker functions private, `SECURITY INVOKER`, schema-qualified with an empty `search_path`, and executable only by `service_role`.
- Maintain the queue-row-then-run-row lock order for every worker transaction that touches both records.
- Do not add another queue service, model provider, external integration, or Local Agent Bridge capability.
- Per user direction, verification is limited to the six focused groups in this document. Do not run the complete TypeScript suite, complete pgTAP suite, production builds, or Chrome E2E regression.

## 1. Model Capability Policy

Replace the negative reasoning-model regex with a positive temperature-capability policy.

- Send `temperature` only for explicitly recognized GPT-4.1 and GPT-4o text-model aliases or dated snapshots.
- Continue validating an explicitly configured value as a finite number from 0 through 2.
- Omit `temperature` for GPT-5 family models, o-series models, Codex models, and every unknown or future model identifier.
- Continue sending `max_output_tokens` independently when it is valid.

This is fail-closed: a newly introduced model may temporarily lose an optional sampling preference, but it cannot receive an unsupported request parameter merely because its identifier was unknown when Agent OS shipped.

## 2. Atomic Requested-Control Settlement

Replace the worker's read-then-two-write pause/cancel path with one private database function, `private.settle_execution_control`.

The function will:

1. Lock the leased queue row and validate its opaque lease token and unexpired deadline.
2. Lock the owner-matched Run row.
3. Return no row when the Run is not in `pause_requested` or `cancel_requested`.
4. Transition `pause_requested` to `paused`, or `cancel_requested` to `cancelled`, increment the Run version, and write the corresponding event.
5. Mark the queue item `completed` and clear all lease metadata in the same transaction.
6. Return the resulting Run status and version.

The TypeScript execution store exposes this as one operation. Safe-boundary checks call it directly instead of reading requested control and then separately transitioning the Run and queue item. This removes the crash window rather than compensating for it later.

## 3. Authoritative Lease Windows and Cancellable Renewal

Queue claims and renewals will return both the lease expiry timestamp and a remaining-duration value calculated by PostgreSQL from its own clock. Worker timers use the returned duration rather than subtracting the Worker wall clock from a database timestamp.

The Worker schedules its safety deadline before the authoritative expiry. The margin is deterministic and bounded: twenty percent of the remaining window, capped at five seconds and never less than one millisecond for a positive window. Each successful renewal replaces both the renewal timer and safety deadline.

`SqlExecutor.query` accepts an optional `AbortSignal`. The postgres.js implementation attaches one abort handler to the pending query, requests best-effort query cancellation, and removes the handler in `finally`. `QueueRepository.renew` accepts and forwards that signal. When execution finishes, shutdown begins, lease ownership is lost, or the safety deadline fires, the Worker aborts the in-flight renewal and does not retain an unresolved renewal task or timer.

## 4. Polling Listener Lifecycle

The production polling delay has one completion function shared by timeout and abort paths. Completion clears the timer, removes the abort listener, and resolves exactly once. Therefore every normal delay cycle releases its listener instead of retaining it until process shutdown.

## 5. Terminal-Compatible Exhaustion

Change the exhausted-run callback from a side-effect-only `void` contract to an explicit disposition.

- A non-terminal executable Run is atomically transitioned to `failed`; the callback returns `dead`, and the recovery layer dead-letters the queue item.
- A `completed`, `failed`, or `cancelled` Run is acknowledged using the terminal-compatible queue RPC; the callback returns `handled`, and the recovery layer performs no subsequent queue mutation.
- If terminal acknowledgement or the terminal-state read fails, the callback throws. The recovery layer must not execute `queue.dead`; the leased item remains recoverable after expiry.

This also repairs normal completion when the Run transition commits but queue completion encounters a transient non-lease error.

## Error Handling and Security

- SQLSTATE `55000` remains the typed lost-lease signal and never causes queue mutation by the stale worker.
- SQLSTATE `40001` remains the optimistic Run-version conflict signal outside the new atomic settlement function.
- The new function is created via a versioned Supabase migration, has explicit schema qualification and empty `search_path`, revokes execution from `PUBLIC`, `anon`, and `authenticated`, and grants only `service_role`.
- No OpenAI or database secret enters browser state, snapshots, logs, events, or test fixtures.
- Provider requests remain outside database transactions.

## Focused Verification Contract

Only the following verification groups are required for this follow-up:

1. **New-model parameter matrix:** known GPT-4.1/GPT-4o models retain valid temperature, while GPT-5 dotted aliases, Codex/o-series, snapshots, and unknown identifiers omit it; output caps remain independent.
2. **Polling listener count:** repeated completed waits leave no accumulated abort listeners and shutdown still resolves an active wait.
3. **Hung-renewal cancellation:** a renewal that does not resolve is aborted and cleaned up before the database lease expiry safety boundary.
4. **Real two-connection pause race:** one connection requests pause while another executes; the atomic settlement leaves exactly `paused + completed queue`, with one event and no leased orphan.
5. **Crash recovery:** reclaim of relevant paused, terminal, and expired-lease states is deterministic and does not repeat completed model work.
6. **Terminal acknowledgement failure:** a transient non-lease acknowledgement failure never dead-letters a terminal Run; a later reclaim can acknowledge it successfully.

Each behavior is implemented test-first: the focused test must fail for the expected missing behavior before production code changes, then pass after the minimal fix. The migration receives focused pgTAP privilege and atomicity assertions plus the real two-connection integration test. No live OpenAI request is permitted.

## Completion Criteria

The follow-up is complete when all five findings are represented by a failing-then-passing focused test, the six requested verification groups pass, the scoped diff contains no unrelated changes, and a focused code review finds no remaining load-bearing issue in these paths.
