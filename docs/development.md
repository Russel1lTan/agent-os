# Development

Use Node 24+ and npm 11+. Install dependencies with `npm ci`, then copy `.env.example` to `.env.local` and set the Supabase URL and publishable key for the web app. Do not put a service-role key or `OPENAI_API_KEY` in any `NEXT_PUBLIC_` variable.

Start the local Supabase stack with `npx supabase start`. Apply all local migrations and deterministic seed data with `npx supabase db reset`, then run the database suite with `npx supabase test db`. The local stack requires Docker.

For the control plane, run `npm run dev --workspace @agent-os/web`. For a no-credential browser workflow, start it with `AGENT_OS_DEMO_MODE=1`; the fake runtime never contacts OpenAI. Run `npm test` for unit and integration tests, and `npm run e2e` for fake-runtime browser workflows.

The worker process uses the server-only `OPENAI_API_KEY` when a real runtime is configured. Keep it in the worker deployment's secret store, never in browser code, `.env.example`, logs, events, or user-facing errors. Diagnostics pass through secret redaction before terminal failures are persisted or presented.
