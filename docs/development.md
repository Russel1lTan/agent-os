# Development

Use Node 24+ and npm 11+. Install dependencies with `npm ci`, then copy `.env.example` to `.env.local` and set the Supabase URL and publishable key for the web app. Do not put a service-role key or `OPENAI_API_KEY` in any `NEXT_PUBLIC_` variable.

Start the local Supabase stack with `npx supabase start`. Apply all local migrations and deterministic seed data with `npx supabase db reset`, then run the database suite with `npx supabase test db`. The local stack requires Docker.

For the control plane, run `npm run dev --workspace @agent-os/web`. For a no-credential browser workflow, start it with `AGENT_OS_DEMO_MODE=1`; the fake runtime never contacts OpenAI. Run `npm test` for unit and integration tests, and `npm run e2e` for fake-runtime browser workflows.

Open `/tasks` to see the newest owner-scoped Runs, filter them by status or frozen Team, create a task through `New task`, and reopen any Run with `View run`. A Run opens on the `Collaboration` tab, which shows the durable Coordinator planning, delegation, Agent result, review, optional revision, synthesis, and final messages as a read-only group conversation. Switch to `Timeline` for lifecycle events and execution-step status. Users cannot inject messages into an active Run.

Each execution step receives exactly one Coordinator review and no more than one revision. The full collaboration record is retained for human audit, but later model calls do not replay the full chat. Agents receive only the task material relevant to their step, accepted dependency summaries, and revision feedback when applicable; result and review summaries are produced inside the existing structured response. This keeps retrieval and long-term context token use bounded so the token budget remains available for task work.

Demo mode and real mode share the same production orchestration path and Run UI, but differ at their boundaries:

- `AGENT_OS_DEMO_MODE=1` uses deterministic, process-local, owner-isolated state and `FakeRuntime`. It requires no OpenAI or database credential, makes no provider request, and is intended for local product exploration and browser tests. Restarting the web process clears demo history.
- Real mode persists owner-scoped Runs, messages, events, and usage in Supabase. Start the separate worker with server-only `AGENT_OS_DATABASE_URL` and `OPENAI_API_KEY`; model calls then use OpenAI and record their audited token usage. Never expose either credential to the browser.

The worker is a separate executable process. Build and verify its no-network startup contract with `npm run build --workspace @agent-os/worker` and `npm run smoke --workspace @agent-os/worker`. To run real local queue work, set the server-only `AGENT_OS_DATABASE_URL` (the local default is `postgresql://postgres:postgres@127.0.0.1:54322/postgres`) and `OPENAI_API_KEY`, then run `npm run start --workspace @agent-os/worker`. The smoke command requires neither credential and never calls OpenAI.

Worker tuning is optional: `AGENT_OS_WORKER_ID`, `AGENT_OS_WORKER_MAX_CONNECTIONS` (1–10), `AGENT_OS_WORKER_LEASE_SECONDS` (15–3600), bounded poll delays, retry delay, and maximum attempts all have validated defaults in `.env.example`. The worker renews an owned lease while a provider call is active and aborts at the database-provided lease deadline. `SIGINT` and `SIGTERM` stop polling, abort in-flight model work, and close the bounded Postgres pool.

Keep `OPENAI_API_KEY` and `AGENT_OS_DATABASE_URL` in the worker deployment's secret store, never in browser code, logs, events, or user-facing errors. Diagnostics pass through secret redaction before terminal failures are reported. Never place either value in a `NEXT_PUBLIC_` variable.
