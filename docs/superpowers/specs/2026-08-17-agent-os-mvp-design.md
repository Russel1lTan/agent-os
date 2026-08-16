# Agent OS MVP Design

**Date:** 2026-08-17  
**Status:** Approved for implementation

## 1. Purpose

Agent OS is a single-user system for defining reusable AI agents, combining them into teams, and running durable multi-step tasks. Agents and teams are data, not hard-coded roles. The MVP uses OpenAI exclusively while preserving clean runtime boundaries for later expansion.

The product must spend context tokens primarily on task reasoning. Long-term memory and historical retrieval are deliberately constrained, measurable, and optional.

## 2. MVP Scope

### Included

- Dynamic Agent Builder: create, edit, duplicate, archive, and restore agents.
- Reusable Skill definitions that contribute instruction modules to agents.
- Dynamic Team Builder with reusable agents and one configurable Coordinator.
- Sequential team execution: plan, delegate, execute, review, and synthesize.
- Durable task queue and resumable runs.
- Run timeline with step state, outputs, errors, retries, and token usage.
- Pause, resume, cancel, and retry controls at safe step boundaries.
- Explicitly saved global, Agent, and Team memories.
- Token-efficient memory retrieval with a default 15% input-context budget.
- Single-user ownership with `owner_id` retained on top-level records.
- OpenAI-only model runtime through a provider-neutral internal interface.

### Excluded

- Gmail, Google Calendar, GitHub, or other external integrations.
- Full Windows Local Agent Bridge and arbitrary local command execution.
- Parallel agent debates, unrestricted agent-to-agent chat, or cyclic delegation.
- Automatic promotion of arbitrary conversations into long-term memory.
- Multi-user organizations, invites, sharing, billing, and role administration.
- Arbitrary executable Skill plugins. MVP Skills are reusable instruction modules.

## 3. Success Criteria

The MVP is successful when a user can:

1. Create custom agents with instructions, Skills, model settings, and memory policy.
2. Add the same agent to multiple teams and select any eligible member as Coordinator.
3. Submit a goal to a team and observe a durable, sequential execution timeline.
4. Close and reopen the web page without losing execution state.
5. Pause, resume, cancel, or retry a run without duplicating completed steps.
6. Save a reviewed result as scoped long-term memory.
7. See retrieval tokens, task-input tokens, output tokens, and their proportions.
8. Keep memory/history injection at or below 15% of the planned input budget by default.

## 4. Architecture

The system uses three boundaries.

### Web Control Plane

A TypeScript web application provides Agent and Team builders, task creation, approvals, run controls, timelines, and token dashboards. It reads durable state and subscribes to run events. It never owns long-running execution state.

### Supabase Durable State

Postgres stores configuration, immutable run snapshots, the task queue, leases, events, memory, approvals, and usage records. Realtime updates notify the web interface. Database constraints enforce ownership, valid state transitions where practical, and idempotency keys.

### Agent Worker

A separate TypeScript worker claims queued work with a lease, retrieves bounded context, invokes OpenAI, persists results, and advances the run state machine. The worker may initially run in the cloud. A later Windows Local Bridge will implement the same worker protocol without changing the control plane.

## 5. Core Components

### Agent Builder

An Agent contains a name, avatar, description, system instructions, model configuration, execution limits, enabled Skills, memory scope, retrieval budget, and archived state. Agent deletion is archival so historical runs remain understandable.

### Skill Library

A Skill is a versioned instruction module with a name, description, instruction text, tags, and archived state. Agent-to-Skill membership is many-to-many and ordered. Skills cannot execute code in the MVP.

### Team Builder

A Team contains a goal description, ordered members, exactly one eligible Coordinator, team instructions, and memory policy. An Agent may belong to many teams. Member records describe the member's responsibility and delegation eligibility.

### Task and Run Service

A Task represents the user's goal and selected Team. A Run represents one execution attempt. Creating a Run freezes snapshots of the selected Team, Agents, Skills, prompts, model settings, and budgets. Later configuration edits never alter historical runs.

### Orchestrator

The Coordinator first produces a bounded sequential plan. Each plan step names one member, its goal, required prior outputs, and completion criteria. The orchestrator rejects cycles and caps plan depth. It advances one step at a time and synthesizes the final answer after required steps complete.

### Memory Service

Long-term memory is explicit. A user may save an approved summary from a run at global, Agent, or Team scope. Each memory stores provenance, tags, importance, token estimate, timestamps, and version. Raw run history remains available but is not long-term memory by default.

## 6. Data Model

The initial logical entities are:

- `profiles`: single-user identity and preferences.
- `agents`: editable Agent definitions with `owner_id` and archival state.
- `skills`: reusable, versioned instruction modules.
- `agent_skills`: ordered many-to-many membership.
- `teams`: Team definitions and Coordinator reference.
- `team_members`: ordered Agent membership, responsibility, and eligibility.
- `tasks`: user goals, selected Team, priority, and current status.
- `runs`: execution attempt, immutable configuration snapshot, budgets, and status.
- `run_steps`: ordered plan and execution steps with assignee snapshots.
- `run_events`: append-only state, output, error, approval, and usage events.
- `queue_items`: claimable work, lease owner, lease expiry, attempt count, and idempotency key.
- `memory_items`: scoped approved summaries with provenance and token estimate.
- `retrieval_logs`: candidate counts, selected memories, reasons, timings, and token totals.
- `usage_records`: model, request class, input, cached input, output, and estimated cost.
- `approvals`: requested action, risk metadata, decision, and expiry.

