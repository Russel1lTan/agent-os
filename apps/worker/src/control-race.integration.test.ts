import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createRunSnapshot, type Agent, type Team } from "@agent-os/domain";
import type {
  GenerateRequest,
  GenerateResult,
  ModelRuntime,
} from "@agent-os/model-runtime";
import {
  createPostgresExecutor,
  type CloseableSqlExecutor,
  type QueueItem,
} from "@agent-os/persistence";

import { executeClaimedRun } from "./execute-run.js";
import { SupabaseExecutionStore } from "./supabase-execution-store.js";

const DATABASE_URL = process.env.AGENT_OS_TEST_DATABASE_URL;
const OWNER_ID = "10000000-0000-4000-8000-000000000100";
const AGENT_ID = "20000000-0000-4000-8000-000000000399";
const TEAM_ID = "30000000-0000-4000-8000-000000000100";
const TASK_ID = "50000000-0000-4000-8000-000000000399";
const RUN_ID = "60000000-0000-4000-8000-000000000399";
const QUEUE_ID = "70000000-0000-4000-8000-000000000399";
const LEASE_TOKEN = "90000000-0000-4000-8000-000000000399";

async function removeFixture(executor: CloseableSqlExecutor): Promise<void> {
  await executor.query(
    `do $cleanup$
     begin
       execute 'alter table public.run_events disable trigger run_events_append_only';
       delete from public.run_events
       where run_id = '60000000-0000-4000-8000-000000000399';
       delete from public.runs
       where id = '60000000-0000-4000-8000-000000000399';
       delete from public.tasks
       where id = '50000000-0000-4000-8000-000000000399';
       execute 'alter table public.run_events enable trigger run_events_append_only';
     exception when others then
       execute 'alter table public.run_events enable trigger run_events_append_only';
       raise;
     end
     $cleanup$;`,
  );
}

function snapshot() {
  const agent: Agent = {
    id: AGENT_ID,
    ownerId: OWNER_ID,
    name: "Race Coordinator",
    avatar: null,
    description: "Coordinates the race test",
    systemPrompt: "Coordinate safely.",
    model: {
      provider: "openai",
      model: "gpt-5",
      temperature: 0.2,
      maxOutputTokens: 2_000,
    },
    memoryPolicy: { allowedScopes: ["global"], budgetPercent: 15 },
    skillLinks: [],
    version: 1,
    archivedAt: null,
  };
  const team: Team = {
    id: TEAM_ID,
    ownerId: OWNER_ID,
    name: "Seed Team",
    description: "Exercises concurrent control",
    instructions: "Pause at safe boundaries.",
    coordinatorAgentId: AGENT_ID,
    memoryBudgetPercent: 15,
    members: [
      {
        agentId: AGENT_ID,
        responsibility: "Coordinate",
        position: 0,
        canReceiveDelegation: true,
      },
    ],
    version: 1,
    archivedAt: null,
  };
  return createRunSnapshot({ team, agents: [agent], skills: [] });
}

describe.skipIf(DATABASE_URL === undefined)(
  "execution control race integration",
  () => {
    let workerExecutor: CloseableSqlExecutor;
    let controlExecutor: CloseableSqlExecutor;

    beforeAll(async () => {
      workerExecutor = createPostgresExecutor(DATABASE_URL!);
      controlExecutor = createPostgresExecutor(DATABASE_URL!);
      await removeFixture(workerExecutor);
      await workerExecutor.query(
        "insert into public.tasks (id, owner_id, team_id, goal) values ($1, $2, $3, $4)",
        [TASK_ID, OWNER_ID, TEAM_ID, "Pause while planning is in flight"],
      );
      await workerExecutor.query(
        `insert into public.runs (
           id, owner_id, task_id, config_snapshot,
           input_token_budget, memory_budget_percent
         ) values ($1, $2, $3, $4::jsonb, $5, $6)`,
        [RUN_ID, OWNER_ID, TASK_ID, snapshot(), 2_000, 15],
      );
      await workerExecutor.query(
        `insert into public.queue_items (
           id, owner_id, run_id, status, lease_owner, lease_token,
           execution_id, lease_expires_at, idempotency_key
         ) values (
           $1, $2, $3, 'leased', 'race-worker', $4, $5,
           now() + interval '5 minutes', $6
         )`,
        [
          QUEUE_ID,
          OWNER_ID,
          RUN_ID,
          LEASE_TOKEN,
          "a0000000-0000-4000-8000-000000000399",
          `run:${RUN_ID}:race`,
        ],
      );
    });

    afterAll(async () => {
      await removeFixture(workerExecutor);
      await Promise.all([workerExecutor.close(), controlExecutor.close()]);
    });

    it("consumes a pause committed by a second session while the model is gated", async () => {
      const store = new SupabaseExecutionStore(workerExecutor);
      await expect(store.findRun(RUN_ID)).resolves.toMatchObject({
        snapshot: {
          schemaVersion: 1,
          team: { coordinatorAgentId: AGENT_ID },
        },
      });
      let markStarted!: () => void;
      const started = new Promise<void>((resolve) => {
        markStarted = resolve;
      });
      let releaseModel!: () => void;
      const release = new Promise<void>((resolve) => {
        releaseModel = resolve;
      });
      const runtime: ModelRuntime = {
        async generate<T>(
          request: GenerateRequest<T>,
        ): Promise<GenerateResult<T>> {
          markStarted();
          await release;
          return {
            value: request.schema.parse({
              steps: [
                {
                  id: "research",
                  agentId: AGENT_ID,
                  objective: "Research",
                  completionCriteria: "Return evidence",
                  dependsOn: [],
                },
              ],
            }),
            usage: {
              inputTokens: 0,
              cachedInputTokens: 0,
              outputTokens: 0,
            },
          };
        },
      };
      const queueItem: QueueItem = {
        id: QUEUE_ID,
        ownerId: OWNER_ID,
        runId: RUN_ID,
        stepId: null,
        idempotencyKey: `run:${RUN_ID}:race`,
        attemptCount: 1,
        leaseOwner: "race-worker",
        leaseToken: LEASE_TOKEN,
        executionId: "a0000000-0000-4000-8000-000000000399",
        leaseExpiresAt: "2099-01-01T00:00:00.000Z",
        leaseRemainingMs: 60_000,
        payload: {},
      };

      const execution = executeClaimedRun(
        {
          runtime,
          store,
          memory: {
            listCandidates: async () => [],
            save: async (item) => item,
          },
          audits: { saveAttemptAudit: async () => undefined },
        },
        queueItem,
      );
      await started;
      await controlExecutor.query(
        `update public.runs
         set status = 'pause_requested', version = version + 1, updated_at = now()
         where id = $1 and status = 'planning'`,
        [RUN_ID],
      );
      releaseModel();

      await expect(execution).resolves.toBeUndefined();
      await expect(
        workerExecutor.query<{ status: string }>(
          "select status from public.runs where id = $1",
          [RUN_ID],
        ),
      ).resolves.toEqual([{ status: "paused" }]);
      await expect(
        workerExecutor.query<{ status: string }>(
          "select status from public.queue_items where id = $1",
          [QUEUE_ID],
        ),
      ).resolves.toEqual([{ status: "completed" }]);
    });
  },
);
