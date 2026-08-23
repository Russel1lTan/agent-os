# Run History and Agent Collaboration Chat Design

## Goal

Make every task discoverable after creation and expose the actual multi-agent collaboration behind a Run as a durable, read-only group conversation. The feature must preserve the existing fenced worker guarantees and spend model context on task work rather than replaying complete chat history.

## Scope

This version delivers all of the following together:

- A `/tasks` history page with a clear `New task` action.
- Owner-scoped Run history with Team, goal, status, timestamps, and aggregate token usage.
- Stable links from history rows to `/runs/{runId}`.
- The existing execution Timeline, retained as the operational view.
- A new collaboration chat on the Run page showing real coordinator delegation, member responses, coordinator review, one optional revision, handoffs, synthesis, and final answer.
- Realtime-or-polling updates for both events and collaboration messages.
- A deterministic multi-agent demo flow, not the current single-agent-only demo completion.

The chat is read-only in this version. Users create the task and observe the agents; they do not inject messages into an active Run. The system never stores or displays hidden chain-of-thought, raw provider requests, system prompts, credentials, or unredacted worker diagnostics.

## Product Behavior

### Task history

The primary navigation points `Tasks` to `/tasks`. The page lists the newest 50 owner-scoped Runs and provides status and Team filters. Each row contains:

- Task goal.
- Team name from the immutable Run snapshot.
- Run status.
- Created and last-updated timestamps.
- Total input, cached-input, and output tokens.
- A `View run` link.

The page has a prominent `New task` link to `/tasks/new`. An empty state explains how to create the first task.

### Run detail

The Run detail page has two complementary activity views:

- **Collaboration** is the default and renders durable messages as a group conversation.
- **Timeline** renders lifecycle events and durable execution steps.

Token usage, controls, final output, and memory-saving actions remain available. A `Back to tasks` link makes the Run recoverable without browser history.

### Collaboration protocol

The worker persists messages that correspond to actual orchestration actions:

1. The Coordinator posts a planning summary after the durable plan is saved.
2. Before each step, the Coordinator delegates the objective and completion criteria to the assigned Agent.
3. The Agent returns a structured result containing a full output and a concise handoff summary.
4. The Coordinator reviews the result using a structured decision: `accept` or `revise`, plus concise feedback and a review summary.
5. If revision is requested, the Agent receives only its objective, its prior output, and the review feedback, then returns one revised result. There is never more than one revision round per step.
6. Accepted summaries are available to dependent Agents; full prior chat is not replayed.
7. The Coordinator posts a synthesis-start message and a final-answer message.

Dependencies still determine execution order. The group-chat presentation does not imply concurrent turns where the durable plan requires sequencing.

## Token-Efficient Context Policy

- Full message content is stored for human audit but is never automatically replayed as conversation history.
- Each Agent result and Coordinator review produces its summary inside the existing structured model response; there is no separate summarization request.
- A step receives only the task goal, relevant memory pack, its objective and criteria, accepted summaries/outputs from declared dependencies, and review feedback when revising.
- The Coordinator review receives the step objective, criteria, and candidate output only.
- Synthesis receives accepted step summaries plus the accepted full step outputs already required to produce the final answer.
- Message retrieval for UI never contributes to model input-token accounting.
- All new provider attempts continue through the existing atomic usage/retrieval audit path.

## Data Model

Add append-only `public.run_messages`:

```text
id uuid primary key
sequence bigint identity unique
owner_id uuid
run_id uuid
step_id uuid nullable
message_key text
sender_kind coordinator | agent | system
sender_agent_id uuid nullable
recipient_agent_ids uuid[]
message_type planning | delegation | result | review | revision | handoff | synthesis | final
content text
summary text
metadata jsonb
created_at timestamptz
unique (run_id, message_key)
```

Foreign keys include owner-aware Run and Agent relationships. `sender_kind = system` requires a null sender Agent; coordinator/agent messages require an Agent. Content and summary must be non-empty and bounded. Messages are immutable through an append-only trigger.

