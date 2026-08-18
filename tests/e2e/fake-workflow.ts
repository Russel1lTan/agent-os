import type {
  TimelineEvent,
  TimelineStep,
} from "../../apps/web/src/features/runs/run-timeline";

type RunRecord = {
  id: string;
  events: TimelineEvent[];
  steps: TimelineStep[];
  snapshot: { frozenAt: string };
  queueItem: { idempotencyKey: string; status: "queued" | "completed" };
};

export function createDeterministicWorkflow() {
  const runs = new Map<string, RunRecord>();
  let taskCount = 0;

  return {
    async submit({ goal }: { goal: string }) {
      const id = `run-${taskCount + 1}`;
      taskCount += 1;
      runs.set(id, {
        id,
        snapshot: { frozenAt: "2026-08-17T00:00:00.000Z" },
        queueItem: { idempotencyKey: `run:${id}:initial`, status: "queued" },
        events: [
          {
            sequence: 1,
            eventType: "task_queued",
            createdAt: "2026-08-17T00:00:00.000Z",
            payload: { message: `Queued: ${goal}` },
          },
        ],
        steps: [
          {
            id: `${id}-step-1`,
            position: 0,
            objective: goal,
            status: "pending",
            output: null,
            assigneeName: "Deterministic agent",
            attemptCount: 0,
          },
        ],
      });
      return { id };
    },

    async process(id: string) {
      const run = runs.get(id);
      if (!run) throw new Error(`Unknown run ${id}`);
      run.steps[0] = {
        ...run.steps[0]!,
        status: "completed",
        output: "Deterministic brief",
      };
      run.events.push(
        {
          sequence: 2,
          eventType: "step_completed",
          createdAt: "2026-08-17T00:01:00.000Z",
          payload: { message: "Step completed" },
        },
        {
          sequence: 3,
          eventType: "run_completed",
          createdAt: "2026-08-17T00:02:00.000Z",
          payload: {},
        },
      );
      run.queueItem.status = "completed";
    },

    async refresh(id: string) {
      const run = runs.get(id);
      if (!run) throw new Error(`Unknown run ${id}`);
      return {
        events: structuredClone(run.events),
        steps: structuredClone(run.steps),
        taskCount,
        runCount: runs.size,
        queueItemCount: [...runs.values()].length,
        snapshotCount: [...runs.values()].filter(
          (candidate) => candidate.snapshot.frozenAt.length > 0,
        ).length,
      };
    },
  };
}
