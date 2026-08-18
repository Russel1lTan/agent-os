import type { QueueItem } from "@agent-os/persistence";

import type { ExecuteRunStore } from "./execute-run.js";
import type { SafeWorkerError } from "./recovery.js";

export type ExhaustedDisposition = "dead" | "handled";

type ExhaustionStore = Pick<
  ExecuteRunStore,
  "findRun" | "transition" | "acknowledgeTerminalQueueItem"
>;

export async function handleExhaustedRun(
  store: ExhaustionStore,
  item: QueueItem,
  error: SafeWorkerError,
): Promise<ExhaustedDisposition> {
  const run = await store.findRun(item.runId);
  if (run === null) {
    throw new Error(`Exhausted run ${item.runId} was not found`);
  }
  const fence = {
    queueItemId: item.id,
    leaseToken: item.leaseToken,
  };
  if (["completed", "failed", "cancelled"].includes(run.state.status)) {
    await store.acknowledgeTerminalQueueItem(
      fence,
      run.state.status as "completed" | "failed" | "cancelled",
    );
    return "handled";
  }
  if (
    ![
      "planning",
      "ready",
      "running",
      "synthesizing",
      "waiting_for_approval",
    ].includes(run.state.status)
  ) {
    throw new Error(`Cannot fail exhausted run from ${run.state.status}`);
  }
  await store.transition(
    fence,
    item.runId,
    run.state,
    { type: "FAIL" },
    "run_failed",
    {
      code: error.code,
      userSummary: error.userSummary,
      diagnostic: error.diagnostic,
    },
  );
  return "dead";
}
