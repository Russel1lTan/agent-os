import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createRunSnapshot, type Agent, type Team } from "@agent-os/domain";
import type {
  GenerateRequest,
  GenerateResult,
  ModelRuntime,
} from "@agent-os/model-runtime";
import {
  RunVersionConflictError,
  SupabaseQueueRepository,
  type QueueItem,
} from "@agent-os/persistence";
import {
  createPostgresExecutor,
  type CloseableSqlExecutor,
} from "../../../packages/persistence/src/supabase/sql-executor.js";

import { executeClaimedRun } from "./execute-run.js";
import { SupabaseExecutionStore } from "./supabase-execution-store.js";

const DATABASE_URL = process.env.AGENT_OS_TEST_DATABASE_URL;
const OWNER_ID = "10000000-0000-4000-8000-000000000100";
const AGENT_ID = "20000000-0000-4000-8000-000000000100";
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
       execute 'alter table public.run_messages disable trigger run_messages_append_only';
       delete from public.run_events
       where run_id in (
         '60000000-0000-4000-8000-000000000397',
         '60000000-0000-4000-8000-000000000398',
         '60000000-0000-4000-8000-000000000399'
       );
       delete from public.runs
       where id in (
         '60000000-0000-4000-8000-000000000397',
         '60000000-0000-4000-8000-000000000398',
         '60000000-0000-4000-8000-000000000399'
       );
       delete from public.tasks
       where id in (
         '50000000-0000-4000-8000-000000000397',
         '50000000-0000-4000-8000-000000000398',
         '50000000-0000-4000-8000-000000000399'
       );
       execute 'alter table public.run_messages enable trigger run_messages_append_only';
       execute 'alter table public.run_events enable trigger run_events_append_only';
     exception when others then
       execute 'alter table public.run_messages enable trigger run_messages_append_only';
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
      controlExecutor = createPostgresExecutor(DATABASE_URL!, 1);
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
      await workerExecutor.query(`
        drop trigger if exists agent_os_test_fail_control_settlement
          on public.queue_items;
        drop function if exists public.agent_os_test_fail_control_settlement();
      `);
      await removeFixture(workerExecutor);
      await Promise.all([workerExecutor.close(), controlExecutor.close()]);
    });

    it("rolls back atomic pause settlement when queue completion fails, then retries cleanly", async () => {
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
      let planningRequests = 0;
      let synthesisRequests = 0;
      const executionObjectives: string[] = [];
      const runtime: ModelRuntime = {
        async generate<T>(
          request: GenerateRequest<T>,
        ): Promise<GenerateResult<T>> {
          if (request.purpose === "planning") {
            planningRequests += 1;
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
                  {
                    id: "review",
                    agentId: AGENT_ID,
                    objective: "Review",
                    completionCriteria: "Review evidence",
                    dependsOn: ["research"],
                  },
                ],
              }),
              usage: {
                inputTokens: 0,
                cachedInputTokens: 0,
                outputTokens: 0,
              },
            };
          }
          if (request.purpose === "execution") {
            const objective = request.messages.at(-1)?.content ?? "";
            const label = objective.includes("Objective: Review")
              ? "Review"
              : "Research";
            executionObjectives.push(label);
            if (label === "Review" && executionObjectives.length === 2) {
              markStarted();
              await release;
            }
            return {
              value: request.schema.parse({
                output: `${label} output`,
                summary: `${label} summary`,
              }),
              usage: {
                inputTokens: 0,
                cachedInputTokens: 0,
                outputTokens: 0,
              },
            };
          }
          if (request.purpose === "review") {
            return {
              value: request.schema.parse({
                decision: "accept",
                feedback: "Ready",
                summary: "Accepted",
              }),
              usage: {
                inputTokens: 0,
                cachedInputTokens: 0,
                outputTokens: 0,
              },
            };
          }
          synthesisRequests += 1;
          return {
            value: request.schema.parse({ output: "Final answer" }),
            usage: {
              inputTokens: 0,
              cachedInputTokens: 0,
              outputTokens: 0,
            },
          };
        },
      };
      const memory = {
        listCandidates: async () => [],
        save: async <T>(item: T) => item,
      };
      const audits = { saveAttemptAudit: async () => undefined };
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
      const readRunStatus = async () =>
        (
          await workerExecutor.query<{ status: string }>(
            "select status from public.runs where id = $1",
            [RUN_ID],
          )
        )[0]?.status;
      const readQueueStatus = async () =>
        (
          await workerExecutor.query<{ status: string }>(
            "select status from public.queue_items where id = $1",
            [QUEUE_ID],
          )
        )[0]?.status;
      const readLeaseMetadata = async () => {
        const row = (
          await workerExecutor.query<{
            lease_owner: string | null;
            lease_token: string | null;
            lease_expires_at: string | null;
          }>(
            `select lease_owner, lease_token, lease_expires_at
             from public.queue_items where id = $1`,
            [QUEUE_ID],
          )
        )[0];
        return {
          leaseOwner: row?.lease_owner ?? null,
          leaseToken: row?.lease_token ?? null,
          leaseExpiresAt: row?.lease_expires_at ?? null,
        };
      };
      const countRunPausedEvents = async () =>
        Number(
          (
            await workerExecutor.query<{ count: string }>(
              "select count(*)::text as count from public.run_events where run_id = $1 and event_type = 'run_paused'",
              [RUN_ID],
            )
          )[0]?.count ?? "0",
        );

      const execution = executeClaimedRun(
        {
          runtime,
          store,
          memory,
          audits,
        },
        queueItem,
      );
      await started;
      await controlExecutor.query(
        `update public.runs
         set status = 'pause_requested', version = version + 1, updated_at = now()
         where id = $1 and status = 'running'`,
        [RUN_ID],
      );
      await workerExecutor.query(`
        create or replace function public.agent_os_test_fail_control_settlement()
        returns trigger
        language plpgsql
        as $trigger$
        begin
          if new.id = '${QUEUE_ID}'::uuid and new.status = 'completed' then
            raise exception 'forced queue settlement failure';
          end if;
          return new;
        end;
        $trigger$;
        create trigger agent_os_test_fail_control_settlement
        before update on public.queue_items
        for each row execute function public.agent_os_test_fail_control_settlement();
      `);
      releaseModel();

      try {
        await expect(execution).rejects.toThrow(
          /forced queue settlement failure/u,
        );
        await expect(readRunStatus()).resolves.toBe("pause_requested");
        await expect(readQueueStatus()).resolves.toBe("leased");
        await expect(countRunPausedEvents()).resolves.toBe(0);
      } finally {
        await workerExecutor.query(`
          drop trigger if exists agent_os_test_fail_control_settlement
            on public.queue_items;
          drop function if exists public.agent_os_test_fail_control_settlement();
        `);
      }

      const secondExecution = executeClaimedRun(
        {
          runtime,
          store,
          memory,
          audits,
        },
        queueItem,
      );

      await expect(secondExecution).resolves.toBeUndefined();
      await expect(readRunStatus()).resolves.toBe("paused");
      await expect(readQueueStatus()).resolves.toBe("completed");
      await expect(readLeaseMetadata()).resolves.toEqual({
        leaseOwner: null,
        leaseToken: null,
        leaseExpiresAt: null,
      });
      await expect(countRunPausedEvents()).resolves.toBe(1);
      expect(planningRequests).toBe(1);
      expect(executionObjectives).toEqual(["Research", "Review"]);

      const pausedRun = (
        await workerExecutor.query<{ version: number }>(
          "select version from public.runs where id = $1",
          [RUN_ID],
        )
      )[0];
      await controlExecutor.query(
        "select set_config('request.jwt.claim.sub', $1, false)",
        [OWNER_ID],
      );
      await controlExecutor.query("set role authenticated");
      try {
        const resumed = await controlExecutor.query<{
          status: string;
          version: number;
        }>("select result.* from public.control_run($1, $2, 'resume') result", [
          RUN_ID,
          pausedRun?.version,
        ]);
        expect(resumed[0]?.status).toBe("ready");
      } finally {
        await controlExecutor.query("reset role");
      }

      const resumedQueueItem = await new SupabaseQueueRepository(
        workerExecutor,
      ).claim("resume-worker", 60);
      expect(resumedQueueItem).not.toBeNull();
      await executeClaimedRun(
        { runtime, store, memory, audits },
        resumedQueueItem!,
      );

      await expect(readRunStatus()).resolves.toBe("completed");
      expect(planningRequests).toBe(1);
      expect(executionObjectives).toEqual(["Research", "Review", "Review"]);
      expect(synthesisRequests).toBe(1);
    });

    it.each([
      { boundary: "append" as const, suffix: "397", control: "pause" as const },
      { boundary: "step" as const, suffix: "398", control: "cancel" as const },
    ])(
      "settles a real two-connection $control race at the $boundary boundary",
      async ({ boundary, suffix, control }) => {
        const taskId = `50000000-0000-4000-8000-000000000${suffix}`;
        const runId = `60000000-0000-4000-8000-000000000${suffix}`;
        const queueId = `70000000-0000-4000-8000-000000000${suffix}`;
        const leaseToken = `90000000-0000-4000-8000-000000000${suffix}`;
        const stepId = `80000000-0000-4000-8000-000000000${suffix}`;
        await workerExecutor.query(
          "insert into public.tasks (id, owner_id, team_id, goal) values ($1, $2, $3, $4)",
          [taskId, OWNER_ID, TEAM_ID, `${control} at ${boundary}`],
        );
        await workerExecutor.query(
          `insert into public.runs (
             id, owner_id, task_id, config_snapshot, plan, status, version,
             input_token_budget, memory_budget_percent
           ) values ($1, $2, $3, $4::jsonb, '{"steps":[]}'::jsonb, 'running', 4, $5, $6)`,
          [runId, OWNER_ID, taskId, snapshot(), 2_000, 15],
        );
        await workerExecutor.query(
          `insert into public.queue_items (
             id, owner_id, run_id, status, lease_owner, lease_token,
             execution_id, lease_expires_at, idempotency_key
           ) values ($1, $2, $3, 'leased', 'boundary-worker', $4, $5,
             now() + interval '5 minutes', $6)`,
          [
            queueId,
            OWNER_ID,
            runId,
            leaseToken,
            `a0000000-0000-4000-8000-000000000${suffix}`,
            `run:${runId}:boundary`,
          ],
        );
        if (boundary === "step") {
          await workerExecutor.query(
            `insert into public.run_steps (
               id, owner_id, run_id, assignee_agent_id, position, kind,
               objective, completion_criteria, plan_step_key
             ) values ($1, $2, $3, $4, 0, 'execution', 'Research', 'Return evidence', 'research')`,
            [stepId, OWNER_ID, runId, AGENT_ID],
          );
        }
        await controlExecutor.query(
          `update public.runs
           set status = $2, version = version + 1, updated_at = now()
           where id = $1`,
          [runId, `${control}_requested`],
        );

        const store = new SupabaseExecutionStore(workerExecutor);
        const fence = { queueItemId: queueId, leaseToken };
        const message = {
          messageKey: `boundary:${boundary}`,
          stepId: boundary === "step" ? stepId : null,
          senderKind: "agent" as const,
          senderAgentId: AGENT_ID,
          recipientAgentIds: [],
          messageType: "result" as const,
          content: "Boundary output",
          summary: "Boundary summary",
          metadata: {},
        };
        const mutation =
          boundary === "append"
            ? store.appendMessage(fence, runId, message)
            : store.completeStepWithMessage(
                fence,
                runId,
                stepId,
                message.content,
                message,
              );
        await expect(mutation).rejects.toBeInstanceOf(RunVersionConflictError);
        await expect(
          store.settleRequestedControl(fence),
        ).resolves.toMatchObject({
          state: { status: control === "pause" ? "paused" : "cancelled" },
        });
        await expect(
          workerExecutor.query<{ status: string }>(
            "select status from public.queue_items where id = $1",
            [queueId],
          ),
        ).resolves.toMatchObject([{ status: "completed" }]);
        if (boundary === "step") {
          await expect(
            workerExecutor.query<{ status: string; output: string | null }>(
              "select status, output from public.run_steps where id = $1",
              [stepId],
            ),
          ).resolves.toMatchObject([{ status: "pending", output: null }]);
        }
      },
    );
    it("settles a real cancelled database query without leaking its pool", async () => {
      const cancellationExecutor = createPostgresExecutor(DATABASE_URL!, 1);
      const controller = new AbortController();
      const pending = cancellationExecutor.query(
        "select pg_sleep(30) /* agent_os_cancel_probe */",
        [],
        { signal: controller.signal },
      );
      const initialOutcome = await Promise.race([
        pending.then(
          () => "resolved" as const,
          () => "rejected" as const,
        ),
        new Promise<"pending">((resolve) =>
          setTimeout(() => resolve("pending"), 25),
        ),
      ]);
      expect(initialOutcome).toBe("pending");

      controller.abort(new Error("renewal cancelled"));

      try {
        const outcome = await Promise.race([
          pending.then(
            () => "resolved" as const,
            () => "rejected" as const,
          ),
          new Promise<"timed_out">((resolve) =>
            setTimeout(() => resolve("timed_out"), 2_500),
          ),
        ]);
        expect(outcome).toBe("rejected");
      } finally {
        await cancellationExecutor.close();
      }
      const activeProbeQueries = await workerExecutor.query<{ count: string }>(
        `select count(*)::text as count
         from pg_stat_activity
         where query like concat('%', 'agent_os_cancel', '_probe%')
           and state <> 'idle'`,
      );
      expect(activeProbeQueries[0]?.count).toBe("0");
    });
  },
);
