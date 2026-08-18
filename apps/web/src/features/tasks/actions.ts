"use server";

import { IdSchema } from "@agent-os/domain";
import { z } from "zod";

import { requireOwnerId } from "@/lib/auth";
import { controlRun, submitTaskRun } from "@/lib/run-data";

const TaskInput = z.object({
  teamId: IdSchema,
  goal: z.string().trim().min(1).max(10_000),
  inputTokenBudget: z.coerce.number().int().positive().max(1_000_000),
  memoryBudgetPercent: z.coerce.number().int().min(0).max(50),
});
export type TaskActionState = {
  ok: boolean;
  fieldErrors: Record<string, string[]>;
  formError: string | null;
  runId?: string;
};
const EMPTY: TaskActionState = { ok: false, fieldErrors: {}, formError: null };

export async function createTaskAction(
  _previous: TaskActionState,
  formData: FormData,
): Promise<TaskActionState> {
  const parsed = TaskInput.safeParse({
    teamId: formData.get("teamId"),
    goal: formData.get("goal"),
    inputTokenBudget: formData.get("inputTokenBudget"),
    memoryBudgetPercent: formData.get("memoryBudgetPercent"),
  });
  if (!parsed.success)
    return {
      ...EMPTY,
      fieldErrors: Object.fromEntries(
        Object.entries(z.flattenError(parsed.error).fieldErrors).map(
          ([key, value]) => [key, value ?? []],
        ),
      ),
    };
  try {
    const runId = await submitTaskRun(await requireOwnerId(), parsed.data);
    return { ok: true, fieldErrors: {}, formError: null, runId };
  } catch {
    return { ...EMPTY, formError: "The task could not be queued. Try again." };
  }
}

export async function controlRunAction(
  runId: string,
  action: "pause" | "resume" | "cancel",
  version: number,
) {
  try {
    return await controlRun(
      await requireOwnerId(),
      IdSchema.parse(runId),
      action,
      z.number().int().nonnegative().parse(version),
    );
  } catch {
    return {
      ok: false,
      stale: false,
      message: "The run control could not be applied.",
    };
  }
}
