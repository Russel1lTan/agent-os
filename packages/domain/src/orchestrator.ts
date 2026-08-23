import { z } from "zod";

import {
  MAX_COLLABORATION_MESSAGE_CONTENT_LENGTH,
  MAX_COLLABORATION_SUMMARY_LENGTH,
} from "./agent.js";
import type { RunSnapshot } from "./snapshot.js";

export const CoordinatorStepSchema = z.object({
  id: z.string().trim().min(1),
  agentId: z.string().uuid(),
  objective: z.string().trim().min(1).max(10_000),
  completionCriteria: z.string().trim().min(1).max(10_000),
  dependsOn: z.array(z.string().trim().min(1)),
});

export const CoordinatorPlanSchema = z.object({
  steps: z.array(CoordinatorStepSchema).min(1).max(8),
});

export const AgentStepResultSchema = z.object({
  output: z
    .string()
    .trim()
    .min(1)
    .max(MAX_COLLABORATION_MESSAGE_CONTENT_LENGTH),
  summary: z.string().trim().min(1).max(MAX_COLLABORATION_SUMMARY_LENGTH),
});

export const SynthesisResultSchema = z.object({
  output: z
    .string()
    .trim()
    .min(1)
    .max(MAX_COLLABORATION_MESSAGE_CONTENT_LENGTH),
});

export const CoordinatorReviewSchema = z.object({
  decision: z.enum(["accept", "revise"]),
  feedback: z.string().trim().min(1).max(4_000),
  summary: z.string().trim().min(1).max(MAX_COLLABORATION_SUMMARY_LENGTH),
});

export type CoordinatorStep = z.infer<typeof CoordinatorStepSchema>;
export type CoordinatorPlan = z.infer<typeof CoordinatorPlanSchema>;
export type AgentStepResult = z.infer<typeof AgentStepResultSchema>;
export type CoordinatorReview = z.infer<typeof CoordinatorReviewSchema>;
export type SynthesisResult = z.infer<typeof SynthesisResultSchema>;

export function validateCoordinatorPlan(
  input: unknown,
  snapshot: Readonly<RunSnapshot>,
): CoordinatorPlan {
  const plan = CoordinatorPlanSchema.parse(input);
  const eligibleAgents = new Set(
    snapshot.team.members
      .filter((member) => member.canReceiveDelegation)
      .map((member) => member.agentId),
  );
  const previousSteps = new Set<string>();

  for (const step of plan.steps) {
    if (!eligibleAgents.has(step.agentId)) {
      throw new Error(`Plan assigns ineligible agent ${step.agentId}`);
    }

    if (previousSteps.has(step.id)) {
      throw new Error(`Plan contains duplicate step ${step.id}`);
    }

    for (const dependency of step.dependsOn) {
      if (!previousSteps.has(dependency)) {
        throw new Error(
          `Step ${step.id} depends on unavailable prior step ${dependency}`,
        );
      }
    }

    previousSteps.add(step.id);
  }

  return plan;
}
