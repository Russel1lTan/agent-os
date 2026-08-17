# Deployment

Deploy the web control plane and worker as separate processes. The web process receives only `NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`; it serves the authenticated Next.js app. The worker receives the database/service credentials it needs for its private queue functions and the server-only `OPENAI_API_KEY`. Never place service-role or OpenAI credentials in the web build, browser environment, or `NEXT_PUBLIC_` variables.

Before an application release, run the CI verification suite. Apply versioned Supabase migrations with `npx supabase db push` from a controlled release job after reviewing the migration list. Do not run `supabase db reset` against production: it is a local-development replay command and is destructive to local database state.

Health checks should confirm that the web process responds to authenticated navigation and that a worker can atomically claim a ready queue item. Monitor queued items, expired-lease recoveries, terminal failure codes, active runs, and model usage records. The Dashboard exposes the owner-scoped run, queue, and runtime signals already available through the repository/demo seams.

For rollback, redeploy the prior web and worker application versions while preserving the database. Forward-only database migrations must remain compatible with the immediately previous application version until that rollback window closes. Investigate failed migrations with backups and a reviewed corrective migration; do not reset or replace the production database as a rollback mechanism.