RLS permits an authenticated owner to select only their rows. Browser roles receive no insert/update/delete privilege. Worker writes use private, `SECURITY INVOKER`, empty-`search_path`, service-role-only functions with the existing opaque queue-item/lease-token fence.

### Fenced persistence

The worker store gains explicit methods:

```ts
appendMessage(fence, runId, message): Promise<void>
completeStepWithMessage(fence, runId, stepId, output, message): Promise<void>
completeRunWithMessage(fence, runId, finalOutput, message): Promise<void>
```

All functions lock queue row then owner-matched Run row. `message_key` makes retry/reclaim idempotent. Step completion plus accepted Agent message and Run completion plus final message are atomic. A stale lease produces SQLSTATE `55000` and writes nothing.

## Domain and Runtime Contracts

`AgentStepResultSchema` adds a required concise `summary`. A new `CoordinatorReviewSchema` returns:

```ts
{
  decision: "accept" | "revise";
  feedback: string;
  summary: string;
}
```

The Runtime request class adds `review`, so usage records and model-attempt audits distinguish review calls. Temperature/output-token capability behavior remains unchanged.

The worker uses stable message keys derived from the Run phase and plan-step key, for example `step:{key}:delegation`, `step:{key}:result:0`, `step:{key}:review`, and `step:{key}:result:1`.

## Web Read Models and APIs

`loadRunHistory(ownerId, filters)` returns the owner-scoped latest 50 Runs and aggregates usage without exposing server credentials.

`loadRunDetail` adds Team identity and initial collaboration messages. The incremental Run API returns both events and messages after independent sequence cursors. Supabase Realtime subscribes to `run_events` and `run_messages`; polling remains the fallback when no client is configured or Realtime is reconnecting.

The UI maps Agent IDs through the frozen Run snapshot so renamed or archived Agents keep their historical names and avatars.

## Demo Mode

Demo submission snapshots the selected demo Team and all its Agents. Completion uses the existing `FakeRuntime` and production `executeClaimedRun` path with deterministic responses for planning, member execution, review, optional revision, and synthesis. The resulting Run contains at least two distinct Agent senders so the collaboration UI is demonstrably multi-agent.

Demo state remains owner-isolated and process-local. History and incremental activity use the same read-model shapes as Supabase mode.

## Error Handling and Recovery

- Message writes are part of durable execution. A transient write failure leaves the queue item retryable and idempotent keys prevent duplicate chat entries.
- A lost lease cannot append, complete a step, or publish a final answer.
- Recovery loads the durable plan and completed steps. Existing message keys allow the worker to replay a partially completed phase without duplicate messages.
- If the Coordinator review call fails retryably, normal queue retry behavior applies. A non-retryable exhausted Run persists the existing redacted terminal diagnostic; no raw error is copied into chat.
- A revision result is not considered complete until its output and message commit atomically.

## Testing

- Domain tests cover result summaries and review decisions.
- Worker tests prove the message order, two-Agent participation, one-revision maximum, summary-only dependency context, retry idempotency, recovery, and lease fencing.
- pgTAP covers table shape, append-only behavior, RLS, service-role-only function execution, idempotent keys, atomic step/final commits, and stale-fence rollback.
- Web unit tests cover history mapping/filtering, chat grouping, Agent identity from snapshots, empty states, and cursor merging.
- Demo E2E creates a task, returns to Tasks history, reopens the Run, observes two Agent names and review/revision messages, switches to Timeline, and sees final output/token usage.
- Existing model parameter, listener, recovery, control-race, memory-budget, and terminal-acknowledgement regression groups remain green.

## Non-Goals

- User-authored messages during an active Run.
- Unbounded autonomous debate.
- Parallel model calls for independent plan steps.
- Editing or deleting collaboration records.
- Persisting provider chain-of-thought or raw prompts.
