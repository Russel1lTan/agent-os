# Agent OS

[![CI](https://github.com/Russel1lTan/agent-os/actions/workflows/ci.yml/badge.svg)](https://github.com/Russel1lTan/agent-os/actions/workflows/ci.yml)

Agent OS is a full-stack platform for defining reusable AI agents, combining them into teams, and running multi-step tasks that a Coordinator agent plans, delegates, reviews and synthesises.

**Stack:** TypeScript · Next.js · Supabase (PostgreSQL, RLS, pgTAP) · OpenAI API · Vitest · Playwright · GitHub Actions

![Agent OS walkthrough: create a task, watch the Coordinator plan, delegate, review and synthesise, then inspect the timeline](docs/screenshots/demo.gif)

<table><tr>
<td><img src="docs/screenshots/timeline.png" alt="Run timeline with token budget"></td>
<td><img src="docs/screenshots/teams.png" alt="Team builder"></td>
</tr><tr>
<td align="center">Run timeline and token budget</td>
<td align="center">Team builder</td>
</tr></table>

_Recorded in the credential-free demo mode: a task goes to a two-agent team, and the Coordinator plans, delegates, requests one revision and synthesises the final brief._

## What it does

- **Agent and Team Builder.** Agents, reusable Skills and Teams are stored as data rather than hard-coded roles. You can create, edit, duplicate and archive them.
- **Coordinated execution.** A Coordinator plans the task, then delegates each step to a specialist agent. It reviews every step once and allows at most one revision before synthesising the final answer.
- **Durable runs.** Runs go through a database-backed queue handled by a separate worker process. They have leases, retries and crash recovery, and can be paused, resumed or cancelled at safe step boundaries.
- **Bounded context.** Agents receive only the task material relevant to them, summaries of accepted dependencies, and revision feedback. They never get the full chat history. Long-term memory retrieval is capped by a token budget.
- **Auditability.** The full collaboration transcript and every model call's token usage are stored, owner-scoped and append-only.
- **Demo mode.** `AGENT_OS_DEMO_MODE=1` swaps in a deterministic fake model runtime. You can run the whole UI without an OpenAI key or a database.

## Architecture

```
apps/
  web/        Next.js control plane (agents, teams, tasks, run history, collaboration view)
  worker/     Background executor: leases runs, calls the model runtime, records results
packages/
  domain/         Pure orchestration logic: runs, teams, memory budget, snapshots
  model-runtime/  Provider-neutral interface + OpenAI and fake runtimes
  persistence/    Ports and Supabase adapters
supabase/
  migrations/     13 SQL migrations with row-level security
  tests/          pgTAP database tests
tests/e2e/        Playwright browser workflows
```

Security boundaries:

- Database and OpenAI credentials stay server-side, in the worker only. The browser never receives them.
- Row-level security keeps each owner's data isolated.
- The message log can only be appended to, through a privileged database function.

## Quality

The CI pipeline runs these steps on every push: format check, lint, type check, unit and integration tests (Vitest, real Postgres), pgTAP database tests, build, a worker smoke test, then Playwright end-to-end tests.

## How it was built

This is a solo project, built with AI coding agents. My part was:

- the product design and architecture;
- the design specs and implementation plans in `docs/`;
- the security model (database row-level security and server-only secrets);
- the test strategy;
- reviewing and accepting every change.

The agents wrote most of the code against those specs. CI enforces every quality gate.

## Run it locally

Requires Node 24+, npm 11+ and Docker (for local Supabase).

```bash
npm ci
cp .env.example .env.local

# Credential-free demo
AGENT_OS_DEMO_MODE=1 npm run dev --workspace @agent-os/web

# Full stack
npx supabase start && npx supabase db reset
npm test && npx supabase test db
npm run e2e
```

See [docs/development.md](docs/development.md) and [docs/deployment.md](docs/deployment.md) for details. Design specs and implementation plans are in [docs/superpowers/](docs/superpowers/).