All mutable top-level records use timestamps and optimistic concurrency versions. Run events are append-only. Configuration records referenced by historical runs are archived rather than hard-deleted.

## 7. Run State Machine

A Run moves through:

`queued → planning → ready → running → synthesizing → completed`

Alternate states are:

- `pause_requested → paused → queued` on resume.
- `cancel_requested → cancelled` at the next safe boundary.
- `waiting_for_approval → queued` after approval.
- Any active state may enter `failed` when retries are exhausted.

Each Run Step moves through:

`pending → leased → running → completed`

or `running → retry_wait → pending`, and may end as `failed`, `skipped`, or `cancelled`.

Workers use expiring leases and idempotency keys. A worker that loses its lease may not commit a state transition. Retrying a completed step returns the stored result unless the user explicitly creates a new attempt.

## 8. Prompt and Context Assembly

Context is assembled in deterministic layers:

1. System safety and runtime contract.
2. Agent instructions and ordered Skill modules.
3. Team role and current delegated objective.
4. Minimal required outputs from prior steps.
5. Retrieved long-term memory within its fixed budget.
6. Current user goal and required response schema.

Run history is referenced by identifier and summarized before inclusion. Full raw history is loaded only for an explicit drill-down or when a step directly depends on it.

## 9. Token-Efficient Memory

The default memory and historical-context allowance is 15% of the planned input budget. The user may override this per Agent or Team. The system reserves the remainder for instructions, task inputs, intermediate work, and output headroom.

Retrieval follows a low-cost funnel:

1. Filter by owner and allowed scope.
2. Filter by status, tags, source, and recency where applicable.
3. Rank the reduced candidate set using lexical relevance, importance, and recency.
4. Use semantic similarity only when lexical selection is insufficient.
5. Deduplicate overlapping memories and prefer compact summaries.
6. Pack selected fragments until the hard memory-token budget is reached.

The service never silently exceeds the memory budget. If no useful memory fits, it injects none. Every retrieval records candidate counts, selected items, token estimates, and the memory-to-task token ratio.

Memory maintenance merges near-duplicates, creates shorter rollups for clusters, and retains provenance links to originals. Originals remain retrievable on demand but are not normally injected.

## 10. OpenAI Runtime Boundary

Application code calls an internal `ModelRuntime` interface rather than calling an SDK from UI or orchestration code. The interface supports structured generation, streaming events, usage reporting, cancellation, retry classification, and model capability metadata.

The MVP implements only `OpenAIRuntime`. Provider is fixed to `openai` in user-visible configuration. Model identifiers and runtime parameters remain data so supported OpenAI models can change without database redesign.

OpenAI credentials remain server-side and are never stored in browser-readable state or run snapshots.

## 11. Error Handling and Recovery

- Transient provider and network failures retry with bounded exponential backoff and jitter.
- Rate limits respect provider retry guidance and keep the step durable.
- Invalid structured output receives a limited repair attempt before failing visibly.
- Authentication, policy, and invalid-request errors do not retry automatically.
- Lease expiry returns unfinished work to the queue without duplicating committed results.
- Every terminal failure stores a user-readable summary and structured diagnostic metadata.
- The UI distinguishes delayed, retrying, paused, approval-waiting, failed, and cancelled states.
- Partial step output is marked incomplete and is never treated as a successful dependency.

## 12. Security and Permissions

- All database access is owner-scoped even though the MVP has one user.
- Privileged queue and worker operations use server-only credentials.
- User-supplied prompts are data and cannot override runtime safety contracts.
- Secrets are excluded from logs, snapshots, events, and model-visible context.
- Approval records and run events provide an audit trail for future external actions.
- The MVP has no arbitrary shell, filesystem, email, calendar, or repository write tools.

## 13. User Experience

The primary navigation contains Dashboard, Agents, Skills, Teams, Tasks, Runs, and Memory.

- Builders use clear forms with duplicate, archive, and restore actions.
- Team editing makes Coordinator and member responsibilities explicit.
- Task creation shows the selected Team and estimated execution limits.
- The Run page shows current status, sequential steps, assigned agents, outputs, retries, and token usage.
- Memory-saving is a deliberate review action with editable summary, scope, tags, and importance.
- Token reporting separates memory/history, task input, cached input, and generated output.

## 14. Testing Strategy

- Unit tests cover state transitions, plan validation, prompt assembly, token packing, retrieval ranking, and retry classification.
- Database tests cover constraints, owner isolation, leases, idempotency, and archival behavior.
- Runtime contract tests use a deterministic fake model implementation.
- Integration tests run a complete Coordinator-to-member-to-synthesis workflow with injected failures.
- UI tests cover Agent creation, Team composition, task submission, timeline updates, controls, and memory saving.
- A memory regression fixture verifies that retrieved context stays within 15% by default and that task content is never evicted to make room for memory.

## 15. Delivery Slices

1. Repository foundation, shared types, configuration, and local developer environment.
2. Supabase schema, ownership policies, queue primitives, and generated types.
3. Agent, Skill, and Team CRUD with validation and archival.
4. Task, Run, event timeline, and durable worker state machine using a fake runtime.
5. OpenAI runtime adapter, structured Coordinator planning, delegation, and synthesis.
6. Explicit memory saving, token-efficient retrieval, and usage dashboards.
7. Pause, resume, cancel, retry, recovery tests, and deployment readiness.

## 16. Deferred Extension Points

The Local Agent Bridge will later claim the same queue protocol and advertise capabilities. External tools will use explicit permission declarations and approvals. Additional model providers, if ever enabled, will implement `ModelRuntime`; they are not part of the MVP.
