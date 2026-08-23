import { z } from "zod";

import {
  MAX_COLLABORATION_MESSAGE_CONTENT_LENGTH,
  MAX_COLLABORATION_MESSAGE_KEY_LENGTH,
  MAX_COLLABORATION_SUMMARY_LENGTH,
} from "./agent.js";
import type { RunSnapshot } from "./snapshot.js";

export const MAX_COORDINATOR_PLAN_STEPS = 8;
export const MAX_COORDINATOR_STEP_TEXT_LENGTH = 10_000;

export const COLLABORATION_STEP_KEY_PHASES = [
  "delegation",
  "result:0",
  "execution:0",
  "review",
  "execution:1",
  "result:1",
  "legacy-result",
] as const;

export type CollaborationStepKeyPhase =
  (typeof COLLABORATION_STEP_KEY_PHASES)[number];

const MAX_COLLABORATION_STEP_KEY_PHASE_LENGTH = Math.max(
  ...COLLABORATION_STEP_KEY_PHASES.map((phase) => phase.length),
);
const COLLABORATION_STEP_KEY_ENVELOPE_LENGTH = "step::".length;

export const MAX_COORDINATOR_STEP_ID_LENGTH =
  MAX_COLLABORATION_MESSAGE_KEY_LENGTH -
  COLLABORATION_STEP_KEY_ENVELOPE_LENGTH -
  MAX_COLLABORATION_STEP_KEY_PHASE_LENGTH;

export function collaborationStepKey(
  stepId: string,
  phase: CollaborationStepKeyPhase,
): string {
  return `step:${stepId}:${phase}`;
}

type CoordinatorPlanningContent = {
  steps: readonly {
    id: string;
    objective: string;
    completionCriteria: string;
  }[];
};

export function formatCoordinatorPlanningContent(
  plan: CoordinatorPlanningContent,
): string {
  return [
    `Plan ready with ${plan.steps.length} steps.`,
    ...plan.steps.map(
      (step) =>
        `- ${step.id}: ${step.objective} (criteria: ${step.completionCriteria})`,
    ),
  ].join("\n");
}

const CoordinatorStepIdSchema = z
  .string()
  .trim()
  .min(1)
  .max(MAX_COORDINATOR_STEP_ID_LENGTH);

export const CoordinatorStepSchema = z.object({
  id: CoordinatorStepIdSchema,
  agentId: z.string().uuid(),
  objective: z.string().trim().min(1).max(MAX_COORDINATOR_STEP_TEXT_LENGTH),
  completionCriteria: z
    .string()
    .trim()
    .min(1)
    .max(MAX_COORDINATOR_STEP_TEXT_LENGTH),
  dependsOn: z
    .array(CoordinatorStepIdSchema)
    .max(MAX_COORDINATOR_PLAN_STEPS - 1),
});

export const CoordinatorPlanSchema = z
  .object({
    steps: z
      .array(CoordinatorStepSchema)
      .min(1)
      .max(MAX_COORDINATOR_PLAN_STEPS),
  })
  .refine(
    (plan) =>
      formatCoordinatorPlanningContent(plan).length <=
      MAX_COLLABORATION_MESSAGE_CONTENT_LENGTH,
    {
      message: "Coordinator planning message exceeds the persistence limit",
      path: ["steps"],
    },
  );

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
